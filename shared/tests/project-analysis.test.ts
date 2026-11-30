import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AnalysisCheckpointSchema,
  ProjectAnalysisSchema,
  ReadmeAnalysisSchema,
  projectAnalysisFindings,
} from '../src/index.js';

const finding = {
  statement: 'README 描述保存步骤状态并继续执行。',
  quote: 'The CLI stores completed steps and skips them on restart.',
  kind: 'fact' as const,
  limitations: ['当前片段未说明存储介质。'],
};
const analysis = () => ({
  schemaVersion: '2.0' as const,
  summary: '按步骤保存状态，以便重启后继续。',
  overview: { purpose: null, targetUsers: null, inputs: null, outputs: null },
  workflow: [finding],
  mechanisms: [],
  tradeoffs: [],
  useCases: [],
  observations: [],
  unknowns: [{ question: '失败步骤是否会重试？', impact: '不能保证自动恢复。' }],
});

test('README 结构允许无依据的分类为空，机制有独立证据且未知不变成事实', () => {
  const parsed = ReadmeAnalysisSchema.parse(analysis());
  assert.deepEqual(projectAnalysisFindings(parsed), [finding]);
  assert.equal(parsed.overview.inputs, null);
  assert.equal(parsed.unknowns.length, 1);
  for (const field of [
    'workflow',
    'mechanisms',
    'tradeoffs',
    'useCases',
    'observations',
  ] as const) {
    const input = analysis();
    input.workflow = [];
    const parsedField = ReadmeAnalysisSchema.parse({ ...input, [field]: [finding] });
    assert.deepEqual(projectAnalysisFindings(parsedField), [finding]);
  }
  assert.equal(
    ReadmeAnalysisSchema.safeParse({ summary: '旧记录', observations: [finding] }).success,
    false,
  );
  assert.equal(
    ReadmeAnalysisSchema.safeParse({ ...analysis(), mechanisms: [{ ...finding, quote: '' }] })
      .success,
    false,
  );
  assert.equal(
    ReadmeAnalysisSchema.safeParse({ ...analysis(), unknowns: [{ question: '未知' }] }).success,
    false,
  );
});

test('历史分析和断点保持原样可读，不伪造新字段或改变重放记录', () => {
  const legacy = { summary: '历史摘要', observations: [finding] };
  assert.deepEqual(ProjectAnalysisSchema.parse(legacy), legacy);
  const checkpoint = {
    key: 'a'.repeat(64),
    materialId: 'readme',
    materialHash: 'b'.repeat(64),
    chunkHash: 'c'.repeat(64),
    promptHash: 'd'.repeat(64),
    startOffset: 0,
    endOffset: 55,
    role: 'content',
    model: 'offline',
    analysis: legacy,
  };
  assert.deepEqual(AnalysisCheckpointSchema.parse(checkpoint), checkpoint);
});
