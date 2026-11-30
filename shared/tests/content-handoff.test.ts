import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  buildContentHandoff,
  ContentContextSchema,
  RESEARCH_GAP_GENERATION_INSTRUCTION,
  validateContentContext,
  validateContentResult,
  validateResearchExtractionResult,
  type ContentContext,
} from '../src/index.js';

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/review.json', import.meta.url), 'utf8'),
);
function input() {
  const report = validateResearchExtractionResult(fixture.researchResult);
  const brief = {
    topic: '项目介绍',
    objective: '解释用途',
    usableClaimIds: ['fact-1'],
    exclusions: [],
    constraints: [],
  };
  return { report, brief };
}
function context(): ContentContext {
  const { report, brief } = input();
  return ContentContextSchema.parse({
    schemaVersion: '2.0',
    execution: { ...fixture.execution, stepId: 'content-step' },
    selectedProject: report.selectedProject,
    requirements: '介绍项目',
    clarifications: [],
    contentBrief: brief,
    contentHandoff: buildContentHandoff(report, brief),
    ...fixture.contextExtra,
    revision: null,
    runtimeContext: {
      now: fixture.contextExtra.runtimeContext.now,
      timezone: 'Asia/Shanghai',
      configVersion: 1,
    },
  });
}

test('只交接获准结论、推断前提及支持和反驳证据，不携带原文、完整分析或无关来源', () => {
  const { report, brief } = input();
  const fact = report.extraction.claims[0]!;
  report.extraction.claims.push(
    { ...fact, id: 'unrelated-claim', evidenceIds: ['unrelated-evidence'] },
    {
      ...fact,
      id: 'inference',
      kind: 'inference',
      verificationStatus: 'inferred',
      rationale: '界面便于浏览',
      statement: '本地界面可能便于浏览结果。',
      evidenceIds: [],
      premiseClaimIds: [fact.id],
      limitations: ['基于功能推断，未进行用户测试。'],
    },
  );
  report.sources.push({ ...report.sources[0]!, id: 'unrelated-source' });
  report.materials.push({
    ...report.materials[0]!,
    id: 'unrelated-material',
    sourceId: 'unrelated-source',
  });
  report.extraction.evidence.push(
    { ...report.extraction.evidence[0]!, id: 'refuting-evidence' },
    {
      ...report.extraction.evidence[0]!,
      id: 'unrelated-evidence',
      sourceId: 'unrelated-source',
      materialId: 'unrelated-material',
    },
  );
  fact.refutingEvidenceIds.push('refuting-evidence');
  brief.usableClaimIds = ['inference'];
  const before = structuredClone(report);
  const handoff = buildContentHandoff(report, brief);
  assert.deepEqual(
    handoff.claims.map((c) => c.id),
    ['fact-1', 'inference'],
  );
  assert.deepEqual(
    handoff.evidence.map((e) => e.id),
    ['evidence-1', 'refuting-evidence'],
  );
  assert.deepEqual(
    handoff.sources.map((s) => s.id),
    ['source-1'],
  );
  assert.deepEqual(
    handoff.keyTakeaways.map((i) => i.claimIds),
    [['inference']],
  );
  assert.equal(handoff.claims[1]!.verificationStatus, 'inferred');
  assert.match(handoff.claims[1]!.limitations[0]!, /未进行用户测试/);
  for (const key of [
    'materials',
    'toolAttempts',
    'metadata',
    'technicalAnalysis',
    'repositoryAnalysis',
    'request',
  ])
    assert.equal(key in handoff, false);
  assert.deepEqual(report, before);
  assert.equal(handoff.projectMetadata.stars, null);
  assert.match(handoff.projectMetadata.missingReason!, /不得猜测/);
});

test('新契约只接受精简输入，拒绝旧版及夹带完整研究包；缺失证据不能交付', () => {
  const c = context();
  assert.equal(c.schemaVersion, '2.0');
  assert.equal(ContentContextSchema.safeParse({ ...c, schemaVersion: '1.0' }).success, false);
  assert.equal('researchResult' in c, false);
  assert.equal(
    ContentContextSchema.safeParse({ ...c, researchResult: fixture.researchResult }).success,
    false,
  );
  c.contentHandoff.evidence = [];
  assert.throws(() => validateContentContext(c), /HANDOFF_REFERENCES_INVALID/);
});

test('推断的前提只用于解释，未获准时不能成为文案引用', () => {
  const c = context();
  c.contentHandoff.claims.push({ ...c.contentHandoff.claims[0]!, id: 'supporting-only' });
  const result = {
    schemaVersion: '1.0',
    outcome: 'generated',
    changes: [],
    plan: structuredClone(fixture.content.plan),
  };
  result.plan.claimRefs.push({ claimId: 'supporting-only', role: 'fact' });
  assert.throws(() => validateContentResult(result, c), /CLAIM_REF_INVALID/);
});

test('缺口自动补充：unverified_gaps 必须与交接缺口一致并与生成指令成对出现', () => {
  const c = context();
  c.contentHandoff.gaps.push({
    id: 'auto-gap-1',
    severity: 'core',
    availability: 'actionable',
    claim: '增量应用与前端工具执行路径尚未读取。',
    impact: '当前证据未完整回答该研究问题。',
    requestedMaterial: '补查尚未读取的实现。',
  });
  const instruction = RESEARCH_GAP_GENERATION_INSTRUCTION;
  assert.throws(
    () => validateContentContext({ ...c, unverified_gaps: c.contentHandoff.gaps }),
    /GAP_SUPPLEMENTATION_INVALID/,
  );
  assert.throws(
    () => validateContentContext({ ...c, generation_instruction: instruction }),
    /GAP_SUPPLEMENTATION_INVALID/,
  );
  assert.throws(
    () =>
      validateContentContext({
        ...c,
        unverified_gaps: [{ ...c.contentHandoff.gaps[0]!, id: 'other-gap' }],
        generation_instruction: instruction,
      }),
    /GAP_SUPPLEMENTATION_INVALID/,
  );
  const accepted = validateContentContext({
    ...c,
    unverified_gaps: c.contentHandoff.gaps,
    generation_instruction: instruction,
  });
  assert.deepEqual(accepted.unverified_gaps, c.contentHandoff.gaps);
});
