import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { SUPERVISOR_PROMPT_VERSION, type SupervisorContext } from '@multi-agent-ops/shared';
import { runSupervisor } from './runtime.js';
import type { ObservabilityConfig } from '../../observability/config.js';
import { createObservability } from '../../observability/provider.js';

// 离线验证：假 SDK 消息流 + 假 OTLP 接收器，不连接真实模型和 Langfuse Cloud。
const context: SupervisorContext = {
  schemaVersion: '2.0',
  acceptedGapIds: [],
  execution: {
    taskId: 'task-observability',
    attemptId: 'attempt-observability',
    stepId: 'step-observability',
    inputSnapshotId: 'snapshot-observability',
  },
  trigger: 'task_started',
  hotList: null,
  selectedProject: null,
  task: {
    title: '观测验收',
    originalRequest: '这段任务正文不应该出现在 Trace 里',
    referenceInputs: [],
  },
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
    promptVersion: SUPERVISOR_PROMPT_VERSION,
    toolPolicyVersion: 'supervisor-d9-tools-v3',
  },
  contextSelection: { includedRefs: [], omitted: [] },
};

const output = {
  decision: 'needs_clarification',
  summary: '离线观测结果',
  basisRefs: ['task.originalRequest'],
  defaultsUsed: [],
  warnings: [],
  questions: [{ kind: 'missing_requirement', question: '问题', reason: '原因' }],
};

const assistant = {
  type: 'assistant',
  message: {
    id: 'msg-1',
    type: 'message',
    role: 'assistant',
    model: 'deepseek-v4.1-flash',
    content: [
      { type: 'text', text: '模型正文不应该出现在 Trace 里' },
      { type: 'tool_use', id: 'tool-1', name: 'StructuredOutput', input: { body: '工具入参' } },
      {
        type: 'tool_use',
        id: 'tool-agent',
        name: 'Agent',
        input: { description: '抓榜', subagent_type: 'research' },
      },
    ],
    stop_reason: 'tool_use',
    usage: {
      input_tokens: 120,
      output_tokens: 30,
      cache_read_input_tokens: 10,
      cache_creation_input_tokens: 0,
    },
  },
  parent_tool_use_id: null,
  session_id: 'sdk-session-observability',
  uuid: 'uuid-assistant',
};

const subagentToolTurn = {
  type: 'assistant',
  message: {
    id: 'msg-sub-1',
    type: 'message',
    role: 'assistant',
    model: 'deepseek-v4.1-flash',
    content: [
      { type: 'tool_use', id: 'tool-search', name: 'WebSearch', input: { query: '子 agent 入参' } },
    ],
    usage: {
      input_tokens: 200,
      output_tokens: 20,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
  },
  parent_tool_use_id: 'tool-agent',
  session_id: 'sdk-session-observability',
  uuid: 'uuid-sub-tool',
};

const subagentTextTurn = {
  type: 'assistant',
  message: {
    id: 'msg-sub-2',
    type: 'message',
    role: 'assistant',
    model: 'deepseek-v4.1-flash',
    content: [{ type: 'text', text: '子 agent 正文不应上送' }],
    usage: {
      input_tokens: 260,
      output_tokens: 40,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
  },
  parent_tool_use_id: 'tool-agent',
  session_id: 'sdk-session-observability',
  uuid: 'uuid-sub-text',
};

const messages = [
  {
    type: 'system',
    subtype: 'init',
    session_id: 'sdk-session-observability',
    tools: ['StructuredOutput'],
  },
  assistant,
  {
    type: 'system',
    subtype: 'task_started',
    task_id: 'task-sub',
    tool_use_id: 'tool-agent',
    subagent_type: 'research',
    description: '抓榜',
    session_id: 'sdk-session-observability',
    uuid: 'uuid-task',
  },
  subagentToolTurn,
  {
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'tool-search', content: '子 agent 工具结果' }],
    },
    parent_tool_use_id: 'tool-agent',
    session_id: 'sdk-session-observability',
    uuid: 'uuid-sub-result',
  },
  subagentTextTurn,
  {
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: '工具结果正文' }],
    },
    parent_tool_use_id: null,
    session_id: 'sdk-session-observability',
    uuid: 'uuid-user',
  },
  {
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'tool-agent', content: '研究结果正文' }],
    },
    parent_tool_use_id: null,
    session_id: 'sdk-session-observability',
    uuid: 'uuid-agent-result',
  },
  {
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 12,
    duration_api_ms: 10,
    num_turns: 2,
    result: '',
    session_id: 'sdk-session-observability',
    total_cost_usd: 0.001,
    usage: { input_tokens: 120, output_tokens: 30 },
    modelUsage: {
      'deepseek-v4.1-flash': {
        inputTokens: 120,
        outputTokens: 30,
        cacheReadInputTokens: 10,
        cacheCreationInputTokens: 0,
        webSearchRequests: 0,
        costUSD: 0.001,
      },
    },
    permission_denials: [],
    uuid: 'uuid-result',
    structured_output: output,
  },
] as unknown as SDKMessage[];

type OtlpAttribute = { key: string; value: { stringValue?: string; intValue?: number } };
type OtlpSpan = {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  attributes?: OtlpAttribute[];
};
type OtlpBody = {
  resourceSpans?: { scopeSpans?: { spans?: OtlpSpan[] }[] }[];
};

function attribute(span: OtlpSpan, key: string): string | undefined {
  const found = span.attributes?.find((item) => item.key === key);
  return found?.value.stringValue ?? found?.value.intValue?.toString();
}

function collect(body: OtlpBody): OtlpSpan[] {
  return (body.resourceSpans ?? []).flatMap((resource) =>
    (resource.scopeSpans ?? []).flatMap((scope) => scope.spans ?? []),
  );
}

test('Supervisor 运行生成一条 Langfuse Trace，只上送标识与计数', { timeout: 20_000 }, async () => {
  const bodies: string[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks);
    const text =
      request.headers['content-encoding'] === 'gzip'
        ? gunzipSync(raw).toString('utf8')
        : raw.toString('utf8');
    bodies.push(text);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address() as AddressInfo;
  const config: ObservabilityConfig = {
    enabled: true,
    publicKey: 'pk-lf-observability-test',
    secretKey: 'sk-lf-observability-test',
    baseUrl: `http://127.0.0.1:${address.port}`,
    projectId: 'project-observability',
    environment: 'test',
    release: 'test',
    captureLevels: [],
    captureApprovedBy: '',
    captureApprovedAt: '',
    exportWaitMs: 5_000,
    flushAt: 1,
    flushIntervalSeconds: 1,
    spoolDir: 'artifacts/observability/spool',
    spoolMaxMb: 10,
    samplingRate: 1,
    httpsProxy: '',
    strictStartup: false,
    retentionDays: 1,
  };
  const observability = createObservability(config);
  assert.ok(observability);
  try {
    const result = await runSupervisor(context, {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, OPENCODE_API_KEY: 'offline-dummy' },
      limits: {
        timeoutMs: 10_000,
        maxTurns: 4,
        maxOutputAttempts: 3,
        maxOutputTokens: 4096,
        maxBudgetUsd: 0,
      },
      observability,
      query: () => {
        let delivered = false;
        return {
          close() {},
          async *[Symbol.asyncIterator]() {
            if (delivered) return;
            delivered = true;
            for (const message of messages) yield message;
          },
        };
      },
    });
    await observability.forceFlush();
    const spans = bodies.flatMap((body) => collect(JSON.parse(body) as OtlpBody));
    const root = spans.find((span) => span.name === 'agent.run');
    assert.ok(root, '缺少 agent.run 根 span');
    assert.match(root.traceId, /^[0-9a-f]{32}$/);
    for (const span of spans)
      assert.equal(span.traceId, root.traceId, `${span.name} 不属于同一 Trace`);

    const byName = new Map(spans.map((span) => [span.name, span]));
    assert.equal(byName.get('sdk.session')?.parentSpanId, root.spanId);
    const turns = spans.filter((span) => span.name === 'llm.turn');
    const mainTurn = turns.find((span) => span.parentSpanId === root.spanId);
    assert.ok(mainTurn, '缺少 Supervisor 主轮次');
    assert.equal(attribute(mainTurn, 'langfuse.observation.model.name'), 'deepseek-v4.1-flash');
    assert.equal(byName.get('tool.StructuredOutput')?.parentSpanId, root.spanId);
    assert.equal(byName.get('output.validate')?.parentSpanId, root.spanId);

    // 子 agent 的轮次与工具调用挂在 Agent span 下，而不是平铺到根。
    const agentSpan = byName.get('tool.Agent');
    assert.ok(agentSpan, '缺少 tool.Agent span');
    assert.equal(agentSpan.parentSpanId, root.spanId);
    assert.equal(attribute(agentSpan, 'langfuse.observation.type'), 'agent');
    assert.equal(turns.length, 3, 'Supervisor 一轮 + 子 agent 两轮');
    const subagentTurn = turns.find((span) => span.parentSpanId === agentSpan.spanId);
    assert.ok(subagentTurn, '子 agent 的轮次没有挂在 Agent span 下');
    assert.equal(attribute(subagentTurn, 'langfuse.observation.metadata.agent'), '"research"');
    assert.equal(byName.get('tool.WebSearch')?.parentSpanId, agentSpan.spanId);
    // 传播的 metadata 按 JSON 编码写入，数字与字符串可区分。
    assert.equal(
      JSON.parse(attribute(root, 'langfuse.trace.metadata.taskId') ?? 'null'),
      'task-observability',
    );

    const payload = bodies.join('');
    for (const forbidden of [
      '这段任务正文不应该出现在 Trace 里',
      '模型正文不应该出现在 Trace 里',
      '工具入参',
      '工具结果正文',
      '子 agent 入参',
      '子 agent 正文不应上送',
      '子 agent 工具结果',
      '研究结果正文',
      'sk-lf-observability-test',
    ])
      assert.ok(!payload.includes(forbidden), `Trace 里出现了不应上送的内容：${forbidden}`);

    assert.equal(result.metadata.trace?.id, root.traceId);
    assert.equal(
      result.metadata.trace?.url,
      `${config.baseUrl}/project/project-observability/traces/${root.traceId}`,
    );
  } finally {
    await observability.shutdown();
    server.close();
  }
});
