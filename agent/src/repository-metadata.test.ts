import assert from 'node:assert/strict';
import test from 'node:test';

const { githubMetadata } = await import(
  new URL('../repository/scripts/lib/github-metadata.mjs', import.meta.url).href
);

test('GitHub 元数据保留真实 Star 数、主要语言、来源与时间，零 Star 也是有效值', async () => {
  let calls = 0;
  const metadata = await githubMetadata('owner/project', async (url: string) => {
    calls++;
    assert.equal(url, 'https://api.github.com/repos/owner/project');
    return Response.json({
      full_name: 'owner/project',
      stargazers_count: 0,
      language: 'TypeScript',
    });
  });
  assert.equal(calls, 1);
  assert.equal(metadata.stars, 0);
  assert.equal(metadata.primaryLanguage, 'TypeScript');
  assert.equal(metadata.sourceUrl, 'https://api.github.com/repos/owner/project');
  assert.ok(Number.isFinite(Date.parse(metadata.capturedAt)));
  assert.equal(metadata.missingReason, null);
});

test('限流、错误响应和本地仓库明确标记缺失，不从采样文件猜元数据', async () => {
  for (const response of [
    new Response(null, { status: 403 }),
    Response.json({ full_name: 'wrong/repo', stargazers_count: 100, language: 'Go' }),
    Response.json({ full_name: 'owner/project', stargazers_count: -1, language: 'Go' }),
  ]) {
    const result = await githubMetadata('owner/project', async () => response);
    assert.equal(result.stars, null);
    assert.equal(result.primaryLanguage, null);
    assert.equal(result.capturedAt, null);
    assert.ok(result.missingReason);
  }
  const local = await githubMetadata(undefined, () => {
    throw new Error('must not fetch');
  });
  assert.equal(local.sourceUrl, null);
  assert.equal(local.stars, null);
  const absentLanguage = await githubMetadata('owner/project', async () =>
    Response.json({
      full_name: 'owner/project',
      stargazers_count: 7,
      language: null,
    }),
  );
  assert.equal(absentLanguage.stars, 7);
  assert.equal(absentLanguage.primaryLanguage, null);
  assert.ok(absentLanguage.missingReason);
});
