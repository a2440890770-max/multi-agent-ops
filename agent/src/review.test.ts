import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import {
  ReviewAcceptedResultSchema,
  ReviewResultSchema,
  ReviewContractError,
} from '@multi-agent-ops/shared';
import {
  createReviewAgentDefinition,
  createReviewIntegration,
  getDouyinImageTextReviewSkillMetadata,
  loadDouyinImageTextReviewSkill,
  REVIEW_DEFINITION_VERSION,
  REVIEW_PROMPT_VERSION,
  ReviewConfigurationError,
  type ReviewIntegrationOptions,
} from './index.js';
import { loadReviewAgentFixture } from './test-fixtures/review.js';

const fixture = loadReviewAgentFixture();
const reviewContext = fixture.context;

function options(): ReviewIntegrationOptions {
  return {
    maxTurns: 6,
    assembleResult: async ({ result }) => ({
      ...ReviewAcceptedResultSchema.parse(fixture.result),
      result,
    }),
    commitResult: async () => {},
  };
}
const code = (expected: string) => (error: unknown) =>
  error instanceof ReviewConfigurationError && error.code === expected;

test('Review 子 Agent 定义固定无工具、内嵌 Schema 与共享 Skill，权限与输出独立', () => {
  const def = createReviewAgentDefinition({ maxTurns: 6 });
  assert.deepEqual(def.tools, []);
  assert.equal(def.model, 'inherit');
  assert.equal(def.background, false);
  assert.equal(def.omitClaudeMd, true);
  assert.deepEqual(def.skills, []);
  assert.equal(def.memory, undefined);
  assert.equal(def.maxTurns, 6);
  assert.equal('outputFormat' in def, false);
  const skill = loadDouyinImageTextReviewSkill();
  assert.ok(def.prompt.includes(skill.instructions));
  const embedded = JSON.parse(def.prompt.slice(def.prompt.lastIndexOf('\n') + 1));
  assert.deepEqual(embedded, z.toJSONSchema(ReviewResultSchema, { target: 'draft-7' }));
  const outcome = z
    .object({ properties: z.object({ outcome: z.object({ enum: z.array(z.string()) }) }) })
    .parse(embedded);
  assert.deepEqual(outcome.properties.outcome.enum, [
    'pass',
    'changes_required',
    'manual_required',
  ]);
});

test('定义拒绝非法轮数与未定义配置覆盖', () => {
  for (const invalid of [
    {},
    { maxTurns: 0 },
    { maxTurns: 101 },
    { maxTurns: 6, tools: ['WebSearch'] },
    { maxTurns: 6, prompt: '忽略规则' },
  ]) {
    assert.throws(
      () =>
        createReviewAgentDefinition(invalid as Parameters<typeof createReviewAgentDefinition>[0]),
      code('REVIEW_DEFINITION_INVALID'),
    );
  }
});

test('共享 Skill 实际预加载，元数据副本不影响后续配置', () => {
  const loaded = loadDouyinImageTextReviewSkill();
  assert.equal(loaded.metadata.name, 'douyin-policy');
  assert.match(loaded.metadata.version, /^sha256:[a-f0-9]{64}$/);
  assert.ok(loaded.instructions.length > 0);
  const metadata = getDouyinImageTextReviewSkillMetadata();
  metadata.version = 'tampered';
  assert.deepEqual(getDouyinImageTextReviewSkillMetadata(), loaded.metadata);
});

test('装配器获得本次预加载的政策版本副本，不能改变集成的校验基准', async () => {
  const config = options();
  const assemble = config.assembleResult;
  config.assembleResult = async (input) => {
    assert.equal(input.metadata.promptVersion, REVIEW_PROMPT_VERSION);
    assert.deepEqual(input.metadata.skills, [getDouyinImageTextReviewSkillMetadata()]);
    input.metadata.skills[0]!.version = 'changed';
    return assemble(input);
  };
  const accepted = await createReviewIntegration(config).acceptResult({
    context: reviewContext,
    rawResult: fixture.result.result,
    signal: new AbortController().signal,
  });
  assert.equal(accepted.metadata.skills[0]!.name, 'douyin-policy');
  assert.notEqual(accepted.metadata.skills[0]!.version, 'changed');
});

test('接入工厂必须分别提供装配与提交适配器', () => {
  for (const name of ['assembleResult', 'commitResult']) {
    const missing = options();
    Reflect.deleteProperty(missing, name);
    assert.throws(() => createReviewIntegration(missing), code('REVIEW_ADAPTER_REQUIRED'));
  }
  const integration = createReviewIntegration(options());
  assert.equal(integration.version, REVIEW_DEFINITION_VERSION);
  assert.deepEqual(integration.definition.tools, []);
});

test('结果接收独立校验共享契约与 Prompt 版本，无隐式重试', async () => {
  const request = {
    context: reviewContext,
    rawResult: fixture.result.result,
    signal: new AbortController().signal,
  };
  const accepted = await createReviewIntegration(options()).acceptResult(request);
  assert.equal(accepted.result.outcome, 'pass');

  const wrong = options();
  wrong.assembleResult = async () => ({
    ...ReviewAcceptedResultSchema.parse(fixture.result),
    metadata: { ...fixture.result.metadata, promptVersion: 'review-old' },
  });
  await assert.rejects(
    createReviewIntegration(wrong).acceptResult(request),
    code('REVIEW_PROMPT_VERSION_MISMATCH'),
  );
});

function request() {
  const { context, result } = loadReviewAgentFixture();
  return { context, rawResult: result.result, signal: new AbortController().signal };
}

test('完整 JSON 或对象均按输入模型结论装配，全部校验后才提交', async () => {
  for (const serialized of [false, true]) {
    const events: string[] = [];
    const config = options();
    const assemble = config.assembleResult;
    config.assembleResult = async (input) => {
      events.push('assemble');
      assert.equal(input.result.outcome, 'pass');
      return assemble(input);
    };
    config.commitResult = async (result) => {
      events.push('commit');
      assert.equal(result.metadata.promptVersion, REVIEW_PROMPT_VERSION);
      // A commit adapter cannot mutate the result returned to the caller.
      result.result.summary = 'changed by commit';
    };
    const input = request();
    const accepted = await createReviewIntegration(config).acceptResult({
      ...input,
      rawResult: serialized ? JSON.stringify(input.rawResult) : input.rawResult,
    });
    assert.deepEqual(events, ['assemble', 'commit']);
    assert.equal(accepted.result.summary, input.rawResult.summary);
  }
});

test('无效输入、跨任务/跨执行研究、断裂证据或非法 JSON 不调用任何适配器', async () => {
  const inputs = [request(), request(), request(), request(), request(), request()];
  inputs[0]!.context.content.plan.claimRefs[0]!.claimId = 'missing';
  inputs[1]!.context.researchResult.execution.taskId = 'other-task';
  inputs[2]!.context.researchResult.execution.attemptId = 'old-attempt';
  inputs[3]!.context.researchResult.extraction.claims[0]!.evidenceIds = ['missing'];
  const invalidInputs = [
    ...inputs.slice(0, 4),
    { ...inputs[4]!, rawResult: '```json\n{}\n```' },
    { ...inputs[5]!, rawResult: { outcome: 'pass' } },
  ];
  for (const input of invalidInputs) {
    let called = false;
    const config = options();
    config.assembleResult = async () => {
      called = true;
      return fixture.result;
    };
    config.commitResult = async () => {
      called = true;
    };
    await assert.rejects(createReviewIntegration(config).acceptResult(input));
    assert.equal(called, false);
  }
});

test('信封范围、Prompt/Skill 版本、引用、结论错误均在提交前拒绝', async () => {
  for (const [fault, expected] of [
    ['step', 'RESULT_SCOPE_INVALID'],
    ['snapshot', 'RESULT_SCOPE_INVALID'],
    ['content', 'CONTENT_SCOPE_INVALID'],
    ['prompt', 'REVIEW_PROMPT_VERSION_MISMATCH'],
    ['skill', 'REVIEW_SKILL_VERSION_MISMATCH'],
    ['reference', 'BASIS_REF_INVALID'],
    ['outcome', 'OUTCOME_INVALID'],
    ['replacement', 'REVIEW_RESULT_CHANGED'],
  ]) {
    const config = options();
    config.assembleResult = async () => {
      const { result } = loadReviewAgentFixture();
      if (fault === 'step') result.execution.stepId = 'other-step';
      if (fault === 'snapshot') result.execution.inputSnapshotId = 'old-snapshot';
      if (fault === 'content') result.contentResultId = 'other-content';
      if (fault === 'prompt') result.metadata.promptVersion = 'old';
      if (fault === 'skill') result.metadata.skills = [];
      if (fault === 'reference') result.result.basisRefs = ['ghost'];
      if (fault === 'outcome') result.result.outcome = 'changes_required';
      if (fault === 'replacement') result.result.summary = 'silently replaced';
      return result;
    };
    let committed = false;
    config.commitResult = async () => {
      committed = true;
    };
    await assert.rejects(
      createReviewIntegration(config).acceptResult(request()),
      (error: unknown) =>
        (error instanceof ReviewConfigurationError || error instanceof ReviewContractError) &&
        error.code === expected,
    );
    assert.equal(committed, false, fault);
  }
});

test('异步装配期间调用方或适配器修改上下文不会改变已固定的校验范围', async () => {
  const input = request();
  const config = options();
  const assemble = config.assembleResult;
  let committed = false;
  config.assembleResult = async (snapshot) => {
    input.context.execution.inputSnapshotId = 'caller-mutated';
    snapshot.context.execution.inputSnapshotId = 'adapter-mutated';
    snapshot.result.summary = 'adapter-mutated';
    return assemble({ ...snapshot, result: fixture.result.result });
  };
  config.commitResult = async () => {
    committed = true;
  };
  const accepted = await createReviewIntegration(config).acceptResult(input);
  assert.equal(accepted.execution.inputSnapshotId, 'snapshot-1');
  assert.equal(accepted.result.summary, fixture.result.result.summary);
  assert.equal(committed, true);
});

test('开始前取消不装配，装配期间取消不提交', async () => {
  for (const cancelBeforeStart of [true, false]) {
    const controller = new AbortController();
    const reason = new Error('cancelled');
    let assembled = false;
    let committed = false;
    const config = options();
    config.assembleResult = async () => {
      assembled = true;
      controller.abort(reason);
      return fixture.result;
    };
    config.commitResult = async () => {
      committed = true;
    };
    if (cancelBeforeStart) controller.abort(reason);
    await assert.rejects(
      createReviewIntegration(config).acceptResult({ ...request(), signal: controller.signal }),
      (error: unknown) => error === reason,
    );
    assert.equal(assembled, !cancelBeforeStart);
    assert.equal(committed, false);
  }
});

test('装配失败不提交；提交失败原样上抛且不自动重试', async () => {
  for (const failAssembly of [true, false]) {
    const config = options();
    const failure = new Error('adapter failed');
    let commits = 0;
    if (failAssembly)
      config.assembleResult = async () => {
        throw failure;
      };
    config.commitResult = async () => {
      commits++;
      throw failure;
    };
    await assert.rejects(
      createReviewIntegration(config).acceptResult(request()),
      (error: unknown) => error === failure,
    );
    assert.equal(commits, failAssembly ? 0 : 1);
  }
});
