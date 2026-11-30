import assert from 'node:assert/strict';
import test from 'node:test';
import { ContentContractError } from '@multi-agent-ops/shared';
import {
  CONTENT_LOAD_SKILL_TOOL,
  CONTENT_READ_SKILL_RESOURCE_TOOL,
  CONTENT_PROMPT_VERSION,
  ContentConfigurationError,
  ContentToolError,
  createContentAgentDefinition,
  createContentIntegration,
  createContentWritingSkillLibrary,
  loadContentWritingSkill,
  type ContentIntegrationOptions,
} from './agents/content/index.js';
import { MEMORY_QUERY_TOOL_NAME } from './memory/query-tool.js';
import { loadContentAgentFixture } from './test-fixtures/content.js';

const signal = () => new AbortController().signal;
function options(overrides: Partial<ContentIntegrationOptions> = {}): ContentIntegrationOptions {
  return {
    context: loadContentAgentFixture().context,
    maxTurns: 8,
    authorizeTool: async () => true,
    assembleResult: async ({ context, result, metadata }) => ({
      id: 'content-result-1',
      execution: context.execution,
      selectedProject: context.selectedProject,
      researchResultId: context.contentHandoff.researchResultId,
      parentContentId: context.revision?.reviewContext.content.id ?? null,
      revisionRound: context.revision
        ? context.revision.reviewContext.content.revisionRound + 1
        : 0,
      result,
      metadata,
    }),
    commitResult: async () => {},
    ...overrides,
  };
}
async function load(integration: ReturnType<typeof createContentIntegration>) {
  await integration.tools.invoke(
    CONTENT_LOAD_SKILL_TOOL,
    { name: 'github-project-writer' },
    signal(),
  );
  await integration.tools.invoke(
    CONTENT_READ_SKILL_RESOURCE_TOOL,
    { name: 'github-project-writer', path: 'references/writing-examples.md' },
    signal(),
  );
}
const code = (expected: string) => (error: unknown) =>
  (error instanceof ContentConfigurationError || error instanceof ContentToolError) &&
  error.code === expected;

test('Content 定义只预置目录和输出 Schema，不预加载写作正文或通用工具', () => {
  const def = createContentAgentDefinition({ maxTurns: 8 });
  assert.deepEqual(def.tools, [CONTENT_LOAD_SKILL_TOOL, CONTENT_READ_SKILL_RESOURCE_TOOL]);
  assert.equal(def.model, 'inherit');
  assert.deepEqual(def.skills, []);
  assert.equal(def.background, false);
  assert.equal(def.omitClaudeMd, true);
  assert.equal('outputFormat' in def, false);
  assert.equal(def.prompt.includes('skill-carousel-planner'), false);
  for (const item of createContentWritingSkillLibrary().getCatalog()) {
    assert.ok(def.prompt.includes(JSON.stringify(item)));
    assert.equal(def.prompt.includes(loadContentWritingSkill(item.name).instructions), false);
  }
  for (const invalid of [
    { maxTurns: 0 },
    { maxTurns: 8, tools: ['Read'] },
    { maxTurns: 8, prompt: 'override' },
    { maxTurns: 8, memoryEnabled: true },
  ])
    assert.throws(() => createContentAgentDefinition(invalid), code('CONTENT_DEFINITION_INVALID'));
});

test('按需调用记录实际已读 Skill 与参考文件，重复读取不伪造多份记录', async () => {
  const integration = createContentIntegration(options());
  assert.deepEqual(integration.tools.getLoadedSkills(), []);
  await integration.tools.invoke(CONTENT_LOAD_SKILL_TOOL, { name: 'text-polisher' }, signal());
  const resource = { name: 'text-polisher', path: 'references/checklist.md' };
  await integration.tools.invoke(CONTENT_READ_SKILL_RESOURCE_TOOL, resource, signal());
  await integration.tools.invoke(CONTENT_READ_SKILL_RESOURCE_TOOL, resource, signal());
  const records = integration.tools.getLoadedSkills();
  assert.equal(records.length, 1);
  assert.equal(records[0]!.resources.length, 1);
  records.length = 0;
  assert.equal(integration.tools.getLoadedSkills().length, 1);
});

test('GitHub 项目初稿可实际加载专用 Skill 并读取完整成功案例', async () => {
  const integration = createContentIntegration(options());
  const loaded = await integration.tools.invoke(
    CONTENT_LOAD_SKILL_TOOL,
    { name: 'github-project-writer' },
    signal(),
  );
  assert.ok(JSON.stringify(loaded).includes('github-project-writer'));
  await integration.tools.invoke(
    CONTENT_READ_SKILL_RESOURCE_TOOL,
    { name: 'github-project-writer', path: 'references/writing-examples.md' },
    signal(),
  );
  const record = integration.tools
    .getLoadedSkills()
    .find((skill) => skill.name === 'github-project-writer');
  assert.ok(record);
  assert.deepEqual(
    record.resources.map((resource) => resource.path),
    ['references/writing-examples.md'],
  );
});

test('未加载 Skill、取消及执行权失效均不交付参考正文', async () => {
  const integration = createContentIntegration(options());
  await assert.rejects(
    integration.tools.invoke(
      CONTENT_READ_SKILL_RESOURCE_TOOL,
      { name: 'text-polisher', path: 'references/checklist.md' },
      signal(),
    ),
    code('CONTENT_SKILL_NOT_LOADED'),
  );
  let count = 0;
  const revoked = createContentIntegration(options({ authorizeTool: async () => ++count === 1 }));
  await assert.rejects(
    revoked.tools.invoke(CONTENT_LOAD_SKILL_TOOL, { name: 'humanizer' }, signal()),
    code('CONTENT_EXECUTION_INVALID'),
  );
  assert.deepEqual(revoked.tools.getLoadedSkills(), []);
  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(
    integration.tools.invoke(CONTENT_LOAD_SKILL_TOOL, { name: 'humanizer' }, cancelled.signal),
  );
});

test('完整 JSON 装配并校验后提交，记录真实加载版本和共享平台规范', async () => {
  let committed = 0;
  const integration = createContentIntegration(
    options({
      commitResult: async () => {
        committed++;
      },
    }),
  );
  await load(integration);
  const { result, review } = loadContentAgentFixture();
  await assert.rejects(
    integration.acceptResult({
      rawResult: { ...result, plan: { ...review.context.content.plan, pages: [] } },
      signal: signal(),
    }),
    (error: unknown) => error instanceof ContentContractError && error.code === 'RESULT_INVALID',
  );
  const accepted = await integration.acceptResult({
    rawResult: JSON.stringify(result),
    signal: signal(),
  });
  assert.equal(committed, 1);
  assert.ok(accepted.result.outcome === 'generated');
  assert.equal('pages' in accepted.result.plan, false);
  assert.equal(accepted.metadata.promptVersion, CONTENT_PROMPT_VERSION);
  assert.equal(accepted.metadata.skills[0]!.name, 'github-project-writer');
  assert.deepEqual(
    accepted.metadata.skills[0]!.resources.map((resource) => resource.path),
    ['references/writing-examples.md'],
  );
  assert.equal(accepted.metadata.standardsStatus, 'provided');
  assert.equal(accepted.metadata.sharedStandard?.name, 'douyin-policy');
  await assert.rejects(
    integration.acceptResult({ rawResult: loadContentAgentFixture().result, signal: signal() }),
    code('CONTENT_RESULT_ALREADY_SUBMITTED'),
  );
  await assert.rejects(
    integration.tools.invoke(CONTENT_LOAD_SKILL_TOOL, { name: 'humanizer' }, signal()),
    code('CONTENT_TOOL_DENIED'),
  );
});

test('生成初稿未加载专用 Skill 或未读取案例时不调用装配与提交', async () => {
  let assembled = 0;
  let committed = 0;
  const opts = options({
    assembleResult: async (request) => {
      assembled++;
      return options().assembleResult(request);
    },
    commitResult: async () => {
      committed++;
    },
  });
  const integration = createContentIntegration(opts);
  const result = loadContentAgentFixture().result;
  await assert.rejects(
    integration.acceptResult({ rawResult: result, signal: signal() }),
    code('CONTENT_SKILL_NOT_LOADED'),
  );

  await integration.tools.invoke(CONTENT_LOAD_SKILL_TOOL, { name: 'humanizer' }, signal());
  await assert.rejects(
    integration.acceptResult({ rawResult: result, signal: signal() }),
    code('CONTENT_SKILL_NOT_LOADED'),
  );

  await integration.tools.invoke(
    CONTENT_LOAD_SKILL_TOOL,
    { name: 'github-project-writer' },
    signal(),
  );
  await assert.rejects(
    integration.acceptResult({ rawResult: result, signal: signal() }),
    code('CONTENT_SKILL_NOT_LOADED'),
  );
  assert.equal(assembled, 0);
  assert.equal(committed, 0);

  const bad = createContentIntegration(options());
  await assert.rejects(
    bad.acceptResult({ rawResult: '```json\\n{}\\n```', signal: signal() }),
    code('CONTENT_RESULT_INVALID'),
  );
});

test('装配器篡改正文、加载记录或规范状态不能提交', async () => {
  for (const mutate of [
    (value: Awaited<ReturnType<ContentIntegrationOptions['assembleResult']>>) => {
      if (value.result.outcome === 'generated') value.result.plan.body = 'fake';
    },
    (value: Awaited<ReturnType<ContentIntegrationOptions['assembleResult']>>) => {
      value.metadata.skills[0]!.version = 'fake';
    },
    (value: Awaited<ReturnType<ContentIntegrationOptions['assembleResult']>>) => {
      value.metadata.promptVersion = 'fake';
    },
    (value: Awaited<ReturnType<ContentIntegrationOptions['assembleResult']>>) => {
      value.metadata.sharedStandard = null;
      value.metadata.standardsStatus = 'pending';
    },
  ]) {
    let commits = 0;
    const opts = options();
    const adapter = opts.assembleResult;
    opts.assembleResult = async (request) => {
      const value = await adapter(request);
      mutate(value);
      return value;
    };
    opts.commitResult = async () => {
      commits++;
    };
    const integration = createContentIntegration(opts);
    await load(integration);
    await assert.rejects(
      integration.acceptResult({ rawResult: loadContentAgentFixture().result, signal: signal() }),
      code('CONTENT_RESULT_CHANGED'),
    );
    assert.equal(commits, 0);
  }
});

test('接收时固定的输入不受调用方或异步装配器修改影响，装配中取消不提交', async () => {
  const opts = options();
  const integration = createContentIntegration(opts);
  await load(integration);
  opts.context.execution.taskId = 'changed';
  assert.equal(
    (
      await integration.acceptResult({
        rawResult: loadContentAgentFixture().result,
        signal: signal(),
      })
    ).execution.taskId,
    'task-1',
  );
  const abort = new AbortController();
  let commits = 0;
  const cancelled = options();
  const adapter = cancelled.assembleResult;
  cancelled.assembleResult = async (request) => {
    const value = await adapter(request);
    abort.abort();
    return value;
  };
  cancelled.commitResult = async () => {
    commits++;
  };
  const second = createContentIntegration(cancelled);
  await load(second);
  await assert.rejects(
    second.acceptResult({ rawResult: loadContentAgentFixture().result, signal: abort.signal }),
  );
  assert.equal(commits, 0);
});

test('提交失败不自动重试；重复或并发接收不能造成多次提交', async () => {
  let commits = 0;
  const integration = createContentIntegration(
    options({
      commitResult: async () => {
        commits++;
        throw new Error('write outcome unknown');
      },
    }),
  );
  await load(integration);
  await assert.rejects(
    integration.acceptResult({ rawResult: loadContentAgentFixture().result, signal: signal() }),
    /write outcome unknown/,
  );
  await assert.rejects(
    integration.acceptResult({ rawResult: loadContentAgentFixture().result, signal: signal() }),
    code('CONTENT_RESULT_ALREADY_SUBMITTED'),
  );
  assert.equal(commits, 1);
  let start!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let concurrentCommits = 0;
  const opts = options();
  const assemble = opts.assembleResult;
  opts.assembleResult = async (request) => {
    start();
    await gate;
    return assemble(request);
  };
  opts.commitResult = async () => {
    concurrentCommits++;
  };
  const concurrent = createContentIntegration(opts);
  await load(concurrent);
  const first = concurrent.acceptResult({
    rawResult: loadContentAgentFixture().result,
    signal: signal(),
  });
  await started;
  try {
    await assert.rejects(
      concurrent.acceptResult({ rawResult: loadContentAgentFixture().result, signal: signal() }),
      code('CONTENT_RESULT_ALREADY_SUBMITTED'),
    );
  } finally {
    release();
  }
  await first;
  assert.equal(concurrentCommits, 1);
});

test('可选记忆查询使用绑定执行身份，模型只提供 query 和 goal', async () => {
  const fixture = loadContentAgentFixture();
  const execution = {
    taskId: '11111111-1111-4111-8111-111111111111',
    attemptId: '22222222-2222-4222-8222-222222222222',
    stepId: '33333333-3333-4333-8333-333333333333',
    inputSnapshotId: '44444444-4444-4444-8444-444444444444',
  };
  fixture.context.execution = execution;
  fixture.context.contentHandoff.researchExecution = {
    ...execution,
    stepId: '55555555-5555-4555-8555-555555555555',
  };
  let sent: unknown;
  const opts = options({
    context: fixture.context,
    memory: {
      execution: {
        ...execution,
        callId: '66666666-6666-4666-8666-666666666666',
        executorId: '77777777-7777-4777-8777-777777777777',
        claimToken: '88888888-8888-4888-8888-888888888888',
        generation: 1,
      },
      backendBaseUrl: 'http://localhost:3100',
      serviceToken: 'a'.repeat(64),
      fetch: async (_url, init) => {
        sent = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({
            items: [],
            semanticUnavailable: false,
            reason: 'no_results',
            searchAttempts: 0,
          }),
          { status: 200 },
        );
      },
    },
  });
  const integration = createContentIntegration(opts);
  assert.ok(integration.definition.tools.includes(MEMORY_QUERY_TOOL_NAME));
  assert.equal(
    integration.definition.prompt.includes('88888888-8888-4888-8888-888888888888'),
    false,
  );
  await integration.tools.invoke(
    MEMORY_QUERY_TOOL_NAME,
    { query: '项目图文', goal: '参考经验' },
    signal(),
  );
  assert.equal((sent as { execution: typeof execution }).execution.stepId, execution.stepId);
  const wrong = options({
    ...opts,
    memory: {
      ...opts.memory!,
      execution: { ...opts.memory!.execution, stepId: '99999999-9999-4999-8999-999999999999' },
    },
  });
  assert.throws(() => createContentIntegration(wrong), code('CONTENT_MEMORY_SCOPE_INVALID'));
});

test('真实 SDK MCP 协议只暴露受控加载工具并交付完整 Skill，取消返回安全错误', async (t) => {
  const integration = createContentIntegration(options());
  const abort = new AbortController();
  const config = integration.tools.createServers(abort.signal).content_skills!;
  t.after(() => config.instance.close());
  type Transport = Parameters<typeof config.instance.connect>[0];
  const pending = new Map<number, (value: Record<string, unknown>) => void>();
  const transport: Transport = {
    start: async () => {},
    close: async () => {},
    send: async (message) => {
      if ('id' in message && typeof message.id === 'number')
        pending.get(message.id)?.(message as unknown as Record<string, unknown>);
    },
  };
  await config.instance.connect(transport);
  let next = 1;
  async function rpc(method: string, params: Record<string, unknown>) {
    const id = next++;
    const response = new Promise<Record<string, unknown>>((resolve) => pending.set(id, resolve));
    transport.onmessage?.({ jsonrpc: '2.0', id, method, params });
    return response;
  }
  await rpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'content-test', version: '1' },
  });
  const listed = await rpc('tools/list', {});
  assert.deepEqual(
    (listed.result as { tools: { name: string }[] }).tools.map((item) => item.name),
    ['load_skill', 'read_skill_resource'],
  );
  const loaded = await rpc('tools/call', { name: 'load_skill', arguments: { name: 'humanizer' } });
  assert.equal(
    (loaded.result as { structuredContent: { instructions: string } }).structuredContent
      .instructions,
    loadContentWritingSkill('humanizer').instructions,
  );
  abort.abort();
  const cancelled = await rpc('tools/call', {
    name: 'load_skill',
    arguments: { name: 'humanizer' },
  });
  assert.equal((cancelled.result as { isError: boolean }).isError, true);
});
