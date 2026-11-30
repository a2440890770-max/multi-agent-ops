// Prints the agent execution timeline for one task: attempts, steps (with the SDK trace the
// Supervisor records per step), billed model/tool calls, and audit events. Read-only.
//
// Usage: npm run agent:logs -- <taskId | task title | 最近>
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const envPath = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);
if (!process.env.DATABASE_URL) throw new Error('缺少 DATABASE_URL，请先运行 npm run env:setup。');

const target = process.argv[2];
if (!target) throw new Error('用法：npm run agent:logs -- <taskId | 任务标题 | 最近>');

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 3000,
});

function table(rows, columns) {
  if (!rows.length) return console.log('  （无记录）');
  const widths = columns.map((column) =>
    Math.max(column.length, ...rows.map((row) => String(row[column] ?? '').length)),
  );
  const line = (cells) =>
    cells.map((cell, index) => String(cell ?? '').padEnd(widths[index])).join('  ');
  console.log('  ' + line(columns));
  for (const row of rows) console.log('  ' + line(columns.map((column) => row[column])));
}

function short(value, length = 90) {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > length ? `${text.slice(0, length)}…` : text;
}

try {
  await client.connect();
  const task = (
    await client.query(
      `select id, title, execution_status, lifecycle, revision, current_attempt_id
         from tasks
        where ($1 = '最近' and lifecycle = 'open')
           or id::text = $1
           or title = $1
        order by updated_at desc nulls last, created_at desc
        limit 1`,
      [target],
    )
  ).rows[0];
  if (!task) throw new Error(`没有找到任务：${target}`);

  console.log(`\n任务 ${task.title}  ${task.id}`);
  console.log(
    `状态 ${task.execution_status} / ${task.lifecycle}  revision ${task.revision}  当前尝试 ${task.current_attempt_id ?? '无'}`,
  );

  const attempts = (
    await client.query(
      `select attempt_no, id, status, executor_mode,
              to_char(created_at at time zone 'Asia/Shanghai', 'MM-DD HH24:MI:SS') as created,
              round(extract(epoch from (finished_at - started_at))::numeric, 1) as seconds,
              left(error::text, 120) as error
         from execution_attempts where task_id = $1 order by attempt_no`,
      [task.id],
    )
  ).rows;
  console.log('\n== 尝试 ==');
  table(attempts, ['attempt_no', 'id', 'status', 'executor_mode', 'created', 'seconds', 'error']);

  const steps = (
    await client.query(
      `select a.attempt_no,
              s.ordinal,
              s.role,
              s.status,
              s.duration_ms,
              s.runtime_metadata -> 'trigger' as trigger,
              s.runtime_metadata -> 'structuredOutputDiagnostic' -> 'sdkTrace' -> 'resultSubtype' as result_subtype,
              s.runtime_metadata -> 'structuredOutputDiagnostic' -> 'sdkTrace' -> 'stopReasons' as stop_reasons,
              s.runtime_metadata -> 'structuredOutputDiagnostic' -> 'sdkTrace' -> 'tokenObservation' -> 'observed' as tokens,
              s.runtime_metadata -> 'structuredOutputDiagnostic' -> 'sdkTrace' -> 'tokenObservation' -> 'limit' as token_limit,
              s.runtime_metadata -> 'structuredOutputDiagnostic' -> 'errorType' as error_type,
              left(s.error::text, 110) as error
         from execution_steps s
         join execution_attempts a on a.id = s.attempt_id
        where a.task_id = $1
        order by a.attempt_no, s.ordinal`,
      [task.id],
    )
  ).rows.map((row) => ({
    ...row,
    trigger: short(row.trigger, 22),
    stop_reasons: short(row.stop_reasons, 24),
  }));
  console.log('\n== 步骤（含 Supervisor SDK trace）==');
  table(steps, [
    'attempt_no',
    'ordinal',
    'role',
    'status',
    'duration_ms',
    'trigger',
    'result_subtype',
    'stop_reasons',
    'tokens',
    'token_limit',
    'error_type',
    'error',
  ]);

  const calls = (
    await client.query(
      `select a.attempt_no,
              c.call_no,
              c.kind,
              c.tool_name,
              c.status,
              c.charged_tokens,
              c.charged_cost_micros_cny,
              c.tokens_known,
              to_char(c.started_at at time zone 'Asia/Shanghai', 'HH24:MI:SS') as started,
              round(extract(epoch from (c.finished_at - c.started_at))::numeric, 1) as seconds,
              left(c.error::text, 110) as error
         from task_execution_calls c
         join execution_attempts a on a.id = c.attempt_id
        where c.task_id = $1
        order by c.started_at`,
      [task.id],
    )
  ).rows;
  console.log('\n== 计费调用 ==');
  table(calls, [
    'attempt_no',
    'call_no',
    'kind',
    'tool_name',
    'status',
    'charged_tokens',
    'charged_cost_micros_cny',
    'tokens_known',
    'started',
    'seconds',
    'error',
  ]);

  const audit = (
    await client.query(
      `select to_char(created_at at time zone 'Asia/Shanghai', 'MM-DD HH24:MI:SS') as at,
              actor_type, action, outcome, left(reason, 90) as reason
         from audit_events where task_id = $1 order by created_at`,
      [task.id],
    )
  ).rows;
  console.log('\n== 审计流水 ==');
  table(audit, ['at', 'actor_type', 'action', 'outcome', 'reason']);
  console.log('');
} finally {
  await client.end();
}
