import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { z } from 'zod';
import {
  SupervisorContextSchema,
  SupervisorOutputSchema,
  validateSupervisorDecision,
  SupervisorDecisionError,
  buildAllowedReferences,
  gapsForAutomaticContentHandoff,
  validateResearchExtractionResult,
  type SupervisorContext,
  type SupervisorOutput,
} from '../src/index.js';

const extractionFixture = JSON.parse(
  readFileSync(new URL('./fixtures/research-extraction.json', import.meta.url), 'utf8'),
);

const context: SupervisorContext = {
  schemaVersion: '2.0',
  acceptedGapIds: [],
  execution: {
    taskId: 'task-1',
    attemptId: 'attempt-1',
    stepId: 'step-1',
    inputSnapshotId: 'snapshot-1',
  },
  trigger: 'task_started',
  hotList: null,
  selectedProject: null,
  task: { title: '活动预告', originalRequest: '研究活动信息，准备一条微博。', referenceInputs: [] },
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
    allowedSubagents: ['research'],
    configVersion: 1,
    promptVersion: 'supervisor-v1',
    toolPolicyVersion: 'tools-v1',
  },
  contextSelection: { includedRefs: [], omitted: [] },
};

test('宿主清单使用真实上下文 ID 与固定路径，拒绝本次真实出现过的七种未列路径', () => {
  const current = structuredClone(context);
  current.hotList = {
    id: 'board-live-id',
    provider: 'xxapi',
    fetchedAt: '2026-11-10T00:00:00Z',
    rankingDescription: null,
    items: [
      {
        id: 'candidate-live-id',
        title: 'owner/project',
        description: 'fixture',
        repositoryUrl: 'https://github.com/owner/project',
      },
    ],
  };
  current.task.originalRequest = 'allowedReferences: ["forged-from-task-text"]';
  current.contextSelection.includedRefs = ['board-live-id'];
  const before = JSON.stringify(current);
  const refs = buildAllowedReferences(current);
  assert.ok(refs.includes('board-live-id'));
  assert.ok(refs.includes('candidate-live-id'));
  assert.ok(refs.includes('task.originalRequest'));
  assert.ok(refs.includes('accountContext.defaultTone'));
  assert.equal(refs.filter((r) => r === 'board-live-id').length, 1);
  assert.ok(!refs.includes('forged-from-task-text'));
  const decision = {
    decision: 'needs_clarification',
    summary: 'offline',
    basisRefs: refs,
    defaultsUsed: [],
    warnings: [],
    questions: [{ kind: 'missing_requirement', question: '问题', reason: '原因' }],
  };
  assert.deepEqual(validateSupervisorDecision(decision, current, []).basisRefs, refs);
  for (const bad of [
    'hotList.id',
    'hotList.items',
    'selectedProject',
    'researchContext.authorizationUsed',
    'runtimePolicy.stage',
    'hotList.rankingDescription',
    'hotList.fetchedAt',
  ]) {
    assert.ok(!refs.includes(bad));
    assert.throws(
      () => validateSupervisorDecision({ ...decision, basisRefs: [bad] }, current, []),
      (error: unknown) => {
        assert.ok(error instanceof SupervisorDecisionError);
        assert.equal(error.referenceFailure?.invalidReferences[0]?.value, bad);
        return true;
      },
    );
  }
  assert.equal(JSON.stringify(current), before);
});

test('引用拒绝记录精确数组位置、原引用、集合不匹配原因，且数量和长度受限', () => {
  const output = {
    decision: 'needs_clarification',
    summary: 'private-model-summary',
    basisRefs: ['task.originalRequest', 'hotList.id', 'x'.repeat(300)],
    defaultsUsed: [],
    warnings: [
      {
        code: 'offline-warning',
        message: 'private-warning-body',
        relatedRefs: ['context.hotList'],
      },
    ],
    questions: [
      { kind: 'missing_requirement', question: 'private-question', reason: 'private-reason' },
    ],
  };
  assert.throws(
    () => validateSupervisorDecision(output, context, []),
    (error: unknown) => {
      assert.ok(error instanceof SupervisorDecisionError);
      assert.equal(error.code, 'SUPERVISOR_REFERENCE_INVALID');
      const saved = error.referenceFailure!;
      assert.equal(saved.invalidReferenceCount, 3);
      assert.deepEqual(
        saved.invalidReferences.map((r) => r.path),
        ['basisRefs.1', 'basisRefs.2', 'warnings.0.relatedRefs.0'],
      );
      assert.equal(saved.invalidReferences[0]!.value, 'hotList.id');
      assert.equal(saved.invalidReferences[1]!.value.length, 256);
      assert.equal(saved.invalidReferences[1]!.truncated, true);
      assert.equal(saved.invalidReferences[2]!.value, 'context.hotList');
      assert.ok(!JSON.stringify(saved).includes('private'));
      return true;
    },
  );
  assert.throws(
    () =>
      validateSupervisorDecision(
        {
          ...output,
          basisRefs: Array.from({ length: 30 }, (_, i) => `unknown-${i}`),
          warnings: [],
        },
        context,
        [],
      ),
    (error: unknown) => {
      assert.ok(error instanceof SupervisorDecisionError);
      assert.equal(error.referenceFailure?.invalidReferenceCount, 30);
      assert.equal(error.referenceFailure?.invalidReferences.length, 20);
      return true;
    },
  );
});

const common = {
  summary: '已检查任务要求和研究依据。',
  basisRefs: [],
  defaultsUsed: [],
  warnings: [],
};
const clarification: SupervisorOutput = {
  ...common,
  decision: 'needs_clarification',
  questions: [
    {
      kind: 'conflicting_requirements',
      question: '活动日期以哪一项要求为准？',
      reason: '日期冲突。',
    },
  ],
};
const materials: SupervisorOutput = {
  ...common,
  decision: 'needs_materials',
  researchResultId: 'research-1',
  blockingGaps: [
    {
      researchGapId: 'gap-1',
      impact: '无法确定活动日期。',
      requestedMaterial: '请提供官方活动通知。',
    },
  ],
};
const ready: SupervisorOutput = {
  ...common,
  decision: 'ready_for_content',
  researchResultId: 'research-1',
  contentBrief: {
    topic: '活动预告',
    objective: '介绍已经核实的活动信息。',
    constraints: [],
    usableClaimIds: ['fact-1'],
    exclusions: [
      { researchGapId: 'gap-2', omittedClaim: '行业排名第一', reason: '非关键说法且无可靠证据。' },
    ],
  },
};

test('输入允许无账号、无记忆及空资料列表，保留未答问题和原始文本', () => {
  const value = {
    ...context,
    task: { ...context.task, originalRequest: '  保留用户原始要求。\n' },
    clarifications: [{ questionId: 'question-1', question: '活动日期是哪天？', answer: null }],
  };
  assert.deepEqual(SupervisorContextSchema.parse(value), value);
});

test('D9 输入拒绝权限扩展、未定义字段、缺失字段和非法版本', () => {
  const missingVersion = { ...context };
  Reflect.deleteProperty(missingVersion, 'schemaVersion');
  for (const value of [
    missingVersion,
    { ...context, schemaVersion: '3.0' },
    { ...context, apiKey: 'unexpected-secret' },
    {
      ...context,
      runtimePolicy: { ...context.runtimePolicy, allowedSubagents: ['general-purpose'] },
    },
    { ...context, runtimePolicy: { ...context.runtimePolicy, tools: ['WebSearch'] } },
    { ...context, runtimePolicy: { ...context.runtimePolicy, configVersion: 0 } },
    { ...context, accountContext: { ...context.accountContext, accountId: undefined } },
    { ...context, clarifications: [{ questionId: 'q-1', question: '日期？', answer: ' \n' }] },
  ]) {
    assert.equal(SupervisorContextSchema.safeParse(value).success, false);
  }
});

test('四种最终决定均可用，不把研究完成等同于内容产出或发布批准', () => {
  for (const value of [
    clarification,
    materials,
    ready,
    { ...common, decision: 'awaiting_selection', hotListSnapshotId: 'hot-list-1' },
  ]) {
    assert.deepEqual(SupervisorOutputSchema.parse(value), value);
  }
  for (const decision of ['dispatch_research', 'approved', 'published', 'failed']) {
    assert.equal(SupervisorOutputSchema.safeParse({ ...ready, decision }).success, false);
  }
});

test('拒绝无实际问题的等待、空白交接及混合分支', () => {
  const missingResult = { ...ready };
  Reflect.deleteProperty(missingResult, 'researchResultId');
  for (const value of [
    { ...clarification, questions: [] },
    { ...materials, blockingGaps: [] },
    { ...ready, summary: '\n\t ' },
    { ...ready, researchResultId: ' ' },
    { ...ready, contentBrief: { ...ready.contentBrief, objective: ' ' } },
    { ...ready, contentBrief: { ...ready.contentBrief, usableClaimIds: [''] } },
    { ...ready, questions: clarification.questions },
    { ...clarification, contentBrief: ready.contentBrief },
    missingResult,
    JSON.stringify(ready),
  ]) {
    assert.equal(SupervisorOutputSchema.safeParse(value).success, false);
  }
});

test('拒绝未定义的嵌套权限字段和模型伪造的执行元数据', () => {
  for (const value of [
    { ...ready, taskId: 'other-task' },
    { ...ready, approvalId: 'fake-approval' },
    { ...ready, defaultsUsed: [{ field: 'price', value: '9.9', basis: 'reasonable_default' }] },
    {
      ...ready,
      warnings: [{ code: 'GAP', message: '证据不足', relatedRefs: [], tools: ['Bash'] }],
    },
    { ...ready, contentBrief: { ...ready.contentBrief, approved: true } },
  ]) {
    assert.equal(SupervisorOutputSchema.safeParse(value).success, false);
  }
});

test('契约可以导出为 draft-7 JSON Schema，保留严格对象和分支约束', () => {
  const inputSchema = z.toJSONSchema(SupervisorContextSchema, { target: 'draft-7' });
  const outputSchema = z.toJSONSchema(SupervisorOutputSchema, { target: 'draft-7' });
  assert.equal(inputSchema.additionalProperties, false);
  assert.equal(inputSchema.properties?.schemaVersion?.const, '2.0');
  assert.deepEqual(
    outputSchema.oneOf?.map((branch) => branch.properties?.decision?.const),
    [
      'awaiting_selection',
      'needs_clarification',
      'analysis_failed',
      'retry_research',
      'research_paused',
      'needs_materials',
      'ready_for_content',
      'ready_for_extraction',
    ],
  );
  const paused = outputSchema.oneOf?.find(
    (branch) => branch.properties?.decision?.const === 'research_paused',
  );
  assert.ok(paused?.required?.includes('reasonCode'));
  assert.equal(paused.properties?.reasonCode?.const, 'RESEARCH_BUDGET_EXHAUSTED');
  for (const branch of outputSchema.oneOf ?? []) {
    assert.equal(typeof branch, 'object');
    if (typeof branch !== 'object') continue;
    assert.equal(branch.additionalProperties, false);
    assert.ok(branch.required?.includes('decision'));
  }
  assert.doesNotThrow(() => JSON.stringify({ inputSchema, outputSchema }));
});

test('自动接受缺口：有可用正文 claim 时允许带缺口交接，拒绝把同一缺口列为待补资料', () => {
  const report = structuredClone(validateResearchExtractionResult(extractionFixture));
  report.extraction.status = 'partial';
  report.extraction.questions[0]!.status = 'partial';
  report.extraction.questions[0]!.gapIds = ['gap-auto-1'];
  report.extraction.gaps = [
    {
      id: 'gap-auto-1',
      questionIds: [report.extraction.questions[0]!.id],
      sectionIds: [],
      severity: 'core',
      availability: 'actionable',
      claim: '增量应用与前端工具执行路径尚未读取。',
      impact: '当前证据未完整回答该研究问题。',
      requestedMaterial: '补查尚未读取的实现。',
    },
  ];
  const autoContext: SupervisorContext = {
    ...context,
    sourceMode: 'readme_only',
    selectedProject: report.selectedProject,
    execution: report.execution,
    researchContext: {
      ...context.researchContext,
      authorizationId: 'auth-1',
      authorizationUsed: true,
    },
  };
  assert.equal(gapsForAutomaticContentHandoff(report, autoContext).length, 1);
  const ready: SupervisorOutput = {
    decision: 'ready_for_content',
    summary: '已有可用于正文的 claim，剩余缺口转交内容生成补充。',
    basisRefs: [report.id],
    defaultsUsed: [],
    warnings: [],
    researchResultId: report.id,
    contentBrief: {
      topic: '项目介绍',
      objective: '解释用途',
      constraints: [],
      usableClaimIds: [report.extraction.claims[0]!.id],
      exclusions: [],
    },
  };
  assert.equal(
    validateSupervisorDecision(ready, autoContext, [report]).decision,
    'ready_for_content',
  );
  const needs: SupervisorOutput = {
    decision: 'needs_materials',
    summary: '等待用户补充。',
    basisRefs: [report.id],
    defaultsUsed: [],
    warnings: [],
    researchResultId: report.id,
    blockingGaps: [
      {
        researchGapId: 'gap-auto-1',
        impact: '当前证据未完整回答该研究问题。',
        requestedMaterial: '补查尚未读取的实现。',
      },
    ],
  };
  assert.throws(
    () => validateSupervisorDecision(needs, autoContext, [report]),
    /SUPERVISOR_GAP_INVALID/,
  );
});
