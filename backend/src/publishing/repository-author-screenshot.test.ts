import assert from 'node:assert/strict';
import test from 'node:test';
import { screenshotRepositoryAuthor } from './repository-author-screenshot.js';

test('非 GitHub 仓库地址不启动截图，也不产生资源文件', async () => {
  assert.equal(await screenshotRepositoryAuthor('https://example.com/owner/repo'), undefined);
  assert.equal(await screenshotRepositoryAuthor('https://github.com/owner'), undefined);
  assert.equal(
    await screenshotRepositoryAuthor('https://user:pass@github.com/owner/repo'),
    undefined,
  );
});
