import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { z } from 'zod';
import {
  ResearchAcceptedResultSchema,
  ResearchCollectionOutputSchema,
  ResearchContextSchema,
  ResearchRunResultSchema,
  validateResearchContext,
  validateResearchResult,
} from '../src/index.js';
const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/research.json', import.meta.url), 'utf8'),
);
const context = () => ResearchContextSchema.parse(fixture.context);
const result = () => ResearchAcceptedResultSchema.parse(fixture.result);

test('Research 原样交付正文、来源和获取记录，不再输出报告', () => {
  const r = validateResearchResult(result(), context());
  assert.deepEqual(r.materials, fixture.result.materials);
  assert.equal('report' in r, false);
  assert.deepEqual(validateResearchContext(context()), context());
  for (const schema of [
    ResearchAcceptedResultSchema,
    ResearchCollectionOutputSchema,
    ResearchRunResultSchema,
  ])
    assert.doesNotThrow(() => z.toJSONSchema(schema, { target: 'draft-7' }));
});
test('拒绝旧报告、摘要、观点、章节及未定义字段', () => {
  for (const field of [
    'report',
    'summary',
    'claims',
    'sections',
    'evidence',
    'gaps',
    'conflicts',
    'suggestedAngles',
    'changes',
    'approvalId',
  ]) {
    assert.equal(
      ResearchAcceptedResultSchema.safeParse({ ...result(), [field]: [] }).success,
      false,
      field,
    );
    assert.equal(
      ResearchCollectionOutputSchema.safeParse({
        schemaVersion: '2.0',
        materialIds: [],
        [field]: [],
      }).success,
      false,
      field,
    );
  }
});
test('正文超过五万字符仍精确保留最后一段', () => {
  const r = result();
  const body = '原始正文\n'.repeat(12000) + '全文最后一段';
  r.materials[0]!.content = body;
  assert.equal(validateResearchResult(r, context()).materials[0]!.content, body);
});
test('截断、没有正文或只有 SDK 摘要不能宣称获取完成', () => {
  const truncated = result();
  truncated.materials[0]!.truncated = true;
  assert.throws(() => validateResearchResult(truncated));
  truncated.status = 'partial';
  assert.doesNotThrow(() => validateResearchResult(truncated));
  const missing = result();
  missing.materials = [];
  assert.throws(() => validateResearchResult(missing));
  missing.status = 'partial';
  assert.doesNotThrow(() => validateResearchResult(missing));
  const clue = result();
  clue.materials[0]!.kind = 'sdk_processed';
  assert.throws(() => validateResearchResult(clue));
});
test('来源、执行范围、问题和版本继续受到校验', () => {
  for (const mutate of [
    (r: ReturnType<typeof result>) => {
      r.materials[0]!.sourceId = 'missing';
    },
    (r: ReturnType<typeof result>) => {
      r.execution.attemptId = 'other';
    },
    (r: ReturnType<typeof result>) => {
      r.request.questions[0]!.severity = 'noncritical';
    },
    (r: ReturnType<typeof result>) => {
      r.metadata.configVersion++;
    },
    (r: ReturnType<typeof result>) => {
      r.version = 2;
    },
  ]) {
    const r = result();
    mutate(r);
    assert.throws(() => validateResearchResult(r, context()));
  }
});
test('失败调用必须保留实际失败警告', () => {
  const r = result();
  r.status = 'partial';
  r.toolAttempts[0]!.status = 'failed';
  r.toolAttempts[0]!.errorCode = 'NETWORK';
  assert.throws(() => validateResearchResult(r));
  r.warnings = [{ code: 'NETWORK', message: '读取失败', relatedRefs: [r.toolAttempts[0]!.id] }];
  assert.doesNotThrow(() => validateResearchResult(r));
});
test('补充获取保留当前尝试的原文，不能改写或复用其他尝试', () => {
  const c = context(),
    old = result();
  c.authorization = { id: 'auth-2', mode: 'supplement' };
  c.previousResult = old;
  c.supplementScope = { questionIds: c.request.questions.map((q) => q.id) };
  const r = result();
  Object.assign(r, {
    id: 'research-2',
    version: 2,
    parentResultId: old.id,
    authorizationId: 'auth-2',
  });
  assert.doesNotThrow(() => validateResearchResult(r, c));
  r.materials[0]!.content += '改写';
  assert.throws(() => validateResearchResult(r, c));
  c.previousResult.execution.attemptId = 'old-attempt';
  assert.throws(() => validateResearchContext(c));
});
test('删除 reported 分支，失败不携带报告', () => {
  assert.equal(
    ResearchRunResultSchema.safeParse({ outcome: 'reported', result: result() }).success,
    false,
  );
  assert.equal(
    ResearchRunResultSchema.safeParse({ outcome: 'collected', result: result() }).success,
    true,
  );
  const failed = {
    outcome: 'failed',
    execution: context().execution,
    authorizationId: 'auth-1',
    result: null,
    toolAttempts: [],
    error: { code: 'TIMEOUT', message: '超时' },
  };
  assert.equal(ResearchRunResultSchema.safeParse(failed).success, true);
  assert.equal(ResearchRunResultSchema.safeParse({ ...failed, report: null }).success, false);
});
