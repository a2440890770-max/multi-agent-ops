import assert from 'node:assert/strict';
import test from 'node:test';
import { digest } from './publication-service.js';
test('发布摘要跨 JSONB 属性顺序稳定，但文案、图片顺序或账号变化会失效', () => {
  const original = {
    body: 'a\nb',
    assets: [
      { id: 'a', sha256: '1' },
      { id: 'b', sha256: '2' },
    ],
    account: 'owner',
  };
  assert.equal(
    digest(original),
    digest({
      account: 'owner',
      assets: [
        { sha256: '1', id: 'a' },
        { sha256: '2', id: 'b' },
      ],
      body: 'a\nb',
    }),
  );
  assert.notEqual(
    digest(original),
    digest({ ...original, assets: [...original.assets].reverse() }),
  );
  assert.notEqual(digest(original), digest({ ...original, body: 'a b' }));
  assert.notEqual(digest(original), digest({ ...original, account: 'other' }));
});
