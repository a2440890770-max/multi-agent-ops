import assert from 'node:assert/strict';
import { before, beforeEach, after, test } from 'node:test';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFile, mkdtemp, cp, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { runMigrations, migrationsFolder } from './migrations.mjs';
import {
  validateResearchExtractionResult,
  validateReviewContext,
  validateReviewResult,
} from '../shared/src/index.ts';

// Only local admin credentials are used, exclusively to create/drop a randomly named test DB.
const envFile = new URL('../.env', import.meta.url);
const env = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
const adminUrl = process.env.MIGRATION_TEST_ADMIN_URL
  ? new URL(process.env.MIGRATION_TEST_ADMIN_URL)
  : new URL(`postgresql://127.0.0.1:${env.POSTGRES_PORT || '5432'}/postgres`);
if (!process.env.MIGRATION_TEST_ADMIN_URL) {
  if (!env.POSTGRES_USER || !env.POSTGRES_PASSWORD) throw new Error('需要本机迁移测试管理配置。');
  adminUrl.username = env.POSTGRES_USER;
  adminUrl.password = env.POSTGRES_PASSWORD;
}
if (!['127.0.0.1', 'localhost'].includes(adminUrl.hostname))
  throw new Error('审核存储测试只允许本机隔离数据库。');
const suffix = randomBytes(6).toString('hex');
const databaseName = `review_storage_test_${suffix}`,
  roleName = `review_storage_app_${suffix}`;
const admin = new pg.Client({ connectionString: adminUrl.href, connectionTimeoutMillis: 5000 });
const fixture = JSON.parse(
  await readFile(new URL('../shared/tests/fixtures/review.json', import.meta.url), 'utf8'),
);
const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
let client,
  prefixFolder,
  dbCreated = false,
  roleCreated = false,
  legacyBefore,
  legacyAfter;

async function identity() {
  const team = (
    await client.query("INSERT INTO teams(name) VALUES ('review storage test') RETURNING id")
  ).rows[0].id;
  const member = (
    await client.query(
      "INSERT INTO members(team_id,login,password_hash,display_name,role) VALUES ($1,$2,'synthetic','Test','admin') RETURNING id",
      [team, `test-${randomUUID()}`],
    )
  ).rows[0].id;
  const task = (
    await client.query(
      "INSERT INTO tasks(title,original_request,team_id,created_by,work_generation,execution_status) VALUES ('review test','test',$1,$2,1,'running') RETURNING id",
      [team, member],
    )
  ).rows[0].id;
  return { team, member, task };
}
before(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  dbCreated = true;
  const target = new URL(adminUrl);
  target.pathname = `/${databaseName}`;
  client = new pg.Client({ connectionString: target.href, connectionTimeoutMillis: 5000 });
  await client.connect();
  prefixFolder = await mkdtemp(join(tmpdir(), 'review-before-v16-'));
  await cp(migrationsFolder, prefixFolder, { recursive: true });
  const journalPath = join(prefixFolder, 'meta/_journal.json');
  const journal = JSON.parse(await readFile(journalPath, 'utf8'));
  const latestMigrationCount = journal.entries.length;
  journal.entries = journal.entries.filter((e) => e.idx < 16);
  await writeFile(journalPath, JSON.stringify(journal));
  await runMigrations(client, 'migrate', prefixFolder);
  const { task, member } = await identity();
  const content = (
    await client.query(
      "INSERT INTO task_contents(task_id,source_kind,version_no,body,content_hash,created_by) VALUES ($1,'manual',1,'legacy',$2,$3) RETURNING *",
      [task, sha('legacy'), member],
    )
  ).rows[0];
  const cycle = {
    id: randomUUID(),
    taskId: task,
    attemptId: null,
    trigger: 'manual_submit',
    inputVersionId: content.id,
    currentVersionId: content.id,
    status: 'completed',
    records: [],
    requestedBy: member,
    configVersion: 1,
    createdAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    error: null,
  };
  await client.query(
    'INSERT INTO task_review_cycles(id,task_id,content_version_id,config_version,data) VALUES ($1,$2,$3,1,$4)',
    [cycle.id, task, content.id, cycle],
  );
  legacyBefore = { content, cycle };
  assert.deepEqual(await runMigrations(client, 'migrate'), {
    applied: latestMigrationCount - 16,
    pending: 0,
  });
  legacyAfter = {
    content: (await client.query('SELECT * FROM task_contents WHERE id=$1', [content.id])).rows[0],
    cycle: (await client.query('SELECT * FROM task_review_cycles WHERE id=$1', [cycle.id])).rows[0],
  };
  await admin.query(`CREATE ROLE "${roleName}" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE`);
  roleCreated = true;
  await client.query(`GRANT USAGE ON SCHEMA public TO "${roleName}"`);
  await client.query(
    `GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO "${roleName}"`,
  );
  await client.query(`SET ROLE "${roleName}"`);
});
beforeEach(async () => {
  await client.query('RESET ROLE');
  await client.query('TRUNCATE teams,tasks,idempotency_records CASCADE');
  await client.query(`SET ROLE "${roleName}"`);
});
after(async () => {
  if (client) await client.end();
  if (dbCreated) await admin.query(`DROP DATABASE "${databaseName}"`);
  if (roleCreated) await admin.query(`DROP ROLE "${roleName}"`);
  await admin.end();
  if (prefixFolder) await rm(prefixFolder, { recursive: true, force: true });
});

async function scope() {
  const ids = await identity();
  ids.attempt = randomUUID();
  ids.cycle = randomUUID();
  ids.selection = randomUUID();
  ids.hot = randomUUID();
  ids.auth = randomUUID();
  ids.researchStep = randomUUID();
  ids.snapshot = randomUUID();
  ids.resultId = randomUUID();
  await client.query(
    `INSERT INTO execution_attempts(id,task_id,attempt_no,generation,status,executor_mode,config_snapshot,requested_by,started_at,executor_id,claim_token,claimed_at,heartbeat_at,lease_expires_at)
    VALUES ($1,$2,1,1,'running','agent','{"mode":"agent","executorVersion":1,"configuration":{}}',$3,clock_timestamp(),$4,$5,clock_timestamp(),clock_timestamp(),clock_timestamp()+interval '1 hour')`,
    [ids.attempt, ids.task, ids.member, randomUUID(), randomUUID()],
  );
  await client.query('UPDATE tasks SET current_attempt_id=$2 WHERE id=$1', [ids.task, ids.attempt]);
  await client.query('UPDATE execution_attempts SET review_cycle_id=$2 WHERE id=$1', [
    ids.attempt,
    ids.cycle,
  ]);
  const now = new Date().toISOString();
  const project = {
    ...fixture.selectedProject,
    selectionId: ids.selection,
    hotListSnapshotId: ids.hot,
  };
  await client.query(
    "INSERT INTO github_hot_snapshots(id,task_id,attempt_id,provider,snapshot,fetched_at) VALUES ($1,$2,$3,'xxapi',$4,$5)",
    [
      ids.hot,
      ids.task,
      ids.attempt,
      {
        list: {
          id: ids.hot,
          provider: 'xxapi',
          fetchedAt: now,
          items: [
            { id: project.candidateId, title: project.name, repositoryUrl: project.repositoryUrl },
          ],
        },
        rawResponse: {},
        parserVersion: 'test-v1',
      },
      now,
    ],
  );
  await client.query(
    'INSERT INTO project_selections(id,task_id,attempt_id,hot_list_snapshot_id,candidate_id,project,selected_by) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [ids.selection, ids.task, ids.attempt, ids.hot, project.candidateId, project, ids.member],
  );
  await client.query(
    "INSERT INTO research_authorizations(id,task_id,attempt_id,selection_id,mode,scope,authorized_by) VALUES ($1,$2,$3,$4,'initial','{}',$5)",
    [ids.auth, ids.task, ids.attempt, ids.selection, ids.member],
  );
  const execution = {
    taskId: ids.task,
    attemptId: ids.attempt,
    stepId: ids.researchStep,
    inputSnapshotId: ids.snapshot,
  };
  // Minimal SQL authorization input; the registered report below also passes shared business validation.
  const frozen = {
    execution,
    authorization: { id: ids.auth, mode: 'initial' },
    selectedProject: project,
  };
  await client.query(
    "INSERT INTO execution_steps(id,attempt_id,ordinal,role,status,authorization_id,input_snapshot_id,frozen_input,started_at) VALUES ($1,$2,0,'research','running',$3,$4,$5,clock_timestamp())",
    [ids.researchStep, ids.attempt, ids.auth, ids.snapshot, frozen],
  );
  await client.query(
    'UPDATE research_authorizations SET consumed_at=clock_timestamp(),consumed_by_step_id=$2 WHERE id=$1',
    [ids.auth, ids.researchStep],
  );
  const research = {
    ...structuredClone(fixture.researchResult),
    id: ids.resultId,
    execution,
    authorizationId: ids.auth,
    selectedProject: project,
  };
  validateResearchExtractionResult(research);
  await client.query(
    'INSERT INTO research_registries(task_id,attempt_id,authorization_id,step_id,input_snapshot_id,snapshot) VALUES ($1,$2,$3,$4,$5,$6)',
    [
      ids.task,
      ids.attempt,
      ids.auth,
      ids.researchStep,
      ids.snapshot,
      {
        schemaVersion: '1.0',
        execution,
        authorizationId: ids.auth,
        selectedProject: project,
        sources: research.sources,
        materials: research.materials,
        calls: [],
      },
    ],
  );
  await client.query(
    "UPDATE execution_steps SET status='completed',finished_at=clock_timestamp(),validated_output=$2,result_id=$3,result_version=1 WHERE id=$1",
    [ids.researchStep, research, ids.resultId],
  );
  return { ...ids, project, research };
}
async function reserve(s, round, overrides = {}, connection = client) {
  const step = { id: randomUUID(), ordinal: 1 + round * 2, round, ...overrides };
  await connection.query(
    "INSERT INTO execution_steps(id,attempt_id,ordinal,role,status,review_cycle_id,revision_round,started_at) VALUES ($1,$2,$3,'content','running',$4,$5,clock_timestamp())",
    [step.id, s.attempt, step.ordinal, s.cycle, step.round],
  );
  return step;
}
async function content(s, round, parent = null, overrides = {}) {
  const step = await reserve(s, round);
  await client.query(
    "UPDATE execution_steps SET status='completed',finished_at=clock_timestamp() WHERE id=$1",
    [step.id],
  );
  const plan = overrides.plan ?? {
    ...structuredClone(fixture.content.plan),
    title: `round ${round}`,
  };
  const c = (
    await client.query(
      `INSERT INTO task_contents(task_id,origin_attempt_id,parent_version_id,source_kind,version_no,body,content_hash,created_by,plan,plan_hash,selection_id,research_result_id,content_step_id,revision_round)
    VALUES ($1,$2,$3,'agent',$4,$5,$6,$7,$8,coalesce($13,encode(sha256(convert_to($8::jsonb::text,'UTF8')),'hex')),$9,$10,$11,$12) RETURNING *`,
      [
        s.task,
        s.attempt,
        parent?.id ?? null,
        round + 1,
        overrides.body ?? plan.body,
        sha(overrides.body ?? plan.body),
        s.member,
        plan,
        overrides.selectionId ?? s.selection,
        overrides.researchResultId ?? s.resultId,
        step.id,
        round,
        overrides.planHash ?? null,
      ],
    )
  ).rows[0];
  return c;
}
function inputFor(s, c, id = randomUUID()) {
  const ctx = {
    schemaVersion: '1.0',
    execution: { taskId: s.task, attemptId: s.attempt, stepId: id, inputSnapshotId: randomUUID() },
    selectedProject: s.project,
    content: { id: c.id, version: c.version_no, revisionRound: c.revision_round, plan: c.plan },
    researchResult: s.research,
    ...structuredClone(fixture.contextExtra),
  };
  validateReviewContext(ctx);
  return ctx;
}
async function review(s, c, outcome = 'pass', mutate = () => {}, beforeFinish = async () => {}) {
  const ctx = inputFor(s, c),
    id = ctx.execution.stepId;
  const accepted = {
    id: randomUUID(),
    contentResultId: c.id,
    execution: structuredClone(ctx.execution),
    selectedProject: s.project,
    result: structuredClone(fixture.resultResult),
    metadata: structuredClone(fixture.resultMeta),
  };
  accepted.result.outcome = outcome;
  if (outcome !== 'pass')
    accepted.result.blockingIssues = [
      {
        id: 'issue-1',
        kind: 'deterministic',
        message: '需要修改',
        relatedRefs: [c.id],
        suggestion: '修改措辞',
      },
    ];
  validateReviewResult(accepted, ctx);
  mutate(ctx, accepted);
  await client.query(
    "INSERT INTO execution_steps(id,attempt_id,ordinal,role,status,review_cycle_id,content_version_id,revision_round,input_snapshot_id,frozen_input,started_at) VALUES ($1,$2,$3,'review','running',$4,$5,$6,$7,$8,clock_timestamp())",
    [
      id,
      s.attempt,
      c.revision_round * 2 + 2,
      s.cycle,
      c.id,
      c.revision_round,
      ctx.execution.inputSnapshotId,
      ctx,
    ],
  );
  await beforeFinish(id);
  const row = (
    await client.query(
      "UPDATE execution_steps SET status='completed',finished_at=clock_timestamp(),validated_output=$2 WHERE id=$1 RETURNING *",
      [id, accepted],
    )
  ).rows[0];
  return row;
}
async function summary(s, overrides = {}) {
  const rows = (
    await client.query(
      'SELECT * FROM execution_steps WHERE attempt_id=$1 AND review_cycle_id=$2 ORDER BY ordinal',
      [s.attempt, s.cycle],
    )
  ).rows;
  const contents = (
    await client.query(
      "SELECT * FROM task_contents WHERE origin_attempt_id=$1 AND source_kind='agent' ORDER BY revision_round",
      [s.attempt],
    )
  ).rows;
  const last = rows.at(-1),
    current = contents.at(-1);
  const data = {
    id: s.cycle,
    taskId: s.task,
    attemptId: s.attempt,
    trigger: 'initial_generation',
    inputVersionId: contents[0].id,
    currentVersionId: current.id,
    status: 'completed',
    requestedBy: s.member,
    configVersion: 1,
    createdAt: rows[0].started_at.toISOString(),
    finishedAt: last.finished_at?.toISOString(),
    error: null,
    records: rows
      .filter((r) => r.role === 'review' && r.status === 'completed')
      .map((r) => ({
        id: r.validated_output.id,
        cycleId: s.cycle,
        contentVersionId: r.content_version_id,
        outcome: r.validated_output.result.outcome,
        checks: r.validated_output.result.checks.map((c) => `${c.label}：${c.detail}`),
        blockingIssues: r.validated_output.result.blockingIssues.map((i) => ({
          id: i.id,
          kind: i.kind,
          message: i.message,
          resolved: false,
        })),
        scores: r.validated_output.result.scores.map((i) => ({
          name: i.name,
          value: i.value,
          source: 'model',
        })),
        sourceRefs: [],
        createdAt: r.finished_at.toISOString(),
      })),
    ...overrides,
  };
  await client.query(
    'INSERT INTO task_review_cycles(id,task_id,content_version_id,config_version,data,attempt_id,initial_content_version_id,final_step_id) VALUES ($1,$2,$3,1,$4,$5,$6,$7)',
    [s.cycle, s.task, current.id, data, s.attempt, contents[0].id, last.id],
  );
  return data;
}

test('0016 升级保留旧正文、人工审核和历史保护，新字段为空', async () => {
  for (const [key, value] of Object.entries(legacyBefore.content))
    assert.deepEqual(legacyAfter.content[key], value);
  for (const key of [
    'plan',
    'plan_hash',
    'selection_id',
    'research_result_id',
    'content_step_id',
    'revision_round',
  ])
    assert.equal(legacyAfter.content[key], null);
  assert.deepEqual(legacyAfter.cycle.data, legacyBefore.cycle);
  for (const key of ['attempt_id', 'initial_content_version_id', 'final_step_id'])
    assert.equal(legacyAfter.cycle[key], null);
});
test('首次审核保存完整输入/输出，结束时才写周期，重复提交和历史改写被拒绝', async () => {
  const s = await scope(),
    c = await content(s, 0);
  assert.equal((await client.query('SELECT count(*) FROM task_review_cycles')).rows[0].count, '0');
  await review(s, c);
  const cycle = await summary(s);
  assert.equal(cycle.records.length, 1);
  await assert.rejects(summary(s), (error) => ['23505', '23514'].includes(error.code));
  await assert.rejects(
    client.query('UPDATE task_contents SET plan=plan || \'{"title":"changed"}\' WHERE id=$1', [
      c.id,
    ]),
    { code: '23514' },
  );
  await assert.rejects(client.query('DELETE FROM task_review_cycles WHERE id=$1', [s.cycle]), {
    code: '23514',
  });
  await assert.rejects(reserve(s, 1), { code: '23514' });
});
test('同一周期包含初稿和三次修改，顺序预留、父版本链和四条审核均保留', async () => {
  const s = await scope();
  let parent = null;
  for (let round = 0; round <= 3; round++) {
    parent = await content(s, round, parent);
    await review(s, parent, 'changes_required');
  }
  assert.equal(
    (
      await client.query('SELECT auto_revision_count FROM execution_attempts WHERE id=$1', [
        s.attempt,
      ])
    ).rows[0].auto_revision_count,
    3,
  );
  await assert.rejects(reserve(s, 4), { code: '23514' });
  const cycle = await summary(s);
  assert.equal(cycle.records.length, 4);
  assert.equal(cycle.records.at(-1).outcome, 'changes_required');
});
test('技术重试不计次数，失败轮次不退还、不复用、不跳轮', async () => {
  const s = await scope(),
    c = await content(s, 0);
  await review(s, c, 'changes_required');
  await assert.rejects(reserve(s, 2), { code: '23514' });
  const step = await reserve(s, 1);
  await client.query('UPDATE execution_steps SET retry_count=retry_count+1 WHERE id=$1', [step.id]);
  assert.equal(
    (
      await client.query('SELECT auto_revision_count FROM execution_attempts WHERE id=$1', [
        s.attempt,
      ])
    ).rows[0].auto_revision_count,
    1,
  );
  await client.query(
    "UPDATE execution_steps SET status='failed',finished_at=clock_timestamp() WHERE id=$1",
    [step.id],
  );
  await assert.rejects(
    client.query('UPDATE execution_attempts SET auto_revision_count=0 WHERE id=$1', [s.attempt]),
    { code: '23514' },
  );
  await assert.rejects(reserve(s, 1, { ordinal: 10 }), (error) =>
    ['23505', '23514'].includes(error.code),
  );
  await assert.rejects(reserve(s, 2), { code: '23514' });
  await summary(s, {
    status: 'failed',
    error: { code: 'CONTENT_FAILED', message: 'test', retryable: false },
  });
});
test('有阻断但尚有修改次数时不能提前完成周期，汇总不能丢失或伪造审核', async () => {
  const s = await scope(),
    c = await content(s, 0);
  await review(s, c, 'changes_required');
  await assert.rejects(summary(s), { code: '23514' });
  const next = await content(s, 1, c);
  await review(s, next);
  await assert.rejects(summary(s, { records: [] }), { code: '23514' });
  await summary(s);
});
test('篡改内容或研究快照，以及跨执行的研究 ID，均不能作为审核输入', async () => {
  for (const field of ['content', 'research']) {
    const s = await scope(),
      c = await content(s, 0);
    await assert.rejects(
      review(s, c, 'pass', (ctx) => {
        if (field === 'content') ctx.content.plan.title = 'tampered';
        else ctx.researchResult.id = 'tampered';
      }),
      { code: '23514' },
    );
  }
});
test('输出执行快照、内容及 outcome 不能绕过数据库校验', async () => {
  for (const field of ['execution', 'content', 'outcome']) {
    const s = await scope(),
      c = await content(s, 0);
    await assert.rejects(
      review(s, c, 'pass', (_, accepted) => {
        if (field === 'execution') accepted.execution.inputSnapshotId = randomUUID();
        else if (field === 'content') accepted.contentResultId = randomUUID();
        else accepted.result.outcome = 'changes_required';
      }),
      { code: '23514' },
    );
  }
});
test('取消或租约过期后不能新增步骤或接受迟到审核结果', async () => {
  for (const cancelled of [true, false]) {
    const s = await scope(),
      c = await content(s, 0);
    await client.query(
      cancelled
        ? 'UPDATE execution_attempts SET cancel_requested_at=clock_timestamp() WHERE id=$1'
        : 'UPDATE execution_attempts SET lease_expires_at=heartbeat_at WHERE id=$1',
      [s.attempt],
    );
    await assert.rejects(review(s, c), { code: '23514' });
  }
});
test('重复迁移不新增表，审核索引/触发器实际安装', async () => {
  await client.query('RESET ROLE');
  const beforeTables = (
    await client.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",
    )
  ).rows;
  assert.deepEqual(await runMigrations(client, 'migrate'), { applied: 0, pending: 0 });
  const afterTables = (
    await client.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",
    )
  ).rows;
  assert.deepEqual(afterTables, beforeTables);
  assert.equal(
    (
      await client.query(
        "SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname IN ('execution_steps_review','execution_steps_revision_reservation','task_contents_plan','task_reviews_execution','execution_attempts_review')",
      )
    ).rows[0].count,
    '5',
  );
  await client.query(`SET ROLE "${roleName}"`);
});

test('策划包哈希覆盖完整 JSON，正文不一致、错误哈希和跨任务研究绑定被拒绝', async () => {
  const foreign = await scope();
  for (const overrides of [
    { planHash: '0'.repeat(64) },
    { body: 'different body' },
    { researchResultId: foreign.resultId },
    { selectionId: foreign.selection },
  ]) {
    const s = await scope();
    await assert.rejects(content(s, 0, null, overrides), { code: '23514' });
  }
  const s = await scope(),
    c = await content(s, 0);
  const actual = (
    await client.query(
      "SELECT encode(sha256(convert_to(plan::text,'UTF8')),'hex') AS hash FROM task_contents WHERE id=$1",
      [c.id],
    )
  ).rows[0].hash;
  assert.equal(c.plan_hash, actual);
  assert.notEqual(c.plan_hash, c.content_hash);
});

test('取消发生在审核步骤运行期间，迟到结果不能写入 completed', async () => {
  const s = await scope(),
    c = await content(s, 0);
  await assert.rejects(
    review(
      s,
      c,
      'pass',
      () => {},
      async (id) => {
        await client.query(
          'UPDATE execution_attempts SET cancel_requested_at=clock_timestamp() WHERE id=$1',
          [s.attempt],
        );
        assert.equal(
          (await client.query('SELECT status FROM execution_steps WHERE id=$1', [id])).rows[0]
            .status,
          'running',
        );
      },
    ),
    { code: '23514' },
  );
  assert.equal(
    (
      await client.query(
        "SELECT count(*) FROM execution_steps WHERE role='review' AND validated_output IS NOT NULL",
      )
    ).rows[0].count,
    '0',
  );
  await client.query(
    "UPDATE execution_steps SET status='cancelled',finished_at=clock_timestamp() WHERE attempt_id=$1 AND role='review'",
    [s.attempt],
  );
  await summary(s, {
    status: 'cancelled',
    error: { code: 'CANCELLED', message: 'test', retryable: false },
  });
});

test('两个并发预留只能占用同一修改轮一次，事务回滚不会消耗轮次', async () => {
  const s = await scope(),
    c = await content(s, 0);
  await review(s, c, 'changes_required');
  await client.query('BEGIN');
  await reserve(s, 1);
  await client.query('ROLLBACK');
  assert.equal(
    (
      await client.query('SELECT auto_revision_count FROM execution_attempts WHERE id=$1', [
        s.attempt,
      ])
    ).rows[0].auto_revision_count,
    0,
  );
  const target = new URL(adminUrl);
  target.pathname = `/${databaseName}`;
  const connections = [
    new pg.Client({ connectionString: target.href }),
    new pg.Client({ connectionString: target.href }),
  ];
  try {
    for (const connection of connections) {
      await connection.connect();
      await connection.query(`SET ROLE "${roleName}"`);
    }
    const results = await Promise.allSettled(
      connections.map((connection) => reserve(s, 1, {}, connection)),
    );
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const rejected = results.find((r) => r.status === 'rejected');
    assert.ok(['23505', '23514'].includes(rejected.reason.code));
    assert.equal(
      (
        await client.query('SELECT auto_revision_count FROM execution_attempts WHERE id=$1', [
          s.attempt,
        ])
      ).rows[0].auto_revision_count,
      1,
    );
  } finally {
    await Promise.all(connections.map((connection) => connection.end()));
  }
});

test('通过或转人工后不能继续预留自动修改；周期 ID 与步骤身份不可更换', async () => {
  for (const outcome of ['pass', 'manual_required']) {
    const s = await scope(),
      c = await content(s, 0);
    const r = await review(s, c, outcome);
    await assert.rejects(reserve(s, 1), { code: '23514' });
    await assert.rejects(
      client.query('UPDATE execution_attempts SET review_cycle_id=$2 WHERE id=$1', [
        s.attempt,
        randomUUID(),
      ]),
      { code: '23514' },
    );
    await assert.rejects(
      client.query('UPDATE execution_steps SET revision_round=1 WHERE id=$1', [r.id]),
      { code: '23514' },
    );
    await summary(s);
  }
});

test('多版本历史查询不重复步骤，并将每份产出关联到自己的 Content 步骤', async () => {
  const s = await scope(),
    first = await content(s, 0);
  await review(s, first, 'changes_required');
  const second = await content(s, 1, first);
  await review(s, second);
  const { drizzle } = await import('drizzle-orm/node-postgres');
  const { TaskExecutionService } = await import('../backend/src/task-execution-service.ts');
  // This case isolates the real history query; task/team authorization is exercised by the API suite.
  const service = new TaskExecutionService(
    drizzle(client),
    async () => ({}),
    () => new Date(),
    {},
  );
  const history = await service.history({
    taskId: s.task,
    actor: { id: s.member, teamId: s.team },
    query: {},
  });
  assert.equal(history.steps.length, 5);
  assert.equal(new Set(history.steps.map((step) => step.id)).size, 5);
  assert.deepEqual(
    history.steps.filter((step) => step.role === 'content').map((step) => step.outputVersionRefs),
    [[first.id], [second.id]],
  );
  assert.ok(
    history.steps
      .filter((step) => step.role !== 'research')
      .every((step) => step.reviewCycleId === s.cycle),
  );
});
