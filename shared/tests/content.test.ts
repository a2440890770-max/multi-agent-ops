import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  ContentContextSchema,
  ContentPlanSchema,
  buildContentRevision,
  buildContentHandoff,
  ContentContractError,
  validateContentContext,
  validateContentResult,
  validateContentAcceptedResult,
  type ContentContext,
  type ContentResult,
} from '../src/index.js';

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/review.json', import.meta.url), 'utf8'),
);
function context(): ContentContext {
  return ContentContextSchema.parse({
    schemaVersion: '2.0',
    execution: { ...fixture.execution, stepId: 'content-step' },
    selectedProject: fixture.selectedProject,
    requirements: '根据研究包撰写图文策划。',
    clarifications: [],
    contentBrief: {
      topic: fixture.selectedProject.name,
      objective: '介绍项目',
      constraints: [],
      usableClaimIds: ['fact-1'],
      exclusions: [],
    },
    contentHandoff: buildContentHandoff(fixture.researchResult, {
      topic: fixture.selectedProject.name,
      objective: '介绍项目',
      constraints: [],
      usableClaimIds: ['fact-1'],
      exclusions: [],
    }),
    accountContext: fixture.contextExtra.accountContext,
    rules: fixture.contextExtra.rules,
    runtimeContext: {
      now: fixture.contextExtra.runtimeContext.now,
      timezone: fixture.contextExtra.runtimeContext.timezone,
      configVersion: fixture.contextExtra.runtimeContext.configVersion,
    },
    revision: null,
  });
}
function result(): Extract<ContentResult, { outcome: 'generated' }> {
  return {
    schemaVersion: '1.0',
    outcome: 'generated',
    plan: structuredClone(fixture.content.plan),
    changes: [],
  };
}
function revision() {
  const c = context();
  c.revision = buildContentRevision(
    {
      schemaVersion: '1.0',
      execution: fixture.execution,
      selectedProject: fixture.selectedProject,
      content: structuredClone(fixture.content),
      researchResult: structuredClone(fixture.researchResult),
      ...structuredClone(fixture.contextExtra),
    },
    {
      id: fixture.resultId,
      contentResultId: fixture.content.id,
      execution: fixture.execution,
      selectedProject: fixture.selectedProject,
      result: {
        ...structuredClone(fixture.resultResult),
        outcome: 'changes_required',
        blockingIssues: [
          {
            id: 'issue-1',
            kind: 'deterministic',
            message: '修改正文表述',
            relatedRefs: [fixture.content.id],
            suggestion: '明确功能',
          },
        ],
      },
      metadata: structuredClone(fixture.resultMeta),
    },
    [{ issueId: 'issue-1', field: 'body' }],
  );
  const r = result();
  r.plan.body = '项目提供本地搜索界面。';
  r.changes = [{ issueId: 'issue-1', description: '按审核要求明确功能表述。' }];
  return { c, r };
}
const code = (expected: string) => (error: unknown) =>
  error instanceof ContentContractError && error.code === expected;

test('Content 接受同任务同轮不同研究步骤的真实报告与完整策划包', () => {
  assert.equal(validateContentContext(context()).contentHandoff.researchResultId, 'research-1');
  assert.equal(validateContentResult(result(), context()).outcome, 'generated');
});
test('跨轮研究、错项目、未知可用结论与虚假排除项拒绝', () => {
  const c = context();
  c.contentHandoff.researchExecution.attemptId = 'other';
  assert.throws(() => validateContentContext(c), code('RESEARCH_SCOPE_INVALID'));
  const p = context();
  p.selectedProject.name = 'other';
  assert.throws(() => validateContentContext(p), code('PROJECT_INVALID'));
  const q = context();
  q.contentBrief.usableClaimIds = ['unknown'];
  assert.throws(() => validateContentContext(q), code('BRIEF_CLAIMS_INVALID'));
  const e = context();
  e.contentBrief.exclusions = [
    { researchGapId: 'missing', omittedClaim: '说法', reason: '缺证据' },
  ];
  assert.throws(() => validateContentContext(e), code('BRIEF_EXCLUSIONS_INVALID'));
});
test('策划校验项目与研究引用，拒绝逐页字段', () => {
  const p = result();
  p.plan.projectLink = 'https://github.com/other/project';
  assert.throws(() => validateContentResult(p, context()), code('PLAN_PROJECT_INVALID'));
  const r = result();
  r.plan.claimRefs[0]!.role = 'inference';
  assert.throws(() => validateContentResult(r, context()), code('CLAIM_REF_INVALID'));
  const c = context();
  c.contentBrief.usableClaimIds = [];
  assert.throws(() => validateContentResult(result(), c), code('CLAIM_REF_INVALID'));
  const content = result();
  assert.equal('pages' in ContentPlanSchema.shape, false);
  assert.throws(
    () => validateContentResult({ ...content, plan: { ...content.plan, pages: [] } }, context()),
    code('RESULT_INVALID'),
  );
});
test('资料不足以独立状态返回，只能引用真实输入；初稿不伪造修改记录', () => {
  assert.equal(
    validateContentResult(
      {
        schemaVersion: '1.0',
        outcome: 'needs_materials',
        problems: [{ description: '需要更明确的写作要求。', relatedRefs: ['research-1'] }],
      },
      context(),
    ).outcome,
    'needs_materials',
  );
  assert.throws(
    () =>
      validateContentResult(
        {
          schemaVersion: '1.0',
          outcome: 'needs_materials',
          problems: [{ description: '缺失', relatedRefs: ['fake'] }],
        },
        context(),
      ),
    code('PROBLEM_REF_INVALID'),
  );
  const r = result();
  r.changes = [{ issueId: 'fake', description: '改动' }];
  assert.throws(() => validateContentResult(r, context()), code('INITIAL_CHANGES_FORBIDDEN'));
});

test('核心证据缺口阻止生成，非核心缺口必须由交接明确排除', () => {
  function withGap(severity: 'core' | 'noncritical') {
    const c = context();
    c.contentHandoff.gaps.push({
      id: 'gap-1',
      severity,
      claim: '尚待核实的说法',
      impact: '不能介绍该说法',
      requestedMaterial: '一手资料',
    });
    return c;
  }
  const core = withGap('core');
  assert.throws(() => validateContentResult(result(), core), code('CORE_EVIDENCE_INSUFFICIENT'));
  assert.equal(
    validateContentResult(
      {
        schemaVersion: '1.0',
        outcome: 'needs_materials',
        problems: [{ description: '需要补充核心证据', relatedRefs: ['gap-1'] }],
      },
      core,
    ).outcome,
    'needs_materials',
  );
  const optional = withGap('noncritical');
  assert.throws(() => validateContentResult(result(), optional), code('GAP_EXCLUSION_REQUIRED'));
  optional.contentBrief.exclusions.push({
    researchGapId: 'gap-1',
    omittedClaim: '尚待核实的说法',
    reason: '不影响主要目标，排除该说法',
  });
  assert.equal(validateContentResult(result(), optional).outcome, 'generated');
});
test('修订接受审核指定的正文修改，保护标题及引用', () => {
  const { c, r } = revision();
  assert.equal(validateContentResult(r, c).outcome, 'generated');
  for (const mutate of [
    (value: typeof r) => {
      value.plan.title = '无关标题';
    },
    (value: typeof r) => {
      value.plan.claimRefs = [];
    },
  ]) {
    const changed = structuredClone(r);
    mutate(changed);
    assert.throws(() => validateContentResult(changed, c), code('REVISION_OUT_OF_SCOPE'));
  }
});
test('修订不能忽略问题、虚构问题、在已通过或三轮用尽后继续', () => {
  const { c, r } = revision();
  r.changes = [];
  assert.throws(() => validateContentResult(r, c), code('REVISION_CHANGES_INVALID'));
  const unknown = revision().c;
  unknown.revision!.targets[0]!.issueId = 'unknown';
  assert.throws(() => validateContentContext(unknown), code('REVISION_ISSUE_INVALID'));
  const passed = revision().c;
  passed.revision!.reviewResult.result.outcome = 'pass';
  passed.revision!.reviewResult.result.blockingIssues = [];
  assert.throws(() => validateContentContext(passed), code('REVISION_NOT_REQUESTED'));
  const exhausted = revision().c;
  exhausted.revision!.reviewContext.content.revisionRound = 3;
  assert.throws(() => validateContentContext(exhausted), code('REVISION_LIMIT'));
});

test('宿主结果绑定执行、研究、父版本、规范状态和实际技能读取', () => {
  const c = context();
  const accepted = {
    id: 'new-content',
    execution: c.execution,
    selectedProject: c.selectedProject,
    researchResultId: c.contentHandoff.researchResultId,
    parentContentId: null,
    revisionRound: 0,
    result: result(),
    metadata: {
      promptVersion: 'content-v1',
      configVersion: c.runtimeContext.configVersion,
      skills: [
        { name: 'humanizer', version: '4.0.0', contentSha256: 'a'.repeat(64), resources: [] },
      ],
      sharedStandard: null,
      standardsStatus: 'pending',
    },
  };
  assert.equal(validateContentAcceptedResult(accepted, c).id, 'new-content');
  assert.throws(
    () => validateContentAcceptedResult({ ...accepted, parentContentId: 'old' }, c),
    code('RESULT_PARENT_INVALID'),
  );
  assert.throws(
    () =>
      validateContentAcceptedResult(
        { ...accepted, metadata: { ...accepted.metadata, skills: [] } },
        c,
      ),
    code('WRITING_SKILL_NOT_LOADED'),
  );
  assert.throws(
    () =>
      validateContentAcceptedResult(
        { ...accepted, metadata: { ...accepted.metadata, standardsStatus: 'provided' } },
        c,
      ),
    code('STANDARD_STATUS_INVALID'),
  );
});

test('非阻断建议不能变成自动修改范围', () => {
  const { c } = revision();
  c.revision!.reviewResult.result.suggestions.push({
    id: 'optional-title',
    message: '可选标题建议',
    relatedRefs: [c.revision!.reviewContext.content.id],
  });
  c.revision!.targets.push({ issueId: 'optional-title', field: 'title' });
  assert.throws(() => validateContentContext(c), code('REVISION_ISSUE_INVALID'));
});
