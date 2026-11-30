import assert from 'node:assert/strict';
import { before, beforeEach, after, test } from 'node:test';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { once } from 'node:events';
import pg from 'pg';
import { runMigrations } from './migrations.mjs';
import { createBusinessDatabase } from '../backend/src/database.ts';
import { MemoryQueryService } from '../backend/src/memory/query-service.ts';
import { MemorySearchService } from '../backend/src/memory/search-service.ts';
import { MemoryWriteService } from '../backend/src/memory/write-service.ts';
import { AgentClient } from '../backend/src/agent-client.ts';
import { createApp } from '../backend/src/app.ts';
import { createAgentService } from '../agent/src/service.ts';
import { createMemoryQueryTool } from '../agent/src/memory/query-tool.ts';
import { searchMemoryIndex } from '../agent/src/memory/search-adapter.ts';
import { MemorySearchError } from '../agent/src/memory/search-runtime.ts';
import { MemoryIndexSearchResultSchema, getOpenApiDocument } from '@multi-agent-ops/shared';
import Ajv from 'ajv';
import { AuthService } from '../backend/src/auth.ts';
import { hashPassword } from '../backend/src/password.ts';
import { TaskService } from '../backend/src/task-service.ts';
import {
  assertAttemptMemoryUsable,
  assertContentMemoryUsable,
} from '../backend/src/memory/context-service.ts';
import { contentModel, stepModel } from '../backend/src/execution-model.ts';
import { taskContents, executionSteps } from '../backend/src/schema.ts';
import { eq } from 'drizzle-orm';

const envPath = new URL('../.env', import.meta.url);
const env = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
const adminUrl = process.env.MIGRATION_TEST_ADMIN_URL
  ? new URL(process.env.MIGRATION_TEST_ADMIN_URL)
  : new URL(`postgresql://127.0.0.1:${env.POSTGRES_PORT || '5432'}/postgres`);
if (!process.env.MIGRATION_TEST_ADMIN_URL) {
  if (!env.POSTGRES_USER || !env.POSTGRES_PASSWORD) throw new Error('需要本机隔离数据库管理配置。');
  adminUrl.username = env.POSTGRES_USER;
  adminUrl.password = env.POSTGRES_PASSWORD;
}
if (!['127.0.0.1', 'localhost'].includes(adminUrl.hostname))
  throw new Error('仅允许本机隔离测试数据库。');
const name = `memory_query_test_${randomBytes(8).toString('hex')}`;
const admin = new pg.Client({ connectionString: adminUrl.href, connectionTimeoutMillis: 5000 });
const token = randomBytes(32).toString('hex');
const origin = 'http://127.0.0.1:5173';
const password = 'synthetic-query-password';
let storedHash;
const input = { query: '中文图文创作经验', goal: '帮助当前步骤选择表达方式' };
let created = false,
  sql,
  business,
  app,
  agent,
  backendUrl,
  agentUrl,
  execution,
  owner,
  tool,
  hits,
  searches,
  behavior;

before(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  created = true;
  const target = new URL(adminUrl);
  target.pathname = `/${name}`;
  sql = new pg.Client({ connectionString: target.href });
  await sql.connect();
  await runMigrations(sql, 'migrate');
  business = createBusinessDatabase(target.href);
  storedHash = await hashPassword(password);
  // Bind Backend first so the Agent's authorization callback uses real HTTP.
  const clientOptions = { baseUrl: 'http://127.0.0.1:1', serviceToken: token };
  const indexClient = {
    searchMemoryIndex: (request, signal) =>
      new AgentClient({ ...clientOptions, baseUrl: agentUrl }).searchMemoryIndex(request, signal),
    searchManagementMemoryIndex: (request, signal) =>
      new AgentClient({ ...clientOptions, baseUrl: agentUrl }).searchManagementMemoryIndex(
        request,
        signal,
      ),
  };
  app = createApp({
    tasks: new TaskService(business.db, () => new Date(), { executorMode: 'mock' }),
    memory: new MemoryWriteService(business.db),
    auth: new AuthService(
      business.db,
      { secret: randomBytes(32), trustedOrigins: [origin], secureCookie: false },
      { accountAttempts: 100, ipAttempts: 100 },
    ),
    logging: false,
    checkDatabase: async () => ({ status: 'ready', database: 'connected' }),
    checkAgent: async () => {
      throw new Error('unused');
    },
    agentRuns: {
      serviceToken: token,
      memorySearch: new MemorySearchService(new MemoryQueryService(business.db), indexClient),
    },
  });
  backendUrl = await app.listen({ port: 0, host: '127.0.0.1' });
  agent = createAgentService({
    serviceToken: token,
    backendBaseUrl: backendUrl,
    searchMemoryIndex: async (request, _env, signal) => {
      searches.push(request);
      signal.throwIfAborted();
      if (behavior) await behavior(request, signal);
      return {
        candidates: await searchMemoryIndex(
          { search: async () => ({ results: hits }) },
          { ...request, collection: 'mem0_test' },
        ),
      };
    },
  });
  agent.server.listen(0, '127.0.0.1');
  await once(agent.server, 'listening');
  agentUrl = `http://127.0.0.1:${agent.server.address().port}`;
});
beforeEach(async () => {
  await sql.query('TRUNCATE teams,tasks,idempotency_records CASCADE');
  hits = [];
  searches = [];
  behavior = undefined;
  owner = await seedOwner();
  execution = await seedExecution(owner);
  tool = createMemoryQueryTool({ execution, backendBaseUrl: backendUrl, serviceToken: token });
});
after(async () => {
  try {
    await agent?.close();
    await app?.close();
    await business?.close();
    await sql?.end();
    if (created) await admin.query(`DROP DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
});
async function seedOwner() {
  const login = randomUUID();
  const teamId = (await sql.query("INSERT INTO teams(name) VALUES ('query test') RETURNING id"))
    .rows[0].id;
  const member = (
    await sql.query(
      "INSERT INTO members(team_id,login,password_hash,display_name,role) VALUES ($1,$2,$3,'Test','operator') RETURNING *",
      [teamId, login, storedHash],
    )
  ).rows[0];
  const accountId = (
    await sql.query(
      "INSERT INTO accounts(team_id,display_name,platform) VALUES ($1,'Test','douyin') RETURNING id",
      [teamId],
    )
  ).rows[0].id;
  return {
    login,
    teamId,
    accountId,
    actor: {
      id: member.id,
      teamId,
      role: member.role,
      status: member.status,
      version: member.version,
      displayName: member.display_name,
    },
  };
}
async function seedExecution(owner, role = 'content') {
  const taskId = (
    await sql.query(
      "INSERT INTO tasks(team_id,account_id,created_by,title,original_request,execution_status,work_generation) VALUES ($1,$2,$3,'Test','Synthetic','running',1) RETURNING id",
      [owner.teamId, owner.accountId, owner.actor.id],
    )
  ).rows[0].id;
  const binding = {
    taskId,
    attemptId: randomUUID(),
    stepId: randomUUID(),
    inputSnapshotId: randomUUID(),
    callId: randomUUID(),
    executorId: randomUUID(),
    claimToken: randomUUID(),
    generation: 1,
  };
  await sql.query(
    `INSERT INTO execution_attempts(id,task_id,attempt_no,generation,status,executor_mode,config_snapshot,requested_by,executor_id,claim_token,claimed_at,heartbeat_at,lease_expires_at)
    VALUES ($1,$2,1,1,'running','agent',$3,$4,$5,$6,clock_timestamp(),clock_timestamp(),clock_timestamp()+interval '5 minutes')`,
    [
      binding.attemptId,
      taskId,
      { mode: 'agent', executorVersion: 1, configuration: {} },
      owner.actor.id,
      binding.executorId,
      binding.claimToken,
    ],
  );
  await sql.query('UPDATE tasks SET current_attempt_id=$1 WHERE id=$2', [
    binding.attemptId,
    taskId,
  ]);
  const frozen = {
    execution: {
      taskId,
      attemptId: binding.attemptId,
      stepId: binding.stepId,
      inputSnapshotId: binding.inputSnapshotId,
    },
    accountContext: { accountId: owner.accountId },
  };
  await sql.query(
    "INSERT INTO execution_steps(id,attempt_id,ordinal,role,status,started_at,input_snapshot_id,frozen_input) VALUES ($1,$2,0,$3,'running',clock_timestamp(),$4,$5)",
    [binding.stepId, binding.attemptId, role, binding.inputSnapshotId, frozen],
  );
  await sql.query(
    `INSERT INTO task_execution_calls(id,task_id,attempt_id,step_id,call_no,retry_no,kind,status,pricing_ref,reserved_tokens,reserved_cost_micros_cny,charged_tokens,charged_cost_micros_cny,started_at,deadline_at,input_snapshot_id)
    VALUES ($1,$2,$3,$4,1,0,'model','running','synthetic',0,0,0,0,clock_timestamp(),clock_timestamp()+interval '5 minutes',$5)`,
    [binding.callId, taskId, binding.attemptId, binding.stepId, binding.inputSnapshotId],
  );
  return binding;
}
async function seedMemory({
  identity = owner,
  type = 'confirmed_experience',
  indexed = true,
  roles = ['content', 'review'],
  taskId = null,
  body = `已确认的合成经验 ${randomUUID()}`,
} = {}) {
  const hash = createHash('sha256').update(body).digest('hex');
  const applicability = {
    accountId: identity.accountId,
    platform: 'douyin',
    roles,
    purposes: ['creation'],
    taskId,
  };
  const memoryId = (
    await sql.query(
      `INSERT INTO memory_records(team_id,account_id,platform,type,current_version,status,body,body_hash,applicability,scope,confirmed_by,confirmed_at,confirmation_reason,confirmed_version)
    VALUES ($1,$2,'douyin',$3,1,'active',$4,$5,$6,'指定账号',$7,clock_timestamp(),'人工确认合成依据',1) RETURNING id`,
      [identity.teamId, identity.accountId, type, body, hash, applicability, identity.actor.id],
    )
  ).rows[0].id;
  await sql.query(
    "INSERT INTO memory_versions(memory_id,version,body,body_hash,applicability,change_reason) VALUES ($1,1,$2,$3,$4,'test')",
    [memoryId, body, hash, applicability],
  );
  const providerId = randomUUID();
  if (indexed) {
    const jobId = (
      await sql.query(
        "INSERT INTO memory_sync_jobs(team_id,memory_id,target_version,action,status,finished_at) VALUES ($1,$2,1,'upsert','succeeded',clock_timestamp()) RETURNING id",
        [identity.teamId, memoryId],
      )
    ).rows[0].id;
    await sql.query(
      "INSERT INTO memory_index_entries(team_id,memory_id,version,collection,provider_id,job_id,content_hash,lifecycle) VALUES ($1,$2,1,'mem0_test',$3,$4,$5,'active')",
      [identity.teamId, memoryId, providerId, jobId, hash],
    );
  }
  hits.push({
    id: providerId,
    score: 0.9,
    memory: '伪造向量正文不得返回',
    metadata: { memory_type: 'confirmed_experience' },
  });
  return { memoryId, providerId, body };
}
const query = () => tool.query(input, AbortSignal.timeout(10_000));
async function changeAvailability(memoryId, status = 'disabled', expectedVersion = 1) {
  return new MemoryWriteService(business.db).write({
    operation: 'setMemoryAvailability',
    body: { expectedVersion, status, reason: '验收时改变可用性' },
    actor: owner.actor,
    memoryId,
    key: randomUUID(),
    requestId: randomUUID(),
  });
}

test('SDK MCP 工具经双向 HTTP 完成执行权校验、搜索与业务正文复核，重复查询仅提醒', async (t) => {
  const memory = await seedMemory();
  const server = tool.createServer(new AbortController().signal);
  t.after(() => server.instance.close());
  let nextId = 1;
  const pending = new Map();
  const transport = {
    start: async () => {},
    close: async () => {},
    send: async (message) => {
      if ('id' in message) pending.get(message.id)?.(message);
    },
  };
  await server.instance.connect(transport);
  const rpc = (method, params) => {
    const id = nextId++;
    const result = new Promise((resolve) => pending.set(id, resolve));
    transport.onmessage({ jsonrpc: '2.0', id, method, params });
    return result;
  };
  await rpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'memory-query-test', version: '1' },
  });
  const listed = (await rpc('tools/list', {})).result.tools;
  assert.deepEqual(Object.keys(listed[0].inputSchema.properties), ['query', 'goal']);
  assert.ok(!JSON.stringify(listed).includes(execution.claimToken));
  assert.ok(!JSON.stringify(listed).includes(token));
  const called = (
    await rpc('tools/call', { name: 'search_confirmed_experience', arguments: input })
  ).result;
  assert.equal(called.isError, false);
  assert.equal(called.structuredContent.items[0].id, memory.memoryId);
  assert.equal(called.structuredContent.items[0].body, memory.body);
  assert.equal(called.structuredContent.items[0].version, 1);
  assert.equal(called.structuredContent.searchAttempts, 1);
  await query();
  assert.equal(searches.length, 2);
  assert.equal(searches[0].userId, `team:${owner.teamId}:account:${owner.accountId}`);
});

test('跨团队、跨账号、其他任务和不适用角色均排除；伪造 metadata 不能提升候选或偏好', async () => {
  const allowed = await seedMemory();
  await seedMemory({ identity: await seedOwner() });
  const otherTask = await seedExecution(owner);
  await seedMemory({ taskId: otherTask.taskId });
  await seedMemory({ roles: ['review'] });
  await seedMemory({ type: 'candidate' });
  await seedMemory({ type: 'account_preference' });
  const result = await query();
  assert.deepEqual(
    result.items.map((item) => item.id),
    [allowed.memoryId],
  );
});

test('空库和未就绪索引分别返回状态，不发起搜索', async () => {
  assert.equal((await query()).reason, 'no_results');
  await seedMemory({ indexed: false });
  const result = await query();
  assert.equal(result.reason, 'index_not_ready');
  assert.equal(result.searchAttempts, 0);
  assert.equal(searches.length, 0);
});

test('全部通过复核的结果返回，不受应用层条数上限裁剪', async () => {
  for (let i = 0; i < 24; i++) await seedMemory();
  assert.equal((await query()).items.length, 24);
});

test('重复投影只返回一份正文，不能掩盖其他有效记忆的索引缺失', async () => {
  const memory = await seedMemory();
  const duplicate = randomUUID();
  await sql.query(
    `INSERT INTO memory_index_entries(team_id,memory_id,version,collection,provider_id,job_id,content_hash,lifecycle)
    SELECT team_id,memory_id,version,collection,$2,job_id,content_hash,lifecycle FROM memory_index_entries WHERE memory_id=$1`,
    [memory.memoryId, duplicate],
  );
  hits.push({ id: duplicate, score: 0.95 });
  await seedMemory({ indexed: false });
  const result = await query();
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].score, 0.95);
  assert.equal(result.reason, 'index_not_ready');
});

for (const code of ['MEMORY_SEARCH_TRANSIENT', 'AGENT_REQUEST_TIMEOUT'])
  test(`临时失败 ${code} 后自动重试一次，成功返回正文`, async () => {
    await seedMemory();
    behavior = async () => {
      if (searches.length === 1) throw new MemorySearchError(code);
    };
    const result = await query();
    assert.equal(result.items.length, 1);
    assert.equal(result.searchAttempts, 2);
    assert.equal(searches.length, 2);
  });

test('两次失败返回明确不可用；未命中与不可用可区分', async () => {
  await seedMemory();
  behavior = async () => {
    throw new MemorySearchError('MEMORY_SEARCH_TRANSIENT');
  };
  const failed = await query();
  assert.equal(failed.reason, 'semantic_unavailable');
  assert.equal(failed.semanticUnavailable, true);
  assert.equal(failed.searchAttempts, 2);
  behavior = undefined;
  hits = [];
  const noHits = await query();
  assert.equal(noHits.reason, 'no_results');
  assert.equal(noHits.semanticUnavailable, false);
  assert.equal(searches.length, 3);
});

test('永久不可用不重试，也不伪装为未命中', async () => {
  await seedMemory();
  behavior = async () => {
    throw new MemorySearchError('MEMORY_SEARCH_UNAVAILABLE');
  };
  const result = await query();
  assert.equal(result.reason, 'semantic_unavailable');
  assert.equal(searches.length, 1);
});

test('非法内部响应不自动重试', async () => {
  await seedMemory();
  behavior = () => MemoryIndexSearchResultSchema.parse({ candidates: [{ body: 'invalid' }] });
  await assert.rejects(query(), /MEMORY_QUERY_FAILED/);
  assert.equal(searches.length, 1);
});

test('调用者取消沿双向 HTTP 中止搜索，不产生第二次尝试', async () => {
  await seedMemory();
  let markStarted, markAborted;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  const aborted = new Promise((resolve) => {
    markAborted = resolve;
  });
  behavior = (_request, signal) =>
    new Promise((_resolve, reject) => {
      markStarted();
      signal.addEventListener(
        'abort',
        () => {
          markAborted();
          reject(new Error('cancelled'));
        },
        { once: true },
      );
    });
  const controller = new AbortController();
  const pending = assert.rejects(tool.query(input, controller.signal));
  await started;
  controller.abort();
  await pending;
  await Promise.race([
    aborted,
    new Promise((_resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('cancellation did not propagate')), 3000);
      timer.unref();
    }),
  ]);
  assert.equal(searches.length, 1);
});

test('检索途中禁用记忆，正文不得返回；重新启用须等待新版本索引', async () => {
  const memory = await seedMemory();
  behavior = () => changeAvailability(memory.memoryId);
  const result = await query();
  assert.equal(result.items.length, 0);
  behavior = undefined;
  await changeAvailability(memory.memoryId, 'active', 2);
  assert.equal((await query()).reason, 'index_not_ready');
  assert.equal(searches.length, 1);
});

test('检索途中取消执行，结果拒绝且不重试', async () => {
  await seedMemory();
  behavior = () =>
    sql.query('UPDATE execution_attempts SET cancel_requested_at=clock_timestamp() WHERE id=$1', [
      execution.attemptId,
    ]);
  await assert.rejects(query(), /MEMORY_QUERY_EXECUTION_STALE/);
  assert.equal(searches.length, 1);
});

test('检索途中删除记忆，旧向量正文不会从工具返回', async () => {
  const memory = await seedMemory();
  behavior = () =>
    new MemoryWriteService(business.db).write({
      operation: 'deleteMemory',
      body: { expectedVersion: 1, confirmed: true, reason: '验收删除' },
      actor: owner.actor,
      memoryId: memory.memoryId,
      key: randomUUID(),
      requestId: randomUUID(),
    });
  assert.equal((await query()).items.length, 0);
  assert.equal(
    (await sql.query('SELECT body FROM memory_records WHERE id=$1', [memory.memoryId])).rows[0]
      .body,
    null,
  );
  assert.equal(searches.length, 1);
});

test('首次失败并取消后，第二次检索不启动', async () => {
  await seedMemory();
  behavior = async () => {
    await sql.query(
      'UPDATE execution_attempts SET cancel_requested_at=clock_timestamp() WHERE id=$1',
      [execution.attemptId],
    );
    throw new MemorySearchError('MEMORY_SEARCH_TRANSIENT');
  };
  await assert.rejects(query(), /MEMORY_QUERY_EXECUTION_STALE/);
  assert.equal(searches.length, 1);
});

test('过期租约、错误凭据、旧快照、错误调用和未开放角色在搜索前被拒绝', async () => {
  await seedMemory();
  for (const key of [
    'claimToken',
    'inputSnapshotId',
    'callId',
    'taskId',
    'attemptId',
    'executorId',
  ]) {
    const wrong = createMemoryQueryTool({
      execution: { ...execution, [key]: randomUUID() },
      backendBaseUrl: backendUrl,
      serviceToken: token,
    });
    await assert.rejects(
      wrong.query(input, AbortSignal.timeout(5000)),
      /MEMORY_QUERY_EXECUTION_STALE/,
    );
  }
  for (const role of ['supervisor']) {
    const restricted = createMemoryQueryTool({
      execution: await seedExecution(owner, role),
      backendBaseUrl: backendUrl,
      serviceToken: token,
    });
    await assert.rejects(
      restricted.query(input, AbortSignal.timeout(5000)),
      /MEMORY_QUERY_FORBIDDEN/,
    );
  }
  await sql.query('UPDATE execution_attempts SET lease_expires_at=heartbeat_at WHERE id=$1', [
    execution.attemptId,
  ]);
  await assert.rejects(query(), /MEMORY_QUERY_EXECUTION_STALE/);
  assert.equal(searches.length, 0);
});

test('任务账号解绑后旧冻结输入失效，Review 可在自身有效步骤查询', async () => {
  await seedMemory();
  const review = await seedExecution(owner, 'review');
  const reviewTool = createMemoryQueryTool({
    execution: review,
    backendBaseUrl: backendUrl,
    serviceToken: token,
  });
  assert.equal((await reviewTool.query(input, AbortSignal.timeout(5000))).items.length, 1);
  await sql.query('UPDATE tasks SET account_id=NULL WHERE id=$1', [execution.taskId]);
  await assert.rejects(query(), /MEMORY_QUERY_EXECUTION_STALE/);
  assert.equal(searches.length, 1);
});

test('内部入口需要服务凭据，拒绝模型附加范围字段，索引入口也会独立检查执行权', async () => {
  await seedMemory();
  for (const [base, path] of [
    [backendUrl, 'memory-queries/search'],
    [backendUrl, 'memory-queries/authorize'],
    [agentUrl, 'memory-index/search'],
    [backendUrl, 'memory-queries/management-authorize'],
    [agentUrl, 'memory-index/management-search'],
  ]) {
    const response = await fetch(`${base}/internal/v1/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ execution, input }),
    });
    assert.equal(response.status, 401);
    await response.body.cancel();
  }
  await assert.rejects(
    tool.query({ ...input, accountId: owner.accountId }, AbortSignal.timeout(5000)),
  );
  const malformed = await app.inject({
    method: 'POST',
    url: '/internal/v1/memory-queries/search',
    headers: { authorization: `Bearer ${token}` },
    payload: { execution, input, purpose: 'reflection' },
  });
  assert.equal(malformed.statusCode, 400);
  const stale = await fetch(`${agentUrl}/internal/v1/memory-index/search`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ execution: { ...execution, claimToken: randomUUID() }, input }),
  });
  assert.equal(stale.status, 409);
  await stale.body.cancel();
  assert.equal(searches.length, 0);
});

async function managementHeaders() {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { origin, 'idempotency-key': randomUUID() },
    payload: { login: owner.login, password },
  });
  assert.equal(response.statusCode, 200, response.body);
  return {
    origin,
    cookie: response.headers['set-cookie'].split(';')[0],
    'x-csrf-token': response.json().data.csrfToken,
  };
}
const managementInput = () => ({
  accountId: owner.accountId,
  query: '如何写好项目介绍',
  role: 'content',
  purpose: 'creation',
  taskId: null,
});
const managementSearch = (headers, overrides = {}) =>
  app.inject({
    method: 'POST',
    url: '/api/v1/memories/search',
    headers,
    payload: { ...managementInput(), ...overrides },
  });
const contextRead = (headers, taskId = execution.taskId, query = {}) =>
  app.inject({
    method: 'GET',
    headers,
    url: `/api/v1/tasks/${taskId}/memory-context?${new URLSearchParams(query)}`,
  });
async function taskRead(headers, taskId = execution.taskId) {
  const response = await app.inject({ method: 'GET', headers, url: `/api/v1/tasks/${taskId}` });
  assert.equal(response.statusCode, 200, response.body);
  return response.json().data;
}
const taskPost = (headers, path, payload) =>
  app.inject({
    method: 'POST',
    headers: { ...headers, 'idempotency-key': randomUUID() },
    url: `/api/v1/tasks/${execution.taskId}${path}`,
    payload,
  });
async function draft(refs = [], binding = execution, origin = binding.attemptId, parent = null) {
  const body = '项目介绍合成稿。';
  const row = (
    await sql.query(
      `INSERT INTO task_contents(task_id,origin_attempt_id,parent_version_id,source_kind,version_no,body,content_hash,used_memory_refs,created_by)
    VALUES ($1,$2,$3,'manual',(SELECT coalesce(max(version_no),0)+1 FROM task_contents WHERE task_id=$1),$4,$5,$6,$7) RETURNING *`,
      [
        binding.taskId,
        origin,
        parent,
        body,
        createHash('sha256').update(body).digest('hex'),
        JSON.stringify(refs),
        owner.actor.id,
      ],
    )
  ).rows[0];
  await sql.query('UPDATE tasks SET current_content_version_id=$1 WHERE id=$2', [
    row.id,
    binding.taskId,
  ]);
  return row;
}
async function finishRound() {
  await sql.query(
    "UPDATE task_execution_calls SET status='succeeded',finished_at=clock_timestamp() WHERE attempt_id=$1",
    [execution.attemptId],
  );
  await sql.query(
    "UPDATE execution_steps SET status='completed',finished_at=clock_timestamp() WHERE attempt_id=$1",
    [execution.attemptId],
  );
  await sql.query(
    "UPDATE execution_attempts SET status='ready',finished_at=clock_timestamp(),executor_id=NULL,claim_token=NULL,claimed_at=NULL,heartbeat_at=NULL,lease_expires_at=NULL,next_run_at=NULL WHERE id=$1",
    [execution.attemptId],
  );
  await sql.query("UPDATE tasks SET execution_status='ready' WHERE id=$1", [execution.taskId]);
}
async function submitDraftReview(headers, content) {
  const detail = await taskRead(headers);
  const response = await taskPost(headers, '/reviews', {
    expectedRevision: detail.task.revision,
    contentVersionId: content.id,
  });
  assert.equal(response.statusCode, 202, response.body);
  return response.json().data;
}
async function approveDraft(headers, content, review) {
  const detail = await taskRead(headers);
  return taskPost(headers, '/approvals', {
    expectedRevision: detail.task.revision,
    contentVersionId: content.id,
    reviewCycleId: review.id,
    accountId: owner.accountId,
    contentHash: content.content_hash,
  });
}
async function managementList(headers, query = {}) {
  return app.inject({
    method: 'GET',
    headers,
    url: `/api/v1/memories?${new URLSearchParams({ accountId: owner.accountId, purpose: 'management', ...query })}`,
  });
}

test('管理文字查找覆盖候选与禁用项，按字面匹配、大小写不敏感且不调用嵌入', async () => {
  const headers = await managementHeaders();
  const first = await seedMemory({ type: 'candidate', indexed: false, body: 'Alpha%_中文经验' });
  const second = await seedMemory({ body: 'Alpha%_另一条经验' });
  await changeAvailability(second.memoryId);
  await seedMemory({ body: 'AlphaXYZ中文经验' });
  await seedMemory({ identity: await seedOwner(), body: 'Alpha%_其他团队' });
  const page = await managementList(headers, { query: 'alpha%_', limit: '1' });
  assert.equal(page.statusCode, 200, page.body);
  assert.equal(page.json().data.items.length, 1);
  const next = await managementList(headers, {
    query: 'alpha%_',
    cursor: page.json().data.nextCursor,
    limit: '1',
  });
  assert.equal(next.statusCode, 200, next.body);
  assert.deepEqual(
    new Set([...page.json().data.items, ...next.json().data.items].map((row) => row.id)),
    new Set([first.memoryId, second.memoryId]),
  );
  assert.equal(
    (await managementList(headers, { query: '中文', cursor: page.json().data.nextCursor }))
      .statusCode,
    400,
  );
  const filtered = await managementList(headers, { query: 'alpha%_', status: 'disabled' });
  assert.deepEqual(
    filtered.json().data.items.map((row) => row.id),
    [second.memoryId],
  );
  assert.equal(searches.length, 0);
  assert.equal((await managementList(headers, { purpose: 'creation' })).statusCode, 400);
});

test('删除后文字查找只匹配 tombstone 元数据，不能查回历史正文', async () => {
  const memory = await seedMemory({ body: 'DeletedSecretPhrase' });
  await new MemoryWriteService(business.db).write({
    operation: 'deleteMemory',
    actor: owner.actor,
    memoryId: memory.memoryId,
    body: { expectedVersion: 1, confirmed: true, reason: '测试删除' },
    key: randomUUID(),
    requestId: randomUUID(),
  });
  const headers = await managementHeaders();
  assert.deepEqual((await managementList(headers, { query: memory.body })).json().data.items, []);
  const found = (await managementList(headers, { query: memory.memoryId })).json().data.items;
  assert.equal(found.length, 1);
  assert.equal(found[0].body, null);
  assert.equal(found[0].status, 'deleted');
  assert.equal(searches.length, 0);
});

test('公开语义搜索无需运行任务，仅返回有效且适用的已确认经验及业务正文', async () => {
  const memory = await seedMemory();
  await seedMemory({ type: 'candidate' });
  await seedMemory({ type: 'account_preference' });
  await seedMemory({ roles: ['review'] });
  await seedMemory({ identity: await seedOwner() });
  const disabled = await seedMemory();
  await changeAvailability(disabled.memoryId);
  await sql.query("UPDATE tasks SET execution_status='failed' WHERE id=$1", [execution.taskId]);
  const response = await managementSearch(await managementHeaders());
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(
    response.json().data.items.map((item) => item.memory.id),
    [memory.memoryId],
  );
  const spec = getOpenApiDocument();
  const operation = spec.paths['/api/v1/memories/search'].post;
  assert.ok(operation.responses['200']);
  assert.equal(operation.responses['202'], undefined);
  assert.ok(!operation.parameters.some((parameter) => parameter.name === 'Idempotency-Key'));
  const validate = new Ajv({ strict: false, validateFormats: false }).compile({
    ...operation.responses['200'].content['application/json'].schema,
    components: spec.components,
  });
  assert.ok(validate(response.json()), JSON.stringify(validate.errors));
  assert.equal(response.json().data.items[0].memory.body, memory.body);
  assert.equal(response.json().meta.replayed, false);
  assert.equal(searches.length, 1);
  const audit = (
    await sql.query("SELECT * FROM audit_events WHERE action='memory.semantic_search'")
  ).rows;
  assert.equal(audit.length, 1);
  assert.ok(!JSON.stringify(audit).includes(managementInput().query));
});

test('管理语义搜索强制 Session/CSRF、团队账号隔离和严格字段边界', async () => {
  const headers = await managementHeaders();
  assert.equal((await managementSearch({})).statusCode, 401);
  assert.equal((await managementSearch({ cookie: headers.cookie, origin })).statusCode, 403);
  assert.equal((await managementSearch(headers, { types: ['candidate'] })).statusCode, 400);
  assert.equal((await managementSearch(headers, { actor: owner.actor })).statusCode, 400);
  assert.equal(
    (await managementSearch(headers, { accountId: (await seedOwner()).accountId })).statusCode,
    404,
  );
  assert.equal((await managementSearch(headers, { taskId: randomUUID() })).statusCode, 404);
  assert.equal(searches.length, 0);
});

test('管理语义搜索按任务与用途限制范围，索引缺失与零结果明确区分', async () => {
  const headers = await managementHeaders();
  const scoped = await seedMemory({ taskId: execution.taskId });
  const empty = await managementSearch(headers);
  assert.equal(empty.json().data.reason, 'no_results');
  assert.equal(searches.length, 0);
  const matched = await managementSearch(headers, { taskId: execution.taskId });
  assert.deepEqual(
    matched.json().data.items.map((item) => item.memory.id),
    [scoped.memoryId],
  );
  const differentPurpose = await managementSearch(headers, {
    taskId: execution.taskId,
    purpose: 'reflection',
  });
  assert.equal(differentPurpose.json().data.reason, 'no_results');
  await seedMemory({ indexed: false });
  const missing = await managementSearch(headers);
  assert.equal(missing.json().data.reason, 'index_not_ready');
  assert.equal(missing.json().data.semanticUnavailable, false);
  assert.equal(searches.length, 1);
});

for (const code of ['MEMORY_SEARCH_TRANSIENT', 'AGENT_REQUEST_TIMEOUT'])
  test(`管理语义搜索临时失败 ${code} 重试一次，不可用不伪装成无结果`, async () => {
    await seedMemory();
    const headers = await managementHeaders();
    behavior = async () => {
      throw new MemorySearchError(code);
    };
    const failed = await managementSearch(headers);
    assert.equal(failed.statusCode, 200, failed.body);
    assert.equal(failed.json().data.reason, 'semantic_unavailable');
    assert.equal(failed.json().data.semanticUnavailable, true);
    assert.equal(searches.length, 2);
    searches = [];
    behavior = async () => {
      throw new MemorySearchError('MEMORY_SEARCH_UNAVAILABLE');
    };
    assert.equal((await managementSearch(headers)).json().data.reason, 'semantic_unavailable');
    assert.equal(searches.length, 1);
  });

test('管理搜索期间禁用的记忆不会返回，操作者身份变化后拒绝结果', async () => {
  const memory = await seedMemory();
  const headers = await managementHeaders();
  behavior = async () => {
    await changeAvailability(memory.memoryId);
  };
  const disabled = await managementSearch(headers);
  assert.deepEqual(disabled.json().data.items, []);
  await changeAvailability(memory.memoryId, 'active', 2);
  // Re-enable creates a new version without a ready index; seed a fresh indexed record.
  await seedMemory();
  behavior = async () => {
    await sql.query("UPDATE members SET status='disabled',version=version+1 WHERE id=$1", [
      owner.actor.id,
    ]);
  };
  const revoked = await managementSearch(headers);
  assert.equal(revoked.statusCode, 403, revoked.body);
});

test('实际工具结果登记轮次、模型调用与交付版本，重复查询可追溯且管理搜索不登记', async () => {
  const memory = await seedMemory();
  await query();
  await query();
  const headers = await managementHeaders();
  const response = await contextRead(headers, execution.taskId, { limit: '1' });
  assert.equal(response.statusCode, 200, response.body);
  const first = response.json().data;
  assert.equal(first.items.length, 1);
  assert.equal(first.attemptId, execution.attemptId);
  assert.equal(first.items[0].callId, execution.callId);
  assert.equal(first.items[0].stepId, execution.stepId);
  assert.equal(first.items[0].inputSnapshotId, execution.inputSnapshotId);
  assert.equal(first.items[0].memoryId, memory.memoryId);
  assert.equal(first.items[0].memoryVersion, 1);
  assert.equal(first.items[0].disposition, 'provided');
  const next = await contextRead(headers, execution.taskId, {
    limit: '1',
    cursor: first.nextCursor,
  });
  assert.equal(next.statusCode, 200, next.body);
  assert.notEqual(next.json().data.items[0].deliveryId, first.items[0].deliveryId);
  assert.equal(next.json().data.nextCursor, null);
  const spec = getOpenApiDocument();
  const schema =
    spec.paths['/api/v1/tasks/{taskId}/memory-context'].get.responses['200'].content[
      'application/json'
    ].schema;
  const validate = new Ajv({ strict: false, validateFormats: false }).compile({
    ...schema,
    components: spec.components,
  });
  assert.ok(validate(response.json()), JSON.stringify(validate.errors));
  assert.ok(!response.body.includes(memory.body));
  assert.ok(!response.body.includes(execution.claimToken));
  await managementSearch(headers);
  assert.equal(
    (await sql.query('SELECT count(*)::int AS n FROM memory_context_refs')).rows[0].n,
    2,
  );
  const [step] = await business.db
    .select()
    .from(executionSteps)
    .where(eq(executionSteps.id, execution.stepId));
  assert.deepEqual(stepModel(step).usedMemoryRefs, [{ id: memory.memoryId, version: 1 }]);
});

test('引用查询按团队和任务轮次隔离，分页不能跨轮复用', async () => {
  await seedMemory();
  await query();
  await query();
  const headers = await managementHeaders();
  const first = (await contextRead(headers, execution.taskId, { limit: '1' })).json().data;
  const other = await seedExecution(await seedOwner());
  assert.equal((await contextRead(headers, other.taskId)).statusCode, 404);
  assert.equal(
    (await contextRead(headers, execution.taskId, { attemptId: other.attemptId })).statusCode,
    404,
  );
  assert.equal(
    (await contextRead(headers, execution.taskId, { attemptId: 'bad' })).statusCode,
    400,
  );
  const sameTeam = await seedExecution(owner);
  assert.equal(
    (await contextRead(headers, sameTeam.taskId, { cursor: first.nextCursor })).statusCode,
    400,
  );
  assert.equal((await contextRead({}, execution.taskId)).statusCode, 401);
});

test('引用登记失败时不释放正文，也不留下半份引用或步骤依赖', async () => {
  const memory = await seedMemory();
  await sql.query(
    "CREATE FUNCTION reject_context_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic ledger failure'; END $$",
  );
  await sql.query(
    'CREATE TRIGGER reject_context_test BEFORE INSERT ON memory_context_refs FOR EACH ROW EXECUTE FUNCTION reject_context_test()',
  );
  try {
    await assert.rejects(query(), /MEMORY_QUERY_FAILED/);
    assert.equal(
      (await sql.query('SELECT count(*)::int AS n FROM memory_context_refs')).rows[0].n,
      0,
    );
    assert.deepEqual(
      (
        await sql.query('SELECT used_memory_refs FROM execution_steps WHERE id=$1', [
          execution.stepId,
        ])
      ).rows[0].used_memory_refs,
      [],
    );
  } finally {
    await sql.query('DROP FUNCTION reject_context_test() CASCADE');
  }
  assert.equal((await query()).items[0].body, memory.body);
});

test('撤销处理中失败时记忆、调用、旧稿及待重跑记录一起回滚，原动作键可重试', async () => {
  const memory = await seedMemory();
  await query();
  const content = await draft();
  const command = {
    operation: 'setMemoryAvailability',
    actor: owner.actor,
    memoryId: memory.memoryId,
    body: { expectedVersion: 1, status: 'disabled', reason: '验证原子撤销' },
    key: randomUUID(),
    requestId: randomUUID(),
  };
  await sql.query(
    "CREATE FUNCTION reject_reexecution_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic pending queue failure'; END $$",
  );
  await sql.query(
    'CREATE TRIGGER reject_reexecution_test BEFORE INSERT ON memory_reexecution_requests FOR EACH ROW EXECUTE FUNCTION reject_reexecution_test()',
  );
  try {
    await assert.rejects(new MemoryWriteService(business.db).write(command), /记忆写入失败/);
    assert.equal(
      (await sql.query('SELECT status FROM memory_records WHERE id=$1', [memory.memoryId])).rows[0]
        .status,
      'active',
    );
    assert.equal(
      (await sql.query('SELECT memory_invalidated_at FROM task_contents WHERE id=$1', [content.id]))
        .rows[0].memory_invalidated_at,
      null,
    );
    assert.equal(
      (await sql.query('SELECT status FROM task_execution_calls WHERE id=$1', [execution.callId]))
        .rows[0].status,
      'running',
    );
    assert.equal(
      (
        await sql.query(
          "SELECT count(*)::int AS n FROM memory_context_refs WHERE disposition='invalidated'",
        )
      ).rows[0].n,
      0,
    );
    assert.equal(
      (await sql.query('SELECT count(*)::int AS n FROM memory_reexecution_requests')).rows[0].n,
      0,
    );
  } finally {
    await sql.query('DROP FUNCTION reject_reexecution_test() CASCADE');
  }
  await new MemoryWriteService(business.db).write(command);
  assert.equal(
    (await sql.query('SELECT status FROM memory_records WHERE id=$1', [memory.memoryId])).rows[0]
      .status,
    'disabled',
  );
});

test('禁用按整轮撤销已提供引用，拦截旧调用并持久记录等待重跑，不影响无依赖任务', async () => {
  const memory = await seedMemory();
  await query();
  const oldDraft = await draft([{ id: memory.memoryId, version: 1 }]);
  const child = await draft([], execution, null, oldDraft.id);
  const secondStep = (
    await sql.query(
      "INSERT INTO execution_steps(attempt_id,ordinal,role,status) VALUES ($1,1,'review','queued') RETURNING id",
      [execution.attemptId],
    )
  ).rows[0].id;
  const unrelated = await seedExecution(owner);
  const snapshot = (
    await sql.query('SELECT frozen_input FROM execution_steps WHERE id=$1', [execution.stepId])
  ).rows[0].frozen_input;
  await changeAvailability(memory.memoryId);
  const task = (await sql.query('SELECT * FROM tasks WHERE id=$1', [execution.taskId])).rows[0];
  assert.equal(task.current_content_version_id, null);
  assert.equal(task.execution_status, 'failed');
  assert.equal(
    (await sql.query('SELECT status FROM task_execution_calls WHERE id=$1', [execution.callId]))
      .rows[0].status,
    'interrupted',
  );
  assert.equal(
    (await sql.query('SELECT status FROM execution_steps WHERE id=$1', [secondStep])).rows[0]
      .status,
    'cancelled',
  );
  assert.equal(
    (await sql.query('SELECT execution_status FROM tasks WHERE id=$1', [unrelated.taskId])).rows[0]
      .execution_status,
    'running',
  );
  assert.deepEqual(
    (await sql.query('SELECT frozen_input FROM execution_steps WHERE id=$1', [execution.stepId]))
      .rows[0].frozen_input,
    snapshot,
  );
  for (const contentId of [oldDraft.id, child.id]) {
    const [row] = await business.db
      .select()
      .from(taskContents)
      .where(eq(taskContents.id, contentId));
    assert.ok(contentModel(row).memoryInvalidatedAt);
    await assert.rejects(assertContentMemoryUsable(business.db, contentId), /记忆依据已撤销/);
  }
  await assert.rejects(query(), /MEMORY_QUERY_EXECUTION_STALE/);
  await assert.rejects(
    assertAttemptMemoryUsable(business.db, execution.attemptId),
    /记忆依据已撤销/,
  );
  const headers = await managementHeaders();
  const context = (await contextRead(headers)).json().data;
  assert.deepEqual(context.items.map((row) => row.disposition).sort(), ['invalidated', 'provided']);
  assert.equal(context.reexecutionRequests[0].status, 'pending_runtime');
  assert.equal(context.reexecutionRequests[0].restartRole, 'content');
  assert.deepEqual(context.reexecutionRequests[0].memoryRefs, [
    { id: memory.memoryId, version: 1 },
  ]);
  const detail = await taskRead(headers);
  const edited = await taskPost(headers, '/content-versions', {
    expectedRevision: detail.task.revision,
    baseContentVersionId: null,
    body: '试图清空依赖。',
  });
  assert.equal(edited.statusCode, 409, edited.body);
});

test('删除与禁用使用相同拦截，重放和再启用不会清除失效标记或重复生成待重跑记录', async () => {
  const memory = await seedMemory();
  await query();
  const oldDraft = await draft([{ id: memory.memoryId, version: 1 }]);
  await changeAvailability(memory.memoryId);
  await changeAvailability(memory.memoryId, 'active', 2);
  await assert.rejects(
    assertAttemptMemoryUsable(business.db, execution.attemptId),
    /记忆依据已撤销/,
  );
  const writer = new MemoryWriteService(business.db);
  const command = {
    operation: 'deleteMemory',
    actor: owner.actor,
    memoryId: memory.memoryId,
    body: { expectedVersion: 3, confirmed: true, reason: '删除测试' },
    key: randomUUID(),
    requestId: randomUUID(),
  };
  await writer.write(command);
  await writer.write(command);
  assert.equal(
    (await sql.query('SELECT count(*)::int AS n FROM memory_reexecution_requests')).rows[0].n,
    1,
  );
  assert.equal(
    (
      await sql.query(
        "SELECT count(*)::int AS n FROM memory_context_refs WHERE disposition='invalidated'",
      )
    ).rows[0].n,
    1,
  );
  await assert.rejects(assertContentMemoryUsable(business.db, oldDraft.id), /记忆依据已撤销/);
  const headers = await managementHeaders();
  const context = await contextRead(headers);
  assert.equal(context.statusCode, 200, context.body);
  assert.equal(context.json().data.reexecutionRequests[0].memoryRefs[0].version, 1);
  assert.ok(!context.body.includes(memory.body));
});

test('审核通过不等于人工批准，撤销后不能再批准该旧稿', async () => {
  const memory = await seedMemory();
  await query();
  const content = await draft([{ id: memory.memoryId, version: 1 }]);
  await finishRound();
  const headers = await managementHeaders();
  const review = await submitDraftReview(headers, content);
  assert.equal(review.records[0].outcome, 'pass');
  await changeAvailability(memory.memoryId);
  const approval = await approveDraft(headers, content, review);
  assert.equal(approval.statusCode, 409, approval.body);
  assert.equal(
    (await sql.query('SELECT count(*)::int AS n FROM task_version_approvals')).rows[0].n,
    0,
  );
});

test('数据库从交付记录补齐稿件依赖，撤销后迟到输出和历史篡改均被拒绝', async () => {
  const memory = await seedMemory();
  await query();
  const content = await draft(); // Executor-supplied refs intentionally omitted.
  assert.deepEqual(content.used_memory_refs, [{ id: memory.memoryId, version: 1 }]);
  await finishRound();
  await changeAvailability(memory.memoryId);
  await assert.rejects(draft(), {
    code: '23514',
    message: /revoked execution output cannot be adopted/,
  });
  await assert.rejects(
    sql.query('UPDATE task_contents SET memory_invalidated_at=NULL WHERE id=$1', [content.id]),
    { code: '23514' },
  );
  await assert.rejects(
    sql.query("UPDATE task_contents SET used_memory_refs='[]'::jsonb WHERE id=$1", [content.id]),
    { code: '23514' },
  );
  await assert.rejects(
    sql.query("UPDATE task_contents SET body='篡改',content_hash=$1 WHERE id=$2", [
      createHash('sha256').update('篡改').digest('hex'),
      content.id,
    ]),
    { code: '23514' },
  );
  await assert.rejects(
    sql.query("UPDATE execution_steps SET used_memory_refs='[]'::jsonb WHERE id=$1", [
      execution.stepId,
    ]),
    { code: '23514' },
  );
  await assert.rejects(draft([], execution, null, content.id), {
    code: '23514',
    message: /invalidated parent content cannot be reused/,
  });
});

test('禁用及删除前已人工批准的原版本保留批准和真实人工发布资格', async () => {
  const memory = await seedMemory();
  await query();
  const content = await draft([{ id: memory.memoryId, version: 1 }]);
  await finishRound();
  await sql.query(
    "UPDATE accounts SET registration_version=1,platform_account_id='synthetic',manual_publish_enabled=true,registered_by=$1,registered_at=clock_timestamp() WHERE id=$2",
    [owner.actor.id, owner.accountId],
  );
  const headers = await managementHeaders();
  const review = await submitDraftReview(headers, content);
  const approved = await approveDraft(headers, content, review);
  assert.equal(approved.statusCode, 201, approved.body);
  const approvalId = approved.json().data.approval.id;
  await changeAvailability(memory.memoryId);
  await new MemoryWriteService(business.db).write({
    operation: 'deleteMemory',
    actor: owner.actor,
    memoryId: memory.memoryId,
    body: { expectedVersion: 2, confirmed: true, reason: '删除已批准依据' },
    key: randomUUID(),
    requestId: randomUUID(),
  });
  const detail = await taskRead(headers);
  assert.equal(detail.currentApproval.status, 'approved');
  assert.equal(detail.currentApproval.id, approvalId);
  assert.equal(detail.currentContent.id, content.id);
  assert.ok(detail.currentContent.memoryInvalidatedAt);
  assert.equal((await contextRead(headers)).json().data.reexecutionRequests.length, 0);
  const published = await taskPost(headers, '/publications', {
    expectedRevision: detail.task.revision,
    contentVersionId: content.id,
    contentHash: content.content_hash,
    accountId: owner.accountId,
    approvalId,
    channel: 'manual',
  });
  assert.equal(published.statusCode, 202, published.body);
  assert.equal(published.json().data.operation.contentVersionId, content.id);
  assert.equal(published.json().data.operation.status, 'awaiting_manual');
});

test('人工编辑继承有效依赖，新一轮不能恢复旧稿及旧引用', async () => {
  const memory = await seedMemory();
  await query();
  const original = await draft([{ id: memory.memoryId, version: 1 }]);
  await finishRound();
  const headers = await managementHeaders();
  const before = await taskRead(headers);
  const edited = await taskPost(headers, '/content-versions', {
    expectedRevision: before.task.revision,
    baseContentVersionId: original.id,
    body: '人工修订的合成稿。',
  });
  assert.equal(edited.statusCode, 201, edited.body);
  assert.deepEqual(edited.json().data.content.usedMemoryRefs, [
    { id: memory.memoryId, version: 1 },
  ]);
  await changeAvailability(memory.memoryId);
  const failed = await taskRead(headers);
  const restart = await taskPost(headers, '/attempt-retries', {
    expectedRevision: failed.task.revision,
    previousAttemptId: execution.attemptId,
    restartTerminated: false,
    reason: '人工开始新一轮',
  });
  assert.equal(restart.statusCode, 202, restart.body);
  const fresh = restart.json().data;
  assert.notEqual(fresh.currentAttempt.id, execution.attemptId);
  assert.equal(fresh.currentContent, null);
  const freshContext = await contextRead(headers);
  assert.deepEqual(freshContext.json().data.items, []);
  assert.deepEqual(freshContext.json().data.reexecutionRequests, []);
  const stop = await taskPost(headers, `/attempts/${fresh.currentAttempt.id}/stop`, {
    expectedRevision: fresh.task.revision,
    reason: '验证干净人工输入',
  });
  assert.equal(stop.statusCode, 202, stop.body);
  const stopped = await taskRead(headers);
  const clean = await taskPost(headers, '/content-versions', {
    expectedRevision: stopped.task.revision,
    baseContentVersionId: null,
    body: '不复用旧稿的新输入。',
  });
  assert.equal(clean.statusCode, 201, clean.body);
  assert.equal(clean.json().data.content.parentVersionId, null);
  assert.deepEqual(clean.json().data.content.usedMemoryRefs, []);
  const history = await contextRead(headers, execution.taskId, { attemptId: execution.attemptId });
  assert.equal(history.json().data.reexecutionRequests[0].status, 'pending_runtime');
});

test(
  '浏览器文字查找与语义搜索使用独立范围，并展示索引及依赖状态',
  { skip: !process.env.MEMORY_QUERY_BROWSER_URL },
  async () => {
    const { chromium, expect } = await import('@playwright/test');
    const candidate = await seedMemory({ type: 'candidate', indexed: false, body: '独特候选文字' });
    const confirmed = await seedMemory({ body: '说明项目解决的问题，避免只罗列技术栈。' });
    const headers = await managementHeaders();
    const browser = await chromium.launch({ headless: true });
    try {
      const base = process.env.MEMORY_QUERY_BROWSER_URL;
      const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
      const [cookieName, cookieValue] = headers.cookie.split('=');
      await context.addCookies([{ name: cookieName, value: cookieValue, url: base }]);
      const requests = [];
      await context.route('**/api/**', async (route) => {
        const req = route.request(),
          url = new URL(req.url());
        requests.push({ path: url.pathname, method: req.method() });
        const response = await app.inject({
          method: req.method(),
          url: url.pathname + url.search,
          headers: { ...req.headers(), origin },
          ...(req.postData() ? { payload: req.postData() } : {}),
        });
        await route.fulfill({
          status: response.statusCode,
          contentType: 'application/json',
          body: response.body,
        });
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(`${base}/memories`);
      await expect(
        page
          .getByRole('navigation', { name: '记忆视图' })
          .getByRole('button', { name: '已确认经验', exact: true }),
      ).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('.memory-row')).toContainText(confirmed.body);
      await page
        .getByRole('navigation', { name: '记忆视图' })
        .getByRole('button', { name: '候选经验', exact: true })
        .click();
      await page.getByLabel('查找记忆', { exact: true }).fill(candidate.body);
      await page.getByRole('button', { name: '搜索', exact: true }).click();
      await expect(page.locator('.memory-row')).toHaveCount(1);
      await expect(page.locator('.memory-row')).toContainText(candidate.body);
      assert.equal(searches.length, 0);
      await page.getByRole('button', { name: '语义搜索', exact: true }).click();
      await page.getByLabel('查找记忆', { exact: true }).fill('如何让项目介绍更有价值');
      assert.equal(searches.length, 0);
      await page.getByText('更多条件', { exact: true }).click();
      await page.getByLabel('适用任务', { exact: true }).selectOption(execution.taskId);
      await page.getByRole('button', { name: '搜索', exact: true }).click();
      await expect(page.getByRole('heading', { name: '语义搜索结果' })).toBeVisible();
      await expect(
        page.locator('.panel').filter({ has: page.getByRole('heading', { name: '语义搜索结果' }) }),
      ).toContainText(confirmed.body);
      await expect(
        page.locator('.panel').filter({ has: page.getByRole('heading', { name: '语义搜索结果' }) }),
      ).not.toContainText(candidate.body);
      assert.equal(searches.length, 1);
      await expect(page.getByRole('region', { name: '正文与不确定性', exact: true })).toContainText(
        confirmed.body,
      );
      await page.screenshot({
        path: 'artifacts/memory/management-search-desktop.png',
        fullPage: true,
      });
      behavior = async () => {
        throw new MemorySearchError('MEMORY_SEARCH_UNAVAILABLE');
      };
      await page.getByRole('button', { name: '搜索', exact: true }).click();
      await expect(page.getByText('语义服务暂不可用，请稍后重试。', { exact: true })).toBeVisible();
      assert.equal(requests.filter((req) => req.path.endsWith('/memories/search')).length, 2);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole('button', { name: '文字查找', exact: true }).click();
      await page.getByRole('button', { name: '清除', exact: true }).click();
      await page.locator('.memory-row').filter({ hasText: confirmed.body }).click();
      await expect(page.getByRole('button', { name: '返回记忆列表', exact: false })).toBeVisible();
      await expect(page.getByRole('region', { name: '记忆列表', exact: true })).not.toBeVisible();
      await expect(page.getByRole('region', { name: '正文与不确定性', exact: true })).toContainText(
        confirmed.body,
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        true,
      );
      await page.screenshot({
        path: 'artifacts/memory/management-search-mobile.png',
        fullPage: true,
      });
      await page.getByRole('button', { name: '返回记忆列表', exact: false }).click();
      await expect(page.getByRole('region', { name: '记忆列表', exact: true })).toBeVisible();
      await page.screenshot({
        path: 'artifacts/memory/management-list-mobile.png',
        fullPage: true,
      });
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  },
);
