import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { extractPreferences } from './preference-extraction.js';
import type { queryStructured } from '../structured-model.js';

test('偏好提取仅采用结构化建议，逐字引用必须来自对应用户输入', async () => {
  const source = {
    id: randomUUID(),
    kind: 'task_request' as const,
    text: '以后都保持客观语气。这次写短一点。',
    question: null,
  };
  let called = 0;
  const suggestion = {
    body: '保持客观语气',
    citations: [{ sourceId: source.id, quote: '以后都保持客观语气' }],
    roles: ['content'],
    purposes: ['creation'],
    reason: '用户明确要求长期适用。',
  };
  const query = (async (prompt: string) => {
    called++;
    assert.ok(prompt.includes('一次性要求不升级成长期偏好'));
    assert.ok(prompt.includes(source.text));
    return { data: { suggestions: [suggestion] } };
  }) as unknown as typeof queryStructured;
  const result = await extractPreferences({ sources: [source] }, {}, query);
  assert.deepEqual(result.suggestions, [suggestion]);
  assert.equal(called, 1);
  for (const citation of [
    { sourceId: source.id, quote: '不存在的原话' },
    { sourceId: randomUUID(), quote: source.text },
  ]) {
    await assert.rejects(
      extractPreferences({ sources: [source] }, {}, (async () => ({
        data: { suggestions: [{ ...suggestion, citations: [citation] }] },
      })) as unknown as typeof queryStructured),
      /CITATION_INVALID/,
    );
  }
  assert.deepEqual(
    await extractPreferences({ sources: [source] }, {}, (async () => ({
      data: { suggestions: [] },
    })) as unknown as typeof queryStructured),
    { suggestions: [] },
  );
});
