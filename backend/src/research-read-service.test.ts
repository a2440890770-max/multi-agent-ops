import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readStoredResearchMaterials } from './research-read-service.js';

const fixture = JSON.parse(
  readFileSync(new URL('../../shared/tests/fixtures/research.json', import.meta.url), 'utf8'),
);

test('新版研究读取返回正文，不生成或接受报告字段', () => {
  assert.deepEqual(readStoredResearchMaterials(fixture.result, fixture.context), fixture.result);
});

test('历史报告读取仅投影已有原文，不交付旧结论或改写历史记录', () => {
  const {
    schemaVersion: _schema,
    status: _status,
    request: _request,
    warnings: _warnings,
    ...old
  } = fixture.result;
  void [_schema, _status, _request, _warnings];
  const stored = {
    ...old,
    report: { summary: '旧总结', claims: [{ statement: '不能继续当作新结论' }] },
  };
  const before = JSON.stringify(stored);
  const result = readStoredResearchMaterials(stored, fixture.context);
  assert.deepEqual(result.materials, fixture.result.materials);
  assert.equal('report' in result, false);
  assert.equal('claims' in result, false);
  assert.equal(result.status, 'partial');
  assert.equal(JSON.stringify(stored), before);
  assert.throws(() => readStoredResearchMaterials(stored, null));
});
