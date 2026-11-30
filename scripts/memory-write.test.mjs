import assert from 'node:assert/strict';
import { before, beforeEach, after, test } from 'node:test';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { runMigrations } from './migrations.mjs';
import { createBusinessDatabase } from '../backend/src/database.ts';
import { MemoryWriteService } from '../backend/src/memory/write-service.ts';
import { PreferenceExtractionWorker } from '../backend/src/memory/preference-extraction.ts';
import { MemorySyncWorker } from '../backend/src/memory/sync-worker.ts';
import { applyMemorySyncWithPort } from '../agent/src/memory/sync-adapter.ts';
import { inspectMemoryIndex, withMemoryIndexLock } from '../agent/src/memory/index-inspection.ts';
import { TaskService } from '../backend/src/task-service.ts';
import { MockTaskExecutor } from '../backend/src/mock-task-executor.ts';
import { AgentClient } from '../backend/src/agent-client.ts';
import { createAgentService } from '../agent/src/service.ts';
import { createApp } from '../backend/src/app.ts';
import { AuthService } from '../backend/src/auth.ts';
import { hashPassword } from '../backend/src/password.ts';

const envPath = new URL('../.env', import.meta.url);
const env = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
const adminUrl = process.env.MIGRATION_TEST_ADMIN_URL
  ? new URL(process.env.MIGRATION_TEST_ADMIN_URL)
  : new URL(`postgresql://127.0.0.1:${env.POSTGRES_PORT || '5432'}/postgres`);
if (!process.env.MIGRATION_TEST_ADMIN_URL) {
  if (!env.POSTGRES_USER || !env.POSTGRES_PASSWORD)
    throw new Error('需要本机隔离测试数据库管理配置。');
  adminUrl.username = env.POSTGRES_USER;
  adminUrl.password = env.POSTGRES_PASSWORD;
}
if (!['127.0.0.1', 'localhost'].includes(adminUrl.hostname))
  throw new Error('仅允许本机隔离数据库。');
const name = `memory_write_test_${randomBytes(8).toString('hex')}`;
const admin = new pg.Client({ connectionString: adminUrl.href, connectionTimeoutMillis: 5000 });
const origin = 'http://127.0.0.1:5173',
  password = 'synthetic-memory-test-password';
let client,
  business,
  app,
  writer,
  tasks,
  actor,
  accountId,
  identity,
  storedHash,
  runtimeUrl,
  created = false;
before(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  created = true;
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  runtimeUrl = url.href;
  client = new pg.Client({ connectionString: url.href });
  await client.connect();
  await runMigrations(client, 'migrate');
  business = createBusinessDatabase(url.href);
  storedHash = await hashPassword(password);
  writer = new MemoryWriteService(business.db);
  tasks = new TaskService(business.db, () => new Date(), { executorMode: 'mock' });
  app = createApp({
    memory: writer,
    tasks,
    auth: new AuthService(
      business.db,
      { secret: randomBytes(32), trustedOrigins: [origin], secureCookie: false },
      { accountAttempts: 100, ipAttempts: 100 },
    ),
    logging: false,
    checkDatabase: async () => ({ status: 'ready', database: 'connected' }),
    checkAgent: async () => {
      throw new Error('no external calls');
    },
  });
});
beforeEach(async () => {
  await client.query('TRUNCATE teams,tasks,idempotency_records CASCADE');
  const teamId = (
    await client.query("INSERT INTO teams(name) VALUES ('memory write test') RETURNING id")
  ).rows[0].id;
  const member = (
    await client.query(
      "INSERT INTO members(team_id,login,password_hash,display_name,role) VALUES ($1,'memory.test',$2,'Test','operator') RETURNING *",
      [teamId, storedHash],
    )
  ).rows[0];
  actor = {
    id: member.id,
    teamId,
    role: member.role,
    status: member.status,
    version: member.version,
    displayName: member.display_name,
  };
  accountId = (
    await client.query(
      "INSERT INTO accounts(team_id,display_name,platform) VALUES ($1,'Test','douyin') RETURNING id",
      [teamId],
    )
  ).rows[0].id;
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { origin, 'idempotency-key': randomUUID() },
    payload: { login: 'memory.test', password },
  });
  assert.equal(response.statusCode, 200, response.body);
  identity = {
    cookie: response.headers['set-cookie'].split(';')[0],
    'x-csrf-token': response.json().data.csrfToken,
    origin,
  };
});
after(async () => {
  try {
    await app?.close();
    await business?.close();
    await client?.end();
    if (created) await admin.query(`DROP DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
});
async function createTask(text = '以后介绍项目都保持客观语气。这次写短一点。', key = randomUUID()) {
  return tasks.create({
    body: { title: 'memory test', originalRequest: text },
    actor,
    key,
    requestId: randomUUID(),
  });
}
const post = (path, payload, key = randomUUID(), headers = identity) =>
  app.inject({
    method: 'POST',
    url: `/api/v1${path}`,
    headers: { ...headers, 'idempotency-key': key },
    payload,
  });
async function count(table) {
  return (await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
}
async function prepared() {
  const task = (await createTask()).data.task;
  const job = (
    await client.query('SELECT * FROM memory_preference_extractions WHERE task_id=$1', [task.id])
  ).rows[0];
  const suggestion = {
    body: '介绍项目时采用客观语气。',
    citations: [{ sourceId: task.id, quote: '以后介绍项目都保持客观语气' }],
    roles: ['content', 'review'],
    purposes: ['creation'],
    reason: '用户明确表达长期要求。',
  };
  await client.query(
    "UPDATE memory_preference_extractions SET status='succeeded',suggestions=$2 WHERE id=$1",
    [job.id, JSON.stringify([suggestion])],
  );
  return {
    task,
    job,
    suggestion,
    preference: {
      accountId,
      extractionId: job.id,
      suggestionIndex: 0,
      confirmed: true,
      reason: '确认长期保存。',
    },
  };
}
async function candidateInput(task) {
  const content = (
    await client.query(
      "INSERT INTO task_contents(task_id,source_kind,version_no,body,content_hash,created_by) VALUES ($1,'manual',1,'synthetic',$2,$3) RETURNING id",
      [task.id, createHash('sha256').update('synthetic').digest('hex'), actor.id],
    )
  ).rows[0];
  return {
    accountId,
    body: '项目介绍先说明使用场景可能更清晰。',
    evidence: [{ kind: 'content_version', id: content.id, version: '1' }],
    uncertainties: ['尚未验证效果。'],
    roles: ['content'],
    purposes: ['reflection'],
    reason: '先保存为待验证经验。',
  };
}

test('创建任务同事务入队，幂等重放不重复；真实私有 HTTP 整理只生成建议', async () => {
  const key = randomUUID();
  const task = (await createTask(undefined, key)).data.task;
  assert.equal((await createTask(undefined, key)).replayed, true);
  assert.equal(await count('memory_preference_extractions'), 1);
  assert.equal(await count('memory_records'), 0);
  let modelCalls = 0;
  const service = createAgentService({
    serviceToken: 'a'.repeat(64),
    backendBaseUrl: 'http://127.0.0.1:3001',
    env: { OPENCODE_API_KEY: 'offline' },
    extractPreferences: async ({ sources }) => {
      modelCalls++;
      return {
        suggestions: [
          {
            body: '保持客观语气。',
            citations: [{ sourceId: sources[0].id, quote: '以后介绍项目都保持客观语气' }],
            roles: ['content'],
            purposes: ['creation'],
            reason: '用户明确长期要求。',
          },
        ],
      };
    },
  });
  service.server.listen(0, '127.0.0.1');
  await once(service.server, 'listening');
  const worker = new PreferenceExtractionWorker(
    business.db,
    new AgentClient({
      baseUrl: `http://127.0.0.1:${service.server.address().port}`,
      serviceToken: 'a'.repeat(64),
    }),
  );
  try {
    worker.start();
    const deadline = Date.now() + 5000;
    let suggestions;
    do {
      suggestions = await writer.suggestions({ taskId: task.id, actor });
      if (suggestions.status === 'succeeded') break;
      await delay(20);
    } while (Date.now() < deadline);
    assert.equal(suggestions.status, 'succeeded');
    assert.equal(suggestions.suggestions.length, 1);
    assert.equal(modelCalls, 1);
    assert.equal(await count('memory_records'), 0);
    assert.equal(await count('memory_sync_jobs'), 0);
  } finally {
    await worker.stop();
    await service.close();
  }
});

test('偏好人工确认后原子写入当前记录、版本、审计、同步；拒绝伪造原话及非布尔确认', async () => {
  const { preference, suggestion, task } = await prepared();
  const key = randomUUID();
  for (const payload of [
    { ...preference, confirmed: 'true' },
    { ...preference, sourceQuote: '伪造' },
  ]) {
    const response = await post('/memories/preferences', payload);
    assert.equal(response.statusCode, 400, response.body);
  }
  assert.equal(await count('memory_records'), 0);
  const response = await post('/memories/preferences', preference, key);
  assert.equal(response.statusCode, 201, response.body);
  const result = response.json().data;
  assert.equal(result.memory.body, suggestion.body);
  assert.equal(result.memory.confirmedBy, actor.id);
  assert.equal(result.memory.provenance.sources[0].text, task.originalRequest);
  assert.equal(result.memory.applicability.taskId, null);
  assert.equal(result.syncJob.status, 'pending');
  assert.equal(await count('memory_versions'), 1);
  assert.equal(await count('memory_sync_jobs'), 1);
  assert.equal((await post('/memories/preferences', preference, key)).json().meta.replayed, true);
  assert.equal(
    (await post('/memories/preferences', preference)).json().data.memory.id,
    result.memory.id,
  );
  assert.equal(await count('memory_records'), 1);
  assert.equal(
    (await post('/memories/preferences', { ...preference, reason: 'changed' }, key)).statusCode,
    409,
  );
  const events = await client.query(
    "SELECT * FROM audit_events WHERE action='memory.preference_created'",
  );
  assert.ok(events.rows.length >= 1);
  assert.ok(!JSON.stringify(events.rows).includes(suggestion.body));
  assert.equal((await post('/memories/preferences', preference, randomUUID(), {})).statusCode, 401);
  assert.equal(
    (
      await post('/memories/preferences', preference, randomUUID(), {
        cookie: identity.cookie,
        origin,
      })
    ).statusCode,
    403,
  );
});

test('候选无向量同步；并发确认同版本只产生一个独立经验，证据与版本冻结', async () => {
  const { task } = await prepared();
  const candidate = await candidateInput(task);
  const response = await post(`/tasks/${task.id}/memory-candidates`, candidate);
  assert.equal(response.statusCode, 201, response.body);
  const saved = response.json().data;
  assert.equal(saved.type, 'candidate');
  assert.equal(saved.syncStatus, 'not_required');
  assert.equal(saved.confirmedBy, null);
  assert.equal(saved.sourceTaskTitle, task.title);
  assert.equal(saved.confirmedExperience, null);
  assert.equal(await count('memory_sync_jobs'), 0);
  const confirmation = {
    expectedVersion: 1,
    confirmed: true,
    reason: '人工核对证据后确认。',
    evidence: candidate.evidence,
    applicability: {
      accountId,
      platform: 'douyin',
      roles: ['content'],
      purposes: ['creation'],
      taskId: null,
    },
  };
  const replies = await Promise.all([
    post(`/memories/${saved.id}/confirmations`, confirmation),
    post(`/memories/${saved.id}/confirmations`, confirmation),
  ]);
  for (const reply of replies) assert.equal(reply.statusCode, 201, reply.body);
  const result = replies[0].json().data;
  assert.equal(result.confirmed.id, replies[1].json().data.confirmed.id);
  assert.notEqual(result.confirmed.id, saved.id);
  assert.equal(result.candidate.type, 'candidate');
  assert.deepEqual(result.candidate.confirmedExperience, {
    id: result.confirmed.id,
    status: 'active',
  });
  assert.equal(result.confirmed.confirmedByName, actor.displayName);
  assert.equal(result.confirmed.sourceTaskTitle, task.title);
  assert.equal(result.confirmed.provenance.evidence[0].version, '1');
  assert.ok(result.confirmed.provenance.evidence[0].snapshot.includes('synthetic'));
  assert.equal(await count('memory_records'), 2);
  assert.equal(await count('memory_versions'), 2);
  assert.equal(await count('memory_sync_jobs'), 1);
  assert.equal(
    (await post(`/memories/${saved.id}/confirmations`, { ...confirmation, expectedVersion: 2 }))
      .statusCode,
    409,
  );
});

test('证据跨任务、错误版本、跨团队和成员失效均拒绝，失败不留下部分记录', async () => {
  const { task, preference } = await prepared();
  const candidate = await candidateInput(task);
  const otherTask = (await createTask('只用于另一个任务。')).data.task;
  assert.equal((await post(`/tasks/${otherTask.id}/memory-candidates`, candidate)).statusCode, 404);
  assert.equal(
    (
      await post(`/tasks/${task.id}/memory-candidates`, {
        ...candidate,
        evidence: [{ ...candidate.evidence[0], version: '2' }],
      })
    ).statusCode,
    409,
  );
  assert.equal(await count('memory_records'), 0);
  const team = (await client.query("INSERT INTO teams(name) VALUES ('other') RETURNING id")).rows[0]
    .id;
  const member = (
    await client.query(
      "INSERT INTO members(team_id,login,password_hash,display_name,role) VALUES ($1,'other','synthetic','other','operator') RETURNING id,version",
      [team],
    )
  ).rows[0];
  await assert.rejects(
    writer.write({
      operation: 'createMemoryPreference',
      body: preference,
      actor: { ...actor, id: member.id, teamId: team, version: member.version },
      key: randomUUID(),
      requestId: randomUUID(),
    }),
    (error) => error.status === 404,
  );
  await client.query("UPDATE members SET status='disabled',version=version+1 WHERE id=$1", [
    actor.id,
  ]);
  await assert.rejects(
    writer.write({
      operation: 'createMemoryPreference',
      body: preference,
      actor,
      key: randomUUID(),
      requestId: randomUUID(),
    }),
    (error) => error.status === 403,
  );
  assert.equal(await count('memory_records'), 0);
});

test('同步任务插入失败时记忆、版本、审计及幂等记录一起回滚', async () => {
  const { preference } = await prepared();
  await client.query(
    "CREATE FUNCTION reject_memory_sync() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic'; END; $$",
  );
  await client.query(
    'CREATE TRIGGER reject_memory_sync BEFORE INSERT ON memory_sync_jobs FOR EACH ROW EXECUTE FUNCTION reject_memory_sync()',
  );
  const key = randomUUID();
  try {
    const response = await post('/memories/preferences', preference, key);
    assert.equal(response.statusCode, 503);
    assert.equal(await count('memory_records'), 0);
    assert.equal(await count('memory_versions'), 0);
    assert.equal(
      (
        await client.query(
          "SELECT count(*)::int AS n FROM audit_events WHERE action LIKE 'memory.%'",
        )
      ).rows[0].n,
      0,
    );
  } finally {
    await client.query('DROP TRIGGER reject_memory_sync ON memory_sync_jobs');
    await client.query('DROP FUNCTION reject_memory_sync()');
  }
  assert.equal((await post('/memories/preferences', preference, key)).statusCode, 201);
});

test('提交澄清答复同事务生成新来源快照，旧建议不能确认', async () => {
  const { task, preference } = await prepared();
  await tasks.start({
    taskId: task.id,
    body: { expectedRevision: task.revision, simulationScenario: 'clarification' },
    actor,
    key: randomUUID(),
    requestId: randomUUID(),
  });
  const executor = new MockTaskExecutor(business.db, { enabled: true, pollMs: 20 });
  try {
    executor.start();
    let detail;
    const deadline = Date.now() + 5000;
    do {
      detail = await tasks.get({ taskId: task.id, actor });
      if (detail.execution === 'awaiting_clarification') break;
      await delay(20);
    } while (Date.now() < deadline);
    assert.equal(detail.execution, 'awaiting_clarification');
    const key = randomUUID();
    const input = {
      taskId: task.id,
      body: {
        expectedRevision: detail.task.revision,
        attemptId: detail.currentAttempt.id,
        answers: detail.task.clarifications.map((question) => ({
          questionId: question.questionId,
          answer: '以后始终避免营销用语。',
        })),
      },
      actor,
      key,
      requestId: randomUUID(),
    };
    await tasks.clarify(input);
    await tasks.clarify(input);
    assert.equal(await count('memory_preference_extractions'), 2);
    const jobs = (
      await client.query('SELECT sources FROM memory_preference_extractions ORDER BY created_at')
    ).rows;
    assert.ok(
      jobs
        .at(-1)
        .sources.some(
          (source) =>
            source.kind === 'clarification_answer' && source.text === '以后始终避免营销用语。',
        ),
    );
    assert.equal((await post('/memories/preferences', preference)).statusCode, 409);
  } finally {
    await executor.stop();
  }
});

function indexHarness() {
  const vectors = new Map();
  let writes = 0,
    inspections = 0,
    readyCalls = 0;
  let loseReply = false,
    inspectionFails = false,
    failAfterWrite = false;
  const port = {
    async add(body, options) {
      writes++;
      const id = randomUUID();
      vectors.set(id, { id, body, metadata: options.metadata });
      return { results: [{ id }] };
    },
    async get(id) {
      const value = vectors.get(id);
      return value ? { id, memory: value.body, metadata: value.metadata } : null;
    },
    async update(id, options) {
      const value = vectors.get(id);
      if (value) value.metadata = { ...value.metadata, ...options.metadata };
      return {};
    },
    async delete(id) {
      vectors.delete(id);
      return {};
    },
  };
  return {
    vectors,
    port,
    get writes() {
      return writes;
    },
    get inspections() {
      return inspections;
    },
    get readyCalls() {
      return readyCalls;
    },
    loseNextReply(failInspection = false) {
      loseReply = true;
      failAfterWrite = failInspection;
    },
    restoreInspection() {
      inspectionFails = false;
    },
    agent: {
      async memorySyncReady() {
        readyCalls++;
        return true;
      },
      async inspectMemoryIndex(request) {
        inspections++;
        if (inspectionFails) throw new Error('synthetic scan failure');
        return {
          jobId: request.jobId,
          memoryId: request.memoryId,
          collection: 'mem0_test',
          complete: true,
          entries: [...vectors.values()]
            .filter((row) => row.metadata.business_memory_id === request.memoryId)
            .map((row) => ({
              providerId: row.id,
              jobId: row.metadata.sync_job_id,
              version: row.metadata.business_version,
              contentHash: createHash('sha256').update(row.body).digest('hex'),
              declaredHash: row.metadata.body_hash,
              lifecycle: row.metadata.lifecycle,
            })),
        };
      },
      async runMemorySync(request) {
        const output = await applyMemorySyncWithPort(request, port, 'mem0_test');
        if (loseReply) {
          loseReply = false;
          inspectionFails = failAfterWrite;
          throw new Error('synthetic lost response');
        }
        return output;
      },
    },
  };
}
async function waitSyncJob(id, predicate) {
  const deadline = Date.now() + 6000;
  do {
    const row = (await client.query('SELECT * FROM memory_sync_jobs WHERE id=$1', [id])).rows[0];
    if (predicate(row)) return row;
    await delay(20);
  } while (Date.now() < deadline);
  throw new Error('sync state timeout');
}

test('空队列或已终止任务不调用索引服务，不存在十分钟定时扫描', async () => {
  const index = indexHarness();
  const worker = new MemorySyncWorker(business.db, index.agent);
  try {
    worker.start();
    await delay(1200);
    assert.equal(worker.readiness, 'idle');
    assert.equal(index.readyCalls, 0);
    assert.equal(index.inspections, 0);
    assert.equal(index.writes, 0);
  } finally {
    await worker.stop();
  }
});

test('写入回执丢失后立即核对并收养原副本，不再次调用嵌入写入', async () => {
  const { preference } = await prepared();
  const saved = (await post('/memories/preferences', preference)).json().data;
  const index = indexHarness();
  index.loseNextReply();
  const worker = new MemorySyncWorker(business.db, index.agent);
  try {
    worker.start();
    await waitSyncJob(saved.syncJob.id, (job) => job.status === 'succeeded');
    assert.equal(index.writes, 1);
    assert.equal(index.vectors.size, 1);
    assert.ok(index.inspections >= 2);
    assert.equal(
      (
        await client.query(
          "SELECT count(*)::int AS n FROM memory_index_entries WHERE lifecycle='active'",
        )
      ).rows[0].n,
      1,
    );
  } finally {
    await worker.stop();
  }
});

test('结果不明时保留待核对状态，重启恢复复用副本且不重置累计次数', async () => {
  const { preference } = await prepared();
  const saved = (await post('/memories/preferences', preference)).json().data;
  const index = indexHarness();
  index.loseNextReply(true);
  const first = new MemorySyncWorker(business.db, index.agent);
  try {
    first.start();
    const failed = await waitSyncJob(
      saved.syncJob.id,
      (job) => job.status === 'pending' && job.last_error?.code === 'MEMORY_SYNC_OUTCOME_UNKNOWN',
    );
    assert.equal(failed.attempt_count, 1);
    assert.equal(index.writes, 1);
  } finally {
    await first.stop();
  }
  index.restoreInspection();
  await client.query('UPDATE memory_sync_jobs SET next_run_at=clock_timestamp() WHERE id=$1', [
    saved.syncJob.id,
  ]);
  const next = new MemorySyncWorker(business.db, index.agent);
  try {
    next.start();
    const recovered = await waitSyncJob(saved.syncJob.id, (job) => job.status === 'succeeded');
    assert.equal(recovered.attempt_count, 2);
    assert.equal(index.writes, 1);
    assert.equal(index.vectors.size, 1);
  } finally {
    await next.stop();
  }
});

test('过期租约已达上限仅核对不再写入，失败不自动复活；人工核对保留累计次数', async () => {
  const { preference } = await prepared();
  const saved = (await post('/memories/preferences', preference)).json().data;
  await client.query(
    "UPDATE memory_sync_jobs SET status='running',attempt_count=4,lease_owner='old',lease_token=$2,lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
    [saved.syncJob.id, randomUUID()],
  );
  const index = indexHarness();
  const worker = new MemorySyncWorker(business.db, index.agent);
  try {
    worker.start();
    const failed = await waitSyncJob(saved.syncJob.id, (job) => job.status === 'failed');
    assert.equal(failed.attempt_count, 4);
    assert.equal(index.writes, 0);
    const scans = index.inspections;
    await delay(1200);
    assert.equal(index.inspections, scans);
    const key = randomUUID();
    const response = await post('/memories/index-checks', { accountId }, key);
    assert.equal(response.statusCode, 202, response.body);
    assert.equal(response.json().data.queuedCount, 1);
    assert.equal(
      (await post('/memories/index-checks', { accountId }, key)).json().meta.replayed,
      true,
    );
    const completed = await waitSyncJob(saved.syncJob.id, (job) => job.status === 'succeeded');
    assert.equal(completed.attempt_count, 5);
    assert.equal(completed.attempt_limit, 8);
    assert.equal(index.writes, 1);
  } finally {
    await worker.stop();
  }
});

test('删除时发现丢失回执的未知副本，按墓碑清理而不恢复正文', async () => {
  const { preference } = await prepared();
  const saved = (await post('/memories/preferences', preference)).json().data;
  const index = indexHarness();
  const id = randomUUID();
  index.vectors.set(id, {
    id,
    body: saved.memory.body,
    metadata: {
      business_memory_id: saved.memory.id,
      business_version: 1,
      sync_job_id: saved.syncJob.id,
      body_hash: createHash('sha256').update(saved.memory.body).digest('hex'),
      lifecycle: 'active',
    },
  });
  const removed = await app.inject({
    method: 'DELETE',
    url: `/api/v1/memories/${saved.memory.id}`,
    headers: { ...identity, 'idempotency-key': randomUUID() },
    payload: { expectedVersion: 1, confirmed: true, reason: '删除' },
  });
  const deleteJob = removed.json().data.syncJob;
  const worker = new MemorySyncWorker(business.db, index.agent);
  try {
    worker.start();
    await waitSyncJob(deleteJob.id, (job) => job.status === 'succeeded');
    assert.equal(index.vectors.size, 0);
    assert.equal(index.writes, 0);
    assert.equal((await writer.get({ memoryId: saved.memory.id, actor })).body, null);
  } finally {
    await worker.stop();
  }
});

test('真实只读 SQL 扫描跨越默认条数并核对完整范围，不返回正文；同记忆互斥', async () => {
  const table = 'mem0_inspection_test';
  const memoryId = randomUUID(),
    jobId = randomUUID();
  const userId = `team:${actor.teamId}:account:${accountId}`;
  const scope = {
    jobId,
    leaseOwner: 'test',
    leaseToken: randomUUID(),
    action: 'upsert',
    targetVersion: 1,
    memoryId,
    teamId: actor.teamId,
    accountId,
    userId,
  };
  const body = '仅保留在记忆库中的合成正文，不向核对接口返回。';
  const payload = {
    user_id: userId,
    business_memory_id: memoryId,
    team_id: actor.teamId,
    account_id: accountId,
    business_version: 1,
    sync_job_id: jobId,
    data: body,
    body_hash: createHash('sha256').update(body).digest('hex'),
    lifecycle: 'active',
  };
  const businessScope = new URL(runtimeUrl);
  businessScope.username = 'business_scope';
  businessScope.password = '';
  businessScope.pathname = '/business_scope';
  const config = {
    MEM0_DATABASE_URL: runtimeUrl,
    DATABASE_URL: businessScope.href,
    OPENAI_API_KEY: 'offline',
    MEM0_COLLECTION: table,
  };
  await client.query(`CREATE TABLE ${table}(id uuid PRIMARY KEY, payload jsonb NOT NULL)`);
  try {
    await client.query(
      `INSERT INTO ${table} SELECT gen_random_uuid(), $1::jsonb FROM generate_series(1,1005)`,
      [payload],
    );
    await client.query(`INSERT INTO ${table} VALUES (gen_random_uuid(),$1)`, [
      { ...payload, team_id: randomUUID() },
    ]);
    const result = await inspectMemoryIndex(scope, config);
    assert.equal(result.complete, true);
    assert.equal(result.entries.length, 1005);
    assert.ok(!JSON.stringify(result).includes(body));
    assert.ok(result.entries.every((entry) => entry.contentHash === payload.body_hash));
    let entered, release;
    const started = new Promise((resolve) => {
      entered = resolve;
    });
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const held = withMemoryIndexLock(config, userId, memoryId, async () => {
      entered();
      await gate;
    });
    await started;
    try {
      await assert.rejects(
        withMemoryIndexLock(config, userId, memoryId, async () => {}),
        /MEMORY_INDEX_BUSY/,
      );
    } finally {
      release();
      await held;
    }
  } finally {
    await client.query(`DROP TABLE ${table}`);
  }
});

test('记忆正文固定，禁用启用仅改变治理状态且无需重新确认，同状态不重复入队', async () => {
  const { preference } = await prepared();
  const saved = (await post('/memories/preferences', preference)).json().data.memory;
  const change = (status, version, key = randomUUID()) =>
    post(
      `/memories/${saved.id}/availability`,
      { expectedVersion: version, status, reason: '用户切换可用性。' },
      key,
    );
  const key = randomUUID();
  const disabled = await change('disabled', 1, key);
  assert.equal(disabled.statusCode, 200, disabled.body);
  const off = disabled.json().data;
  assert.equal(off.memory.status, 'disabled');
  assert.equal(off.memory.version, 2);
  assert.equal(off.memory.body, saved.body);
  assert.deepEqual(off.memory.applicability, saved.applicability);
  assert.equal(off.memory.confirmedBy, saved.confirmedBy);
  assert.equal(off.memory.confirmedAt, saved.confirmedAt);
  assert.equal(off.syncJob.action, 'disable');
  assert.equal((await change('disabled', 1, key)).json().meta.replayed, true);
  assert.equal((await change('disabled', 2)).json().data.memory.version, 2);
  assert.equal(await count('memory_sync_jobs'), 2);
  assert.equal((await change('active', 1)).statusCode, 409);
  const enabled = await change('active', 2);
  assert.equal(enabled.statusCode, 200, enabled.body);
  const on = enabled.json().data;
  assert.equal(on.memory.version, 3);
  assert.equal(on.memory.status, 'active');
  assert.equal(on.memory.confirmedVersion, 3);
  assert.equal(on.memory.confirmedAt, saved.confirmedAt);
  assert.equal(on.memory.body, saved.body);
  assert.equal(
    (
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/memories/${saved.id}`,
        headers: identity,
        payload: { body: 'changed' },
      })
    ).statusCode,
    404,
  );
  assert.equal(
    (
      await post(`/memories/${saved.id}/reconfirmations`, {
        expectedVersion: 3,
        confirmed: true,
        reason: 'x',
      })
    ).statusCode,
    404,
  );
  assert.equal(
    (
      await post(`/memories/${saved.id}/availability`, {
        expectedVersion: 3,
        status: 'disabled',
        reason: 'x',
        body: 'changed',
      })
    ).statusCode,
    400,
  );
  const spec = (await app.inject('/api/v1/openapi.json')).json();
  assert.ok(!JSON.stringify(spec).includes('pending_reconfirmation'));
});

test('删除清空记忆及历史副本，幂等重放只返回墓碑，原建议不再出现或恢复', async () => {
  const { preference, job, task, suggestion } = await prepared();
  await client.query(
    'UPDATE memory_preference_extractions SET suggestions=suggestions || suggestions WHERE id=$1',
    [job.id],
  );
  const createKey = randomUUID();
  const saved = (await post('/memories/preferences', preference, createKey)).json().data.memory;
  const key = randomUUID();
  const remove = () =>
    app.inject({
      method: 'DELETE',
      url: `/api/v1/memories/${saved.id}`,
      headers: { ...identity, 'idempotency-key': key },
      payload: { expectedVersion: 1, confirmed: true, reason: suggestion.body },
    });
  const response = await remove();
  assert.equal(response.statusCode, 200, response.body);
  const deleted = response.json().data;
  assert.equal(deleted.memory.status, 'deleted');
  assert.equal(deleted.memory.body, null);
  assert.equal(deleted.syncJob.action, 'delete');
  assert.deepEqual(deleted.memory.provenance.sources, []);
  assert.equal(deleted.memory.confirmationReason, null);
  const versions = (
    await client.query(
      'SELECT body,body_hash,provenance,evidence_refs,uncertainties,confirmation,change_reason FROM memory_versions WHERE memory_id=$1',
      [saved.id],
    )
  ).rows;
  assert.equal(versions.length, 2);
  assert.ok(!JSON.stringify(versions).includes(suggestion.body));
  for (const version of versions) {
    assert.equal(version.body, null);
    assert.equal(version.body_hash, null);
    assert.deepEqual(version.provenance.sources, []);
  }
  assert.equal((await remove()).json().meta.replayed, true);
  const replay = await post('/memories/preferences', preference, createKey);
  assert.equal(replay.statusCode, 201, replay.body);
  assert.equal(replay.json().data.memory.body, null);
  assert.equal((await post('/memories/preferences', preference)).statusCode, 409);
  assert.equal(
    (
      await post(`/memories/${saved.id}/availability`, {
        expectedVersion: 2,
        status: 'active',
        reason: 'x',
      })
    ).statusCode,
    409,
  );
  const suggestions = await writer.suggestions({ taskId: task.id, actor });
  assert.equal(suggestions.suggestions.length, 1);
  assert.equal(suggestions.suggestions[0].index, 1);
  assert.equal(
    (
      await client.query(
        'SELECT suggestions->0 AS first FROM memory_preference_extractions WHERE id=$1',
        [job.id],
      )
    ).rows[0].first,
    null,
  );
  assert.equal(
    (await client.query('SELECT original_request FROM tasks WHERE id=$1', [task.id])).rows[0]
      .original_request,
    task.originalRequest,
  );
  const detail = await app.inject({ url: `/api/v1/memories/${saved.id}`, headers: identity });
  assert.equal(detail.statusCode, 200);
  assert.equal(detail.json().data.body, null);
  assert.equal(detail.json().data.sourceTaskTitle, null);
  assert.equal(detail.json().data.confirmedByName, null);
  assert.equal(detail.json().data.confirmedExperience, null);
});

test('候选状态操作不创建向量任务，删除源候选不撤销独立已确认经验', async () => {
  const { task } = await prepared();
  const body = await candidateInput(task);
  const candidate = (await post(`/tasks/${task.id}/memory-candidates`, body)).json().data;
  const confirmed = (
    await post(`/memories/${candidate.id}/confirmations`, {
      expectedVersion: 1,
      confirmed: true,
      reason: '用户首次确认。',
      evidence: body.evidence,
      applicability: {
        accountId,
        platform: 'douyin',
        roles: ['content'],
        purposes: ['creation'],
        taskId: null,
      },
    })
  ).json().data.confirmed;
  const off = await post(`/memories/${candidate.id}/availability`, {
    expectedVersion: 1,
    status: 'disabled',
    reason: '停用候选',
  });
  assert.equal(off.statusCode, 200, off.body);
  assert.equal(off.json().data.syncJob, null);
  const on = await post(`/memories/${candidate.id}/availability`, {
    expectedVersion: 2,
    status: 'active',
    reason: '重新启用候选',
  });
  assert.equal(on.statusCode, 200, on.body);
  const repeated = await post(`/memories/${candidate.id}/confirmations`, {
    expectedVersion: 3,
    confirmed: true,
    reason: '重复提交首次确认',
    evidence: body.evidence,
    applicability: {
      accountId,
      platform: 'douyin',
      roles: ['content'],
      purposes: ['creation'],
      taskId: null,
    },
  });
  assert.equal(repeated.statusCode, 201, repeated.body);
  assert.equal(repeated.json().data.confirmed.id, confirmed.id);
  const deleted = await app.inject({
    method: 'DELETE',
    url: `/api/v1/memories/${candidate.id}`,
    headers: { ...identity, 'idempotency-key': randomUUID() },
    payload: { expectedVersion: 3, confirmed: true, reason: '删除候选' },
  });
  assert.equal(deleted.statusCode, 200, deleted.body);
  assert.equal(deleted.json().data.syncJob, null);
  assert.equal(await count('memory_sync_jobs'), 1);
  const independent = await writer.get({ memoryId: confirmed.id, actor });
  assert.equal(independent.status, 'active');
  assert.equal(independent.body, body.body);
});

test('删除发生在向量写入回执之前，迟到副本登记后清理且不会恢复正文', async () => {
  const { preference } = await prepared();
  const saved = (await post('/memories/preferences', preference)).json().data.memory;
  let entered, release;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const vectors = new Map();
  const port = {
    async add(body, options) {
      const id = randomUUID();
      vectors.set(id, { id, memory: body, metadata: options.metadata });
      return { results: [{ id }] };
    },
    async get(id) {
      return vectors.get(id) ?? null;
    },
    async update(id, options) {
      const row = vectors.get(id);
      if (row) row.metadata = { ...row.metadata, ...options.metadata };
      return {};
    },
    async delete(id) {
      vectors.delete(id);
      return {};
    },
  };
  const worker = new MemorySyncWorker(business.db, {
    async inspectMemoryIndex(request) {
      return {
        jobId: request.jobId,
        memoryId: request.memoryId,
        collection: 'mem0_test',
        complete: true,
        entries: [...vectors.values()].map((row) => ({
          providerId: row.id,
          jobId: row.metadata.sync_job_id,
          version: row.metadata.business_version,
          contentHash: createHash('sha256').update(row.memory).digest('hex'),
          declaredHash: row.metadata.body_hash,
          lifecycle: row.metadata.lifecycle,
        })),
      };
    },
    async memorySyncReady() {
      return true;
    },
    async runMemorySync(request) {
      const result = await applyMemorySyncWithPort(request, port, 'mem0_test');
      if (request.action === 'upsert') {
        entered();
        await gate;
      }
      return result;
    },
  });
  try {
    worker.start();
    await Promise.race([
      started,
      delay(5000).then(() => {
        throw new Error('sync start timeout');
      }),
    ]);
    const response = await app.inject({
      method: 'DELETE',
      url: `/api/v1/memories/${saved.id}`,
      headers: { ...identity, 'idempotency-key': randomUUID() },
      payload: { expectedVersion: 1, confirmed: true, reason: '删除' },
    });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().data.memory.cleanupStatus, 'pending');
    release();
    const deadline = Date.now() + 8000;
    let current;
    do {
      current = await writer.get({ memoryId: saved.id, actor });
      if (current.cleanupStatus === 'history_retained') break;
      await delay(25);
    } while (Date.now() < deadline);
    assert.equal(current.status, 'deleted');
    assert.equal(current.body, null);
    assert.equal(current.cleanupStatus, 'history_retained');
    assert.equal(vectors.size, 0);
    assert.equal(
      (
        await client.query(
          "SELECT count(*)::int AS n FROM memory_index_entries WHERE memory_id=$1 AND lifecycle<>'deleted'",
          [saved.id],
        )
      ).rows[0].n,
      0,
    );
  } finally {
    release();
    await worker.stop();
  }
});

test('管理读取按团队隔离并分页，生产用途不走管理接口', async () => {
  const { preference, task } = await prepared();
  await post('/memories/preferences', preference);
  await post(`/tasks/${task.id}/memory-candidates`, await candidateInput(task));
  const url = `/api/v1/memories?accountId=${accountId}&purpose=management&limit=1`;
  const first = await app.inject({ url, headers: identity });
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(first.json().data.items.length, 1);
  assert.ok(first.json().data.nextCursor);
  const second = await app.inject({
    url: `${url}&cursor=${first.json().data.nextCursor}`,
    headers: identity,
  });
  assert.equal(second.statusCode, 200);
  assert.equal(second.json().data.items.length, 1);
  assert.notEqual(first.json().data.items[0].id, second.json().data.items[0].id);
  assert.equal(
    (
      await app.inject({
        url: `/api/v1/memories?accountId=${randomUUID()}&purpose=management`,
        headers: identity,
      })
    ).statusCode,
    404,
  );
  assert.equal(
    (
      await app.inject({
        url: `/api/v1/memories?accountId=${accountId}&purpose=creation`,
        headers: identity,
      })
    ).statusCode,
    400,
  );
});

test('模型失败不影响已提交任务，错误脱敏且达到领取上限后不再调用模型', async () => {
  const task = (await createTask()).data.task;
  let calls = 0;
  const worker = new PreferenceExtractionWorker(business.db, {
    extractPreferences: async () => {
      calls++;
      throw new Error('private model diagnostic');
    },
  });
  async function waitFor(predicate) {
    const deadline = Date.now() + 5000;
    do {
      const row = (
        await client.query('SELECT * FROM memory_preference_extractions WHERE task_id=$1', [
          task.id,
        ])
      ).rows[0];
      if (predicate(row)) return row;
      await delay(20);
    } while (Date.now() < deadline);
    throw new Error('worker state timeout');
  }
  try {
    worker.start();
    const row = await waitFor(
      (row) => row.status === 'pending' && row.attempt_count === 1 && row.error,
    );
    assert.equal(row.error, 'PREFERENCE_EXTRACTION_FAILED');
    assert.ok(new Date(row.next_run_at).getTime() > Date.now());
    assert.equal(await count('tasks'), 1);
    assert.equal(await count('memory_records'), 0);
    await worker.stop();
    await client.query(
      "UPDATE memory_preference_extractions SET status='running',attempt_count=3,lease_token=$2,lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
      [row.id, randomUUID()],
    );
    worker.start();
    await waitFor((row) => row.status === 'failed');
    assert.equal(calls, 1);
  } finally {
    await worker.stop();
  }
});

async function memoryBrowser(t, loseOnce = new Set()) {
  const { chromium } = await import('@playwright/test');
  const base = process.env.MEMORY_WRITE_BROWSER_URL;
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  const [cookieName, cookieValue] = identity.cookie.split('=');
  await context.addCookies([{ name: cookieName, value: cookieValue, url: base }]);
  const pending = new Set(),
    commands = [],
    consoleErrors = [];
  await context.route('**/api/**', async (route) => {
    const forward = (async () => {
      const request = route.request(),
        url = new URL(request.url());
      const operation =
        request.method() === 'DELETE'
          ? 'delete'
          : request.method() === 'POST' &&
            (url.pathname.endsWith('/memory-candidates')
              ? 'save'
              : url.pathname.endsWith('/confirmations')
                ? 'confirm'
                : null);
      if (operation)
        commands.push({
          operation,
          key: request.headers()['idempotency-key'],
          body: JSON.parse(request.postData()),
        });
      const response = await app.inject({
        method: request.method(),
        url: url.pathname + url.search,
        headers: { ...request.headers(), origin },
        ...(request.postData() ? { payload: request.postData() } : {}),
      });
      if (operation && [200, 201].includes(response.statusCode) && loseOnce.delete(operation)) {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'RESPONSE_LOST', message: 'synthetic lost response' },
          }),
        });
      } else
        await route.fulfill({
          status: response.statusCode,
          headers: Object.fromEntries(
            Object.entries(response.headers).map(([key, value]) => [
              key,
              Array.isArray(value) ? value.join(', ') : String(value),
            ]),
          ),
          body: response.body,
        });
    })();
    pending.add(forward);
    try {
      await forward;
    } finally {
      pending.delete(forward);
    }
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => consoleErrors.push(error.message));
  t.after(async () => {
    await context.close();
    await browser.close();
    await Promise.allSettled([...pending]);
    assert.deepEqual(consoleErrors, []);
  });
  return { page, base, commands };
}

test(
  '浏览器保存候选并确认经验，回执丢失后刷新重试不重复写入，支持后续状态管理',
  { skip: !process.env.MEMORY_WRITE_BROWSER_URL },
  async (t) => {
    const { mkdir } = await import('node:fs/promises');
    const task = (await createTask('验证 GitHub 项目介绍经验。')).data.task;
    const candidate = await candidateInput(task);
    await client.query('UPDATE tasks SET current_content_version_id=$1 WHERE id=$2', [
      candidate.evidence[0].id,
      task.id,
    ]);
    const { page, base, commands } = await memoryBrowser(t, new Set(['save', 'confirm', 'delete']));
    await page.goto(`${base}/tasks/${task.id}`);
    const panel = page.locator('section[aria-labelledby="memory-candidates-title"]');
    await panel.getByLabel('候选正文', { exact: true }).fill(candidate.body);
    await panel
      .getByLabel('不确定性（每行一条）', { exact: true })
      .fill(candidate.uncertainties.join('\n'));
    await panel.getByLabel('保存理由', { exact: true }).fill(candidate.reason);
    assert.equal(await page.getByRole('heading', { name: '账号偏好建议' }).count(), 0);
    await panel.getByRole('button', { name: '保存候选', exact: true }).click();
    await panel
      .getByText('请填写候选正文、至少一条不确定性和保存理由，并选择证据及参考环节。', {
        exact: true,
      })
      .waitFor();
    assert.equal(await count('memory_records'), 0);
    await panel.getByRole('checkbox', { name: '已保存文案 V1', exact: true }).check();
    await mkdir('artifacts/verification', { recursive: true });
    await panel.screenshot({ path: 'artifacts/verification/d12-candidate-form.png' });
    await panel.getByRole('button', { name: '保存候选', exact: true }).click();
    await panel.getByRole('button', { name: '重试保存候选', exact: true }).waitFor();
    assert.equal(await count('memory_records'), 1);
    assert.equal(await count('memory_sync_jobs'), 0);
    await page.reload();
    await panel.getByRole('button', { name: '重试保存候选', exact: true }).waitFor();
    assert.equal(await panel.getByLabel('候选正文', { exact: true }).isDisabled(), true);
    assert.equal(await panel.getByLabel('候选正文', { exact: true }).inputValue(), candidate.body);
    await panel.getByRole('button', { name: '重试保存候选', exact: true }).click();
    await panel.getByText('候选已保存，尚未进入正式检索。', { exact: true }).waitFor();
    const saved = (await client.query("SELECT * FROM memory_records WHERE type='candidate'"))
      .rows[0];
    assert.equal(await count('memory_records'), 1);
    assert.deepEqual(
      commands.filter((command) => command.operation === 'save')[0],
      commands.filter((command) => command.operation === 'save')[1],
    );
    await mkdir('artifacts/verification', { recursive: true });
    await panel.screenshot({ path: 'artifacts/verification/d12-candidate-saved.png' });
    await panel.getByRole('link', { name: '前往记忆管理确认经验', exact: true }).click();
    const management = page
      .locator('section.detail-panel')
      .filter({ has: page.getByRole('heading', { name: '记忆详情', exact: true }) });
    const form = management.getByRole('form', { name: '确认经验', exact: true });
    await form
      .getByLabel('确认依据', { exact: true })
      .fill('已核对文案证据，作为表达方法参考，尚不代表效果已验证。');
    assert.equal(await form.getByLabel('适用范围', { exact: true }).inputValue(), 'task');
    await form.getByLabel('适用范围', { exact: true }).selectOption('account');
    await form.getByRole('checkbox', { name: /我已核对正文/ }).check();
    await management.getByText(candidate.uncertainties[0], { exact: true }).waitFor();
    await management.getByText('查看保存时的证据内容', { exact: true }).click();
    await management.getByText('synthetic', { exact: true }).waitFor();
    await management.screenshot({ path: 'artifacts/verification/d12-experience-confirmation.png' });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      true,
    );
    await management.screenshot({
      path: 'artifacts/verification/d12-experience-confirmation-mobile.png',
    });
    await page.setViewportSize({ width: 1440, height: 1100 });
    await form.getByRole('button', { name: '确认经验', exact: true }).click();
    await form.getByRole('button', { name: '重试确认经验', exact: true }).waitFor();
    assert.equal(await count('memory_records'), 2);
    assert.equal(await count('memory_sync_jobs'), 1);
    await page.reload();
    await form.getByRole('button', { name: '重试确认经验', exact: true }).waitFor();
    assert.equal(await form.getByLabel('适用范围', { exact: true }).isDisabled(), true);
    await form.getByRole('button', { name: '重试确认经验', exact: true }).click();
    await page
      .getByText('经验已确认，已创建独立记录；索引同步成功后才可检索。', { exact: true })
      .waitFor();
    assert.equal(await count('memory_records'), 2);
    assert.equal(await count('memory_sync_jobs'), 1);
    assert.deepEqual(
      commands.filter((command) => command.operation === 'confirm')[0],
      commands.filter((command) => command.operation === 'confirm')[1],
    );
    const confirmed = (
      await client.query("SELECT * FROM memory_records WHERE type='confirmed_experience'")
    ).rows[0];
    assert.equal(confirmed.source_candidate_id, saved.id);
    assert.equal(confirmed.confirmed_by, actor.id);
    assert.equal(confirmed.applicability.taskId, null);
    assert.deepEqual(confirmed.applicability.roles, ['content', 'review']);
    assert.deepEqual(confirmed.applicability.purposes, ['creation']);
    assert.equal(confirmed.provenance.evidence[0].version, '1');
    assert.equal(await management.getByRole('button', { name: /编辑|重新确认/ }).count(), 0);
    // Deep links still open the intended candidate when it falls outside the first list page.
    for (let index = 0; index < 21; index++) {
      const filler = await post(`/tasks/${task.id}/memory-candidates`, {
        ...candidate,
        body: `分页验证候选 ${index}`,
      });
      assert.equal(filler.statusCode, 201, filler.body);
    }
    await page.goto(`${base}/memories?memoryId=${saved.id}`);
    await management.getByRole('link', { name: '查看已确认经验', exact: true }).waitFor();
    assert.equal(
      await management.getByRole('button', { name: '确认经验', exact: true }).count(),
      0,
    );
    await management.getByRole('link', { name: '查看已确认经验', exact: true }).click();
    await management.getByRole('button', { name: '禁用记忆', exact: true }).click();
    await management.getByRole('button', { name: '启用记忆', exact: true }).waitFor();
    assert.equal(
      (await client.query('SELECT status FROM memory_records WHERE id=$1', [confirmed.id])).rows[0]
        .status,
      'disabled',
    );
    await management.getByRole('button', { name: '启用记忆', exact: true }).click();
    await management.getByRole('button', { name: '禁用记忆', exact: true }).waitFor();
    await management.getByRole('button', { name: '删除记忆（不可恢复）', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: 'artifacts/verification/d12-memory-delete-dialog-mobile.png' });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      true,
    );
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page
      .getByRole('dialog', { name: '删除这条记忆？', exact: true })
      .getByRole('button', { name: '取消', exact: true })
      .click();
    assert.equal(commands.filter((command) => command.operation === 'delete').length, 0);
    await management.getByRole('button', { name: '删除记忆（不可恢复）', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '确认删除', exact: true }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: '重试同一次删除', exact: true })
      .waitFor();
    await page.reload();
    await management.getByRole('button', { name: '重试删除记忆', exact: true }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: '重试同一次删除', exact: true })
      .click();
    await management.getByText('正文、历史正文及记忆内来源副本已清空。', { exact: true }).waitFor();
    assert.deepEqual(
      commands.filter((command) => command.operation === 'delete')[0],
      commands.filter((command) => command.operation === 'delete')[1],
    );
    await page.goto(`${base}/memories?memoryId=${saved.id}`);
    await management
      .getByText('该候选对应的已确认经验已删除，不能再次恢复。', { exact: true })
      .waitFor();
    assert.equal(
      await management.getByRole('button', { name: '确认经验', exact: true }).count(),
      0,
    );
  },
);

test(
  '浏览器阻止无证据、未绑定账号时保存候选',
  { skip: !process.env.MEMORY_WRITE_BROWSER_URL },
  async (t) => {
    const task = (await createTask('没有可用证据的任务。')).data.task;
    const { page, base, commands } = await memoryBrowser(t);
    await page.goto(`${base}/tasks/${task.id}`);
    const panel = page.locator('section[aria-labelledby="memory-candidates-title"]');
    await panel
      .getByText('暂无可用证据。请先保存文案、完成研究，或核实发布结果。', { exact: true })
      .waitFor();
    assert.equal(
      await panel.getByRole('button', { name: '保存候选', exact: true }).isDisabled(),
      true,
    );
    await client.query('UPDATE tasks SET account_id=NULL WHERE id=$1', [task.id]);
    await page.reload();
    await panel.getByText('任务尚未绑定账号，暂不能保存候选经验。', { exact: true }).waitFor();
    assert.equal(
      await panel.getByRole('button', { name: '保存候选', exact: true }).isDisabled(),
      true,
    );
    assert.equal(commands.length, 0);
  },
);

test(
  '浏览器确认遇到候选并发禁用会拒绝，刷新后重新启用可按新版本确认',
  { skip: !process.env.MEMORY_WRITE_BROWSER_URL },
  async (t) => {
    const task = (await createTask('确认并发状态检查。')).data.task;
    const body = await candidateInput(task);
    const saved = (await post(`/tasks/${task.id}/memory-candidates`, body)).json().data;
    const { page, base } = await memoryBrowser(t);
    await page.goto(`${base}/memories?memoryId=${saved.id}`);
    const form = page.getByRole('form', { name: '确认经验', exact: true });
    await form.getByLabel('确认依据', { exact: true }).fill('只对当前任务参考。');
    await form.getByRole('checkbox', { name: /我已核对正文/ }).check();
    const disabled = await post(`/memories/${saved.id}/availability`, {
      expectedVersion: 1,
      status: 'disabled',
      reason: '另一操作者禁用',
    });
    assert.equal(disabled.statusCode, 200);
    await form.getByRole('button', { name: '确认经验', exact: true }).click();
    await form.getByText('仅可确认有效候选经验。', { exact: true }).waitFor();
    assert.equal(await count('memory_records'), 1);
    assert.equal(await count('memory_sync_jobs'), 0);
    await page.reload();
    await page.getByText('候选已禁用，启用后才可确认经验。', { exact: true }).waitFor();
    const management = page
      .locator('section.detail-panel')
      .filter({ has: page.getByRole('heading', { name: '记忆详情', exact: true }) });
    await management.getByRole('button', { name: '启用记忆', exact: true }).click();
    await form.getByLabel('确认依据', { exact: true }).fill('启用后重新核对，仅本任务参考。');
    await form.getByRole('checkbox', { name: /我已核对正文/ }).check();
    await form.getByRole('button', { name: '确认经验', exact: true }).click();
    await page
      .getByText('经验已确认，已创建独立记录；索引同步成功后才可检索。', { exact: true })
      .waitFor();
    const confirmed = (
      await client.query("SELECT * FROM memory_records WHERE type='confirmed_experience'")
    ).rows[0];
    assert.equal(confirmed.applicability.taskId, task.id);
    assert.equal(confirmed.source_candidate_version, 3);
  },
);
