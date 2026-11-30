import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  ResearchAcceptedResultSchema,
  ResearchExtractionResultSchema,
  validateResearchExtractionResult,
} from '../src/index.js';
const fixture = () =>
  ResearchExtractionResultSchema.parse(
    JSON.parse(
      readFileSync(new URL('./fixtures/research-extraction.json', import.meta.url), 'utf8'),
    ),
  );
test('下游信息提取独立校验，不能冒充 Research 原文输出', () => {
  const r = fixture();
  assert.doesNotThrow(() => validateResearchExtractionResult(r));
  assert.equal(ResearchAcceptedResultSchema.safeParse(r).success, false);
});
test('提取信息必须追溯到真实正文和准确摘录', () => {
  for (const mutate of [
    (r: ReturnType<typeof fixture>) => {
      r.extraction.evidence[0]!.excerpt = '编造';
    },
    (r: ReturnType<typeof fixture>) => {
      r.extraction.evidence[0]!.materialId = 'missing';
    },
    (r: ReturnType<typeof fixture>) => {
      r.extraction.claims[0]!.evidenceIds = ['missing'];
    },
    (r: ReturnType<typeof fixture>) => {
      r.materials[0]!.kind = 'sdk_processed';
      r.status = 'partial';
    },
  ]) {
    const r = fixture();
    mutate(r);
    assert.throws(() => validateResearchExtractionResult(r));
  }
});
test('预算耗尽的缺口可以保持核心级别', () => {
  const withGap = (availability: 'actionable' | 'not_in_repository' | 'budget_exhausted') => {
    const r = fixture();
    r.extraction.gaps = [
      {
        id: 'gap-1',
        questionIds: ['q-1'],
        sectionIds: [],
        severity: availability === 'not_in_repository' ? 'noncritical' : 'core',
        availability,
        claim: '示例目录尚未读取。',
        impact: '当前证据未完整回答该研究问题。',
        requestedMaterial: '补充源码证据。',
      },
    ];
    r.extraction.questions[0]!.gapIds = ['gap-1'];
    r.extraction.questions[0]!.status = 'partial';
    r.extraction.status = 'partial';
    return r;
  };
  assert.doesNotThrow(() => validateResearchExtractionResult(withGap('actionable')));
  assert.doesNotThrow(() => validateResearchExtractionResult(withGap('not_in_repository')));
  assert.doesNotThrow(() => validateResearchExtractionResult(withGap('budget_exhausted')));
});

test('观点需要归属，推断需要限制，核心事实需要一手依据', () => {
  for (const kind of ['third_party_opinion', 'inference'] as const) {
    const r = fixture();
    r.extraction.claims[0]!.kind = kind;
    r.extraction.claims[0]!.attribution = null;
    r.extraction.claims[0]!.limitations = [];
    assert.throws(() => validateResearchExtractionResult(r));
  }
  const r = fixture();
  r.extraction.evidence[0]!.directness = 'indirect';
  assert.throws(() => validateResearchExtractionResult(r));
});

function technicalFixture() {
  const result = fixture();
  result.extraction.technicalAnalysis = {
    schemaVersion: '2.0',
    chunks: [
      {
        materialId: result.materials[0]!.id,
        startOffset: 0,
        endOffset: result.materials[0]!.content!.length,
        summary: 'README 描述本地搜索。',
        overview: { purpose: 'fact-1', targetUsers: null, inputs: null, outputs: null },
        workflow: [],
        mechanisms: [],
        tradeoffs: [],
        useCases: [],
        observations: [],
        unknowns: [{ question: '当前片段未说明搜索实现', impact: '不能推断使用向量检索' }],
      },
    ],
  };
  return result;
}
test('技术分类传递真实 claim 与分块范围，旧研究结果无需新字段', () => {
  const result = validateResearchExtractionResult(technicalFixture());
  assert.equal(result.extraction.technicalAnalysis!.chunks[0]!.overview.purpose, 'fact-1');
  assert.equal(result.extraction.claims.length, 1); // Unknowns never manufacture claims/evidence.
  assert.equal(validateResearchExtractionResult(fixture()).extraction.technicalAnalysis, undefined);
});
test('拒绝不存在的技术引用、重复引用和超出该块范围的证据', () => {
  for (const mutate of [
    (r: ReturnType<typeof technicalFixture>) => {
      r.extraction.technicalAnalysis!.chunks[0]!.mechanisms = ['missing'];
    },
    (r: ReturnType<typeof technicalFixture>) => {
      r.extraction.technicalAnalysis!.chunks[0]!.mechanisms = ['fact-1'];
    },
    (r: ReturnType<typeof technicalFixture>) => {
      r.extraction.technicalAnalysis!.chunks[0]!.materialId = 'missing';
    },
    (r: ReturnType<typeof technicalFixture>) => {
      r.extraction.technicalAnalysis!.chunks[0]!.endOffset = 1;
    },
    (r: ReturnType<typeof technicalFixture>) => {
      const m = r.materials[0]!;
      m.content = m.content! + 'x'.repeat(12000);
      const chunk = r.extraction.technicalAnalysis!.chunks[0]!;
      chunk.startOffset = 11000;
      chunk.endOffset = m.content.length;
    },
  ]) {
    const result = technicalFixture();
    mutate(result);
    assert.throws(() => validateResearchExtractionResult(result));
  }
});
