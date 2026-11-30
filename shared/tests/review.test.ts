import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  ReviewContextSchema,
  ReviewResultSchema,
  validateReviewContext,
  validateReviewResult,
  buildReviewAllowedReferences,
  ReviewReferenceFailureSchema,
  ReviewContractError,
  ResearchContractError,
  type ReviewContext,
  type ReviewAcceptedResult,
} from '../src/index.js';

interface Fixture {
  execution: ReviewContext['execution'];
  selectedProject: ReviewContext['selectedProject'];
  content: ReviewContext['content'];
  researchResult: ReviewContext['researchResult'];
  contextExtra: {
    accountContext: ReviewContext['accountContext'];
    rules: ReviewContext['rules'];
    runtimeContext: ReviewContext['runtimeContext'];
  };
  resultId: string;
  resultResult: ReviewAcceptedResult['result'];
  resultMeta: ReviewAcceptedResult['metadata'];
}

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/review.json', import.meta.url), 'utf8'),
) as Fixture;

function context(value: Partial<ReviewContext> = {}): ReviewContext {
  return ReviewContextSchema.parse({
    schemaVersion: '1.0',
    execution: fixture.execution,
    selectedProject: fixture.selectedProject,
    content: fixture.content,
    researchResult: fixture.researchResult,
    ...fixture.contextExtra,
    ...value,
  });
}

function result(value: Partial<ReviewAcceptedResult> = {}): ReviewAcceptedResult {
  return {
    id: fixture.resultId,
    contentResultId: fixture.content.id,
    execution: fixture.execution,
    selectedProject: fixture.selectedProject,
    result: fixture.resultResult,
    metadata: fixture.resultMeta,
    ...value,
  } as ReviewAcceptedResult;
}

test('ReviewContext 与 ReviewResult 契约接受有效输入', () => {
  const ctx = context();
  assert.equal(ctx.content.plan.title, fixture.content.plan.title);
  assert.equal(ctx.rules[0]!.deterministic, true);
  assert.equal(ReviewResultSchema.parse(fixture.resultResult).outcome, 'pass');
});

test('ReviewContext 拒绝未知字段、缺失字段与非法版本', () => {
  for (const value of [
    { ...context(), schemaVersion: '2.0' },
    { ...context(), extra: 'unexpected' },
    { ...context(), selectedProject: undefined },
    { ...context(), rules: [{ id: 'r', description: 'x', deterministic: 'yes' }] },
  ]) {
    assert.equal(ReviewContextSchema.safeParse(value).success, false);
  }
});

test('ReviewResult 拒绝未知字段、非法 outcome/kind、空 relatedRefs 与越界评分', () => {
  const base = fixture.resultResult;
  for (const value of [
    { ...base, extra: 'unexpected' },
    { ...base, outcome: 'approved' },
    {
      ...base,
      blockingIssues: [
        { id: 'i', kind: 'subjective', message: 'x', relatedRefs: ['fact-1'], suggestion: null },
      ],
    },
    {
      ...base,
      blockingIssues: [
        { id: 'i', kind: 'factual', message: 'x', relatedRefs: [], suggestion: null },
      ],
    },
    { ...base, scores: [{ name: 's', value: 101, basis: 'x' }] },
    { ...base, checks: [] },
  ]) {
    assert.equal(ReviewResultSchema.safeParse(value).success, false);
  }
});

test('validateReviewContext 校验项目归属与 claim 引用', () => {
  validateReviewContext(context());
  const wrongProject = context();
  wrongProject.content.plan.projectName = 'other/repo';
  assert.throws(() => validateReviewContext(wrongProject), code('PROJECT_NAME_INVALID'));

  const missingClaim = context();
  missingClaim.content.plan.claimRefs = [{ claimId: 'nope', role: 'fact' }];
  assert.throws(() => validateReviewContext(missingClaim), code('CLAIM_REF_INVALID'));

  const roleMismatch = context();
  roleMismatch.content.plan.claimRefs = [{ claimId: 'fact-1', role: 'inference' }];
  assert.throws(() => validateReviewContext(roleMismatch), code('CLAIM_REF_INVALID'));
});

test('审核修改目标拒绝逐页字段和页码', () => {
  const ctx = context();
  for (const target of [{ field: 'pages' }, { field: 'body', pageId: null }]) {
    const review = {
      ...result(),
      result: {
        ...fixture.resultResult,
        outcome: 'changes_required',
        blockingIssues: [
          {
            id: 'issue',
            kind: 'deterministic',
            message: '需要修改',
            relatedRefs: [ctx.content.id],
            suggestion: null,
            targets: [target],
          },
        ],
      },
    };
    assert.throws(() => validateReviewResult(review, ctx), code('RESULT_INVALID'));
  }
});

test('validateReviewResult 校验 outcome 与阻断一致、事实引用与范围', () => {
  validateReviewResult(result(), context());

  const passWithBlocking = result({
    result: {
      ...fixture.resultResult,
      outcome: 'pass',
      blockingIssues: [
        { id: 'i', kind: 'factual', message: 'x', relatedRefs: ['fact-1'], suggestion: null },
      ],
    },
  });
  assert.throws(() => validateReviewResult(passWithBlocking, context()), code('OUTCOME_INVALID'));

  const changesWithoutBlocking = result({
    result: { ...fixture.resultResult, outcome: 'changes_required' },
  });
  assert.throws(
    () => validateReviewResult(changesWithoutBlocking, context()),
    code('OUTCOME_INVALID'),
  );

  const factualNoClaim = result({
    result: {
      ...fixture.resultResult,
      outcome: 'changes_required',
      blockingIssues: [
        {
          id: 'i',
          kind: 'factual',
          message: 'x',
          relatedRefs: [fixture.content.id],
          suggestion: null,
        },
      ],
    },
  });
  assert.throws(
    () => validateReviewResult(factualNoClaim, context()),
    code('FACTUAL_REF_REQUIRED'),
  );

  const unknownRef = result({
    result: {
      ...fixture.resultResult,
      outcome: 'changes_required',
      blockingIssues: [
        { id: 'i', kind: 'factual', message: 'x', relatedRefs: ['ghost'], suggestion: null },
      ],
    },
  });
  assert.throws(() => validateReviewResult(unknownRef, context()), code('ISSUE_REF_INVALID'));

  const wrongScope = result({ contentResultId: 'content-2' });
  assert.throws(() => validateReviewResult(wrongScope, context()), code('CONTENT_SCOPE_INVALID'));

  const wrongPolicy = result({ metadata: { ...fixture.resultMeta, configVersion: 2 } });
  assert.throws(() => validateReviewResult(wrongPolicy, context()), code('POLICY_INVALID'));
});

test('validateReviewResult 无上下文时只做结构校验', () => {
  assert.equal(validateReviewResult(result()).id, fixture.resultId);
  assert.throws(
    () =>
      validateReviewResult(
        result({ result: { ...fixture.resultResult, outcome: 'changes_required' } }),
      ),
    code('OUTCOME_INVALID'),
  );
});

test('Review 允许清单与校验一致；真实存在的材料、证据和研究结果 ID 仍不能充当引用', () => {
  const ctx = context();
  const allowed = buildReviewAllowedReferences(ctx);
  assert.equal(new Set(allowed).size, allowed.length);
  assert.deepEqual(
    new Set(allowed),
    new Set([
      ctx.selectedProject.selectionId,
      ctx.content.id,
      ...ctx.researchResult.extraction.claims.map((c) => c.id),
      ...ctx.researchResult.extraction.gaps.map((g) => g.id),
      ...ctx.researchResult.sources.map((s) => s.id),
      ...ctx.rules.map((r) => r.id),
    ]),
  );
  validateReviewResult(result({ result: { ...fixture.resultResult, basisRefs: allowed } }), ctx);
  for (const ref of [
    ctx.researchResult.id,
    ctx.researchResult.materials[0]!.id,
    ctx.researchResult.extraction.evidence[0]!.id,
    ctx.execution.stepId,
    'content.id',
    'douyin-policy',
    'humanizer',
    ctx.selectedProject.repositoryUrl,
  ]) {
    assert.ok(!allowed.includes(ref));
    assert.throws(
      () =>
        validateReviewResult(
          result({ result: { ...fixture.resultResult, basisRefs: [ref] } }),
          ctx,
        ),
      (error: unknown) => {
        assert.ok(error instanceof ReviewContractError);
        assert.equal(error.code, 'BASIS_REF_INVALID');
        const failure = ReviewReferenceFailureSchema.parse(error.referenceFailure);
        assert.equal(failure.allowedReferenceCount, allowed.length);
        assert.deepEqual(failure.invalidReferences, [
          {
            path: 'basisRefs.0',
            value: ref,
            truncated: false,
            reason: 'not_in_allowed_context_reference_set',
          },
        ]);
        return true;
      },
    );
  }
});

test('Review 非法引用诊断精确定位三种引用字段，不保存消息或无限增长', () => {
  for (const field of ['basisRefs', 'blockingIssues', 'suggestions'] as const) {
    const invalid = structuredClone(result());
    const refs = Array.from({ length: 25 }, (_, i) => `bad-${i}-${'x'.repeat(300)}`);
    if (field === 'basisRefs') invalid.result.basisRefs = refs;
    if (field === 'blockingIssues') {
      invalid.result.outcome = 'changes_required';
      invalid.result.blockingIssues = [
        {
          id: 'issue-invalid',
          kind: 'deterministic',
          message: 'private-review-message',
          relatedRefs: refs,
          suggestion: null,
        },
      ];
    }
    if (field === 'suggestions')
      invalid.result.suggestions = [
        {
          id: 'suggestion-invalid',
          message: 'private-review-message',
          relatedRefs: refs,
        },
      ];
    assert.throws(
      () => validateReviewResult(invalid, context()),
      (error: unknown) => {
        assert.ok(error instanceof ReviewContractError);
        assert.equal(
          error.code,
          field === 'basisRefs'
            ? 'BASIS_REF_INVALID'
            : field === 'blockingIssues'
              ? 'ISSUE_REF_INVALID'
              : 'SUGGESTION_REF_INVALID',
        );
        const failure = ReviewReferenceFailureSchema.parse(error.referenceFailure);
        assert.equal(failure.invalidReferenceCount, 25);
        assert.equal(failure.invalidReferences.length, 20);
        assert.equal(
          failure.invalidReferences[0]!.path,
          field === 'basisRefs' ? 'basisRefs.0' : `${field}.0.relatedRefs.0`,
        );
        assert.equal(failure.invalidReferences[0]!.value, refs[0]!.slice(0, 256));
        assert.ok(failure.invalidReferences.every((r) => r.truncated));
        assert.ok(!JSON.stringify(failure).includes('private-review-message'));
        return true;
      },
    );
  }
});

function code(expected: string) {
  return (error: unknown) => error instanceof ReviewContractError && error.code === expected;
}

test('研究仅限同任务同次执行，允许独立步骤和输入快照', () => {
  const valid = context();
  valid.researchResult.execution.stepId = 'research-own-step';
  valid.researchResult.execution.inputSnapshotId = 'research-own-snapshot';
  validateReviewContext(valid);
  for (const field of ['taskId', 'attemptId'] as const) {
    const invalid = context();
    invalid.researchResult.execution[field] = 'foreign';
    assert.throws(() => validateReviewContext(invalid), code('RESEARCH_SCOPE_INVALID'));
  }
});

test('研究证据链、材料来源与 ID 唯一性必须通过既有业务校验', () => {
  const inputs = [context(), context(), context()];
  inputs[0]!.researchResult.extraction.claims[0]!.evidenceIds = ['missing'];
  inputs[1]!.researchResult.materials[0]!.sourceId = 'missing';
  inputs[2]!.researchResult.extraction.claims.push(
    structuredClone(inputs[2]!.researchResult.extraction.claims[0]!),
  );
  const expected = ['CLAIM_REFERENCE_INVALID', 'MATERIAL_SOURCE_INVALID', 'ID_DUPLICATE'];
  for (const [index, input] of inputs.entries())
    assert.throws(
      () => validateReviewContext(input),
      (error: unknown) => error instanceof ResearchContractError && error.code === expected[index],
    );
});

test('审核结果必须匹配完整执行标识及当前内容 ID', () => {
  for (const field of ['taskId', 'attemptId', 'stepId', 'inputSnapshotId'] as const) {
    const invalid = structuredClone(result());
    invalid.execution[field] = 'foreign';
    assert.throws(() => validateReviewResult(invalid, context()), code('RESULT_SCOPE_INVALID'));
  }
  assert.throws(
    () => validateReviewResult(result({ contentResultId: 'old-content' }), context()),
    code('CONTENT_SCOPE_INVALID'),
  );
});
