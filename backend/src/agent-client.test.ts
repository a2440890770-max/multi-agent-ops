import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type RequestListener } from 'node:http';
import test, { type TestContext } from 'node:test';
import { Agent } from 'undici';
import { AgentClient, AgentServiceError } from './agent-client.js';
import { readAgentConfiguration, readAgentExecutionLimits } from './agent-execution-config.js';
import {
  AgentRunRequestSchema,
  SupervisorDecisionError,
  type AgentRunResponse,
  type MemorySyncRequest,
  type MemorySyncResult,
} from '@multi-agent-ops/shared';

async function localAgent(t: TestContext, handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

test('Supervisor 语义校验保留真实原因，只有实际归属错误才返回 Scope 错误', async () => {
  const request = AgentRunRequestSchema.parse({
    protocolVersion: 1,
    runId: randomUUID(),
    lease: { executorId: randomUUID(), claimToken: randomUUID(), generation: 1 },
    context: {
      schemaVersion: '2.0',
      execution: {
        taskId: randomUUID(),
        attemptId: randomUUID(),
        stepId: randomUUID(),
        inputSnapshotId: randomUUID(),
      },
      trigger: 'task_started',
      hotList: null,
      selectedProject: null,
      task: { title: '研究', originalRequest: '分析项目。', referenceInputs: [] },
      clarifications: [],
      accountContext: {
        accountId: null,
        description: null,
        defaultAudience: null,
        defaultTone: null,
        prohibitions: [],
      },
      memoryContext: [],
      researchContext: {
        authorizationId: null,
        authorizationUsed: false,
        acceptedResultIds: [],
        inputs: null,
      },
      runtimePolicy: {
        stage: 'D9',
        allowedSubagents: [],
        configVersion: 1,
        promptVersion: 'test',
        toolPolicyVersion: 'test',
      },
      contextSelection: { includedRefs: [], omitted: [] },
    },
    limits: {
      timeoutMs: 1000,
      maxTurns: 1,
      maxOutputTokens: 128,
      maxOutputAttempts: 1,
    },
    acceptedResearchResults: [],
  });
  const response: AgentRunResponse = {
    protocolVersion: 1,
    runId: request.runId,
    events: [],
    result: {
      output: {
        decision: 'needs_clarification',
        summary: '范围需要澄清。',
        basisRefs: ['sensitive unregistered reference'],
        defaultsUsed: [],
        warnings: [],
        questions: [{ kind: 'missing_requirement', question: '分析什么？', reason: '范围未知' }],
      },
      researchResults: [],
      metadata: {
        model: 'fixture',
        sessionId: null,
        promptVersion: 'test',
        toolPolicyVersion: 'test',
        researchVersion: null,
        configVersion: 1,
        inputSnapshotId: request.context.execution.inputSnapshotId,
        durationMs: 0,
        outputAttempts: 1,
        researchDispatched: false,
        observationErrors: 0,
        turns: null,
        sdkEstimatedCostUsd: null,
        modelUsage: [],
      },
    },
  };
  const client = new AgentClient({
    baseUrl: 'http://127.0.0.1:3002',
    serviceToken: 'a'.repeat(64),
    fetch: async () => Response.json(response),
  });
  const signal = new AbortController().signal;
  await assert.rejects(client.runSupervisor(request, signal), (error: unknown) => {
    assert.ok(error instanceof AgentServiceError);
    assert.equal(error.code, 'SUPERVISOR_REFERENCE_INVALID');
    assert.deepEqual(error.failure, {
      stage: 'decision_validation',
      originalCode: 'SUPERVISOR_REFERENCE_INVALID',
    });
    assert.ok(error.cause instanceof SupervisorDecisionError);
    assert.doesNotMatch(JSON.stringify(error), /sensitive/);
    return true;
  });
  response.runId = randomUUID();
  await assert.rejects(client.runSupervisor(request, signal), {
    code: 'AGENT_RESULT_SCOPE_INVALID',
    failure: { stage: 'scope', originalCode: 'RUN_SCOPE_MISMATCH' },
  });
});

for (const phase of ['headers', 'body'])
  test(`Agent 慢${phase}响应服从调用截止时间，不受独立 HTTP 等待超时提前中断`, async (t) => {
    let requests = 0;
    const token = 'a'.repeat(64);
    const baseUrl = await localAgent(t, (req, res) => {
      requests++;
      assert.equal(req.headers.authorization, `Bearer ${token}`);
      req.resume();
      if (phase === 'body') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write('{"ready":');
      }
      const timer = setTimeout(() => res.end(phase === 'body' ? 'true}' : '{"ready":true}'), 1400);
      res.once('close', () => clearTimeout(timer));
    });
    // Scale the otherwise five-minute HTTP default down; the real caller deadline
    // must allow this delayed response without changing any global dispatcher.
    const shortDefaults = new Agent({ headersTimeout: 50, bodyTimeout: 50 });
    t.after(() => shortDefaults.destroy());
    const client = new AgentClient({
      baseUrl,
      serviceToken: token,
      fetch: (url, init) => fetch(url, { dispatcher: shortDefaults, ...init } as RequestInit),
    });
    assert.equal(await client.memorySyncReady(AbortSignal.timeout(5000)), true);
    assert.equal(requests, 1);
  });

for (const timedOut of [true, false])
  for (const phase of ['headers', 'body'])
    test(`Agent ${phase} 请求${timedOut ? '截止超时' : '人工取消'}会断开在途 HTTP，不重试且不误报网络故障`, async (t) => {
      let requests = 0;
      let started = () => {};
      let disconnected = () => {};
      const began = new Promise<void>((resolve) => {
        started = resolve;
      });
      const closed = new Promise<void>((resolve) => {
        disconnected = resolve;
      });
      const baseUrl = await localAgent(t, (req, res) => {
        requests++;
        req.resume();
        res.once('close', disconnected);
        if (phase === 'body') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.write('{"ready":');
        }
        started();
      });
      const controller = new AbortController();
      const signal = timedOut
        ? AbortSignal.any([controller.signal, AbortSignal.timeout(500)])
        : controller.signal;
      const client = new AgentClient({ baseUrl, serviceToken: 'b'.repeat(64) });
      const rejected = assert.rejects(client.memorySyncReady(signal), (error: unknown) => {
        assert.ok(error instanceof AgentServiceError);
        assert.equal(error.code, timedOut ? 'AGENT_REQUEST_TIMEOUT' : 'AGENT_REQUEST_CANCELLED');
        return true;
      });
      await began;
      if (!timedOut) controller.abort();
      await rejected;
      await closed;
      assert.equal(requests, 1);
    });

test('底层连接、响应头和响应体超时均有明确原因码，普通连接故障仍报网络错误', async () => {
  for (const [code, expected] of [
    ['UND_ERR_CONNECT_TIMEOUT', 'AGENT_REQUEST_TIMEOUT'],
    ['UND_ERR_HEADERS_TIMEOUT', 'AGENT_REQUEST_TIMEOUT'],
    ['UND_ERR_BODY_TIMEOUT', 'AGENT_REQUEST_TIMEOUT'],
    ['ECONNREFUSED', 'AGENT_NETWORK_ERROR'],
    ['ECONNRESET', 'AGENT_NETWORK_ERROR'],
  ]) {
    let calls = 0;
    const client = new AgentClient({
      baseUrl: 'http://127.0.0.1:3002',
      serviceToken: 'a'.repeat(64),
      fetch: async () => {
        calls++;
        throw new TypeError('private upstream details', {
          cause: Object.assign(new Error('private cause'), { code }),
        });
      },
    });
    await assert.rejects(client.memorySyncReady(new AbortController().signal), (error: unknown) => {
      assert.ok(error instanceof AgentServiceError);
      assert.equal(error.code, expected);
      assert.equal(error.failure?.stage, 'transport');
      assert.ok(error.cause instanceof TypeError);
      assert.ok(!error.message.includes('private'));
      return true;
    });
    assert.equal(calls, 1);
  }
});

test('记忆同步回执必须匹配动作、版本和目标 ID，重复或伪造回执不能更新业务映射', async () => {
  const request: MemorySyncRequest = {
    jobId: randomUUID(),
    leaseToken: randomUUID(),
    leaseOwner: 'test',
    action: 'delete',
    memoryId: randomUUID(),
    targetVersion: 2,
    userId: 'team:t:account:a',
    providerIds: [
      { providerId: 'one', contentHash: 'a'.repeat(64) },
      { providerId: 'two', contentHash: 'b'.repeat(64) },
    ],
  };
  const receipt: MemorySyncResult = {
    jobId: request.jobId,
    action: 'delete',
    targetVersion: 2,
    sqliteHistoryRetained: true,
    entries: request.providerIds.map((entry) => ({ ...entry, collection: 'mem0_test' })),
  };
  for (const invalid of [
    { ...receipt, action: 'disable' },
    { ...receipt, targetVersion: 1 },
    { ...receipt, entries: [receipt.entries[0], receipt.entries[0]] },
    { ...receipt, entries: [{ ...receipt.entries[0], providerId: 'foreign' }, receipt.entries[1]] },
  ]) {
    const client = new AgentClient({
      baseUrl: 'http://127.0.0.1:3002',
      serviceToken: 'a'.repeat(64),
      fetch: async () => Response.json(invalid),
    });
    await assert.rejects(
      client.runMemorySync(request, new AbortController().signal),
      (error: unknown) =>
        error instanceof AgentServiceError && error.code === 'MEMORY_SYNC_RESPONSE_INVALID',
    );
  }
});

test('私有失败诊断通过严格契约传递，未知原始模型字段不接受', async () => {
  const diagnostic = {
    hasStructuredOutput: false,
    outputType: 'undefined',
    errorType: 'missing_structured_output',
    issues: [],
  };
  const client = new AgentClient({
    baseUrl: 'http://127.0.0.1:3002',
    serviceToken: 'b'.repeat(64),
    fetch: async () =>
      Response.json({ error: { code: 'SUPERVISOR_OUTPUT_INVALID', diagnostic } }, { status: 502 }),
  });
  await assert.rejects(
    client.acquireHotList(
      {
        runId: randomUUID(),
        lease: { executorId: randomUUID(), claimToken: randomUUID(), generation: 1 },
        execution: {
          taskId: randomUUID(),
          attemptId: randomUUID(),
          stepId: randomUUID(),
          inputSnapshotId: randomUUID(),
        },
      },
      new AbortController().signal,
    ),
    (error: unknown) => {
      assert.ok(error instanceof AgentServiceError);
      assert.deepEqual(error.diagnostic, diagnostic);
      return true;
    },
  );
});

test('Agent 客户端禁止跳转和自动重试，安全错误不泄露服务凭据', async () => {
  let calls = 0;
  const token = 'b'.repeat(64);
  const client = new AgentClient({
    baseUrl: 'http://127.0.0.1:3002',
    serviceToken: token,
    fetch: async (_url, options) => {
      calls++;
      assert.equal(options?.redirect, 'error');
      assert.equal(new Headers(options?.headers).get('Authorization'), `Bearer ${token}`);
      throw new Error(`private ${token}`);
    },
  });
  await assert.rejects(
    client.acquireHotList(
      {
        runId: randomUUID(),
        lease: { executorId: randomUUID(), claimToken: randomUUID(), generation: 1 },
        execution: {
          taskId: randomUUID(),
          attemptId: randomUUID(),
          stepId: randomUUID(),
          inputSnapshotId: randomUUID(),
        },
      },
      new AbortController().signal,
    ),
    (error: unknown) =>
      error instanceof AgentServiceError &&
      error.code === 'AGENT_NETWORK_ERROR' &&
      !error.message.includes(token),
  );
  assert.equal(calls, 1);
  assert.throws(() => new AgentClient({ baseUrl: 'http://remote.test', serviceToken: token }));
});

test('真实执行保留时限和计价记录，无须配置 Token 或美元预算', () => {
  const limits = readAgentExecutionLimits({
    TASK_CALL_TIMEOUT_MS: '120000',
    TASK_TECHNICAL_MAX_RETRIES: '2',
  });
  assert.equal(limits.callTimeoutMs, 900000);
  assert.equal(limits.stepTimeoutMs, 900000);
  assert.equal(limits.attemptTimeoutMs, 1200000);
  assert.equal(limits.maxRetries, 0);
  assert.throws(() => readAgentConfiguration({}));
  const configuration = readAgentConfiguration({
    TASK_MODEL_PRICING_VERSION: 'offline-v1',
    TASK_MODEL_INPUT_MICROS_CNY_PER_MILLION: '1000000',
    TASK_MODEL_OUTPUT_MICROS_CNY_PER_MILLION: '2000000',
  });
  assert.equal(configuration.supervisor.maxOutputAttempts, 3); // initial + two corrections
});

test('Research 需要网页计价，不设 SDK 花费上限，默认保持关闭', () => {
  const env = {
    TASK_MODEL_PRICING_VERSION: 'peak-v1',
    TASK_MODEL_INPUT_MICROS_CNY_PER_MILLION: '2000000',
    TASK_MODEL_OUTPUT_MICROS_CNY_PER_MILLION: '8000000',
    AGENT_SESSION_MAX_BUDGET_USD: '0.10',
  };
  assert.equal(readAgentConfiguration(env).research, undefined);
  assert.throws(() => readAgentConfiguration({ ...env, TASK_RESEARCH_ENABLED: 'true' }));
  const unlimited = readAgentConfiguration({
    ...env,
    TASK_RESEARCH_ENABLED: 'true',
    TASK_WEB_REQUEST_MICROS_CNY: '5000',
    AGENT_SESSION_MAX_BUDGET_USD: '0.11',
    AGENT_SESSION_MAX_TOKENS: '1',
  });
  assert.equal(unlimited.supervisor.maxBudgetUsd, null);
  assert.equal(unlimited.maxSessionTokens, null);
  assert.equal(unlimited.research?.policy.limits.maxBudgetUsd, null);
  const config = readAgentConfiguration({
    ...env,
    TASK_RESEARCH_ENABLED: 'true',
    TASK_WEB_REQUEST_MICROS_CNY: '5000',
  });
  assert.equal(config.research?.webRequestMicrosCny, 5000);
  assert.equal(config.research?.policy.skills[0]?.requiredSections.length, 0);
  assert.equal(config.research?.policy.skills[0]?.version, '1.0.0');
  assert.equal(config.research?.policy.repositoryExecutor, 'dsh');
  assert.equal(config.research?.policy.limits.maxVideoCalls, 10);
  assert.deepEqual(
    config.research?.policy.skills.map((s) => s.name),
    ['video-content-extraction'],
  );
});
