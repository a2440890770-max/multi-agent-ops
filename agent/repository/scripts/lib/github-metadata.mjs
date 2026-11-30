/** GitHub's observed repository metadata, never inferred from sampled file extensions. */
export async function githubMetadata(name, fetcher = fetch) {
  const sourceUrl = name ? `https://api.github.com/repos/${name}` : null;
  const missing = (reason) => ({
    stars: null,
    primaryLanguage: null,
    sourceUrl,
    capturedAt: null,
    missingReason: reason,
  });
  if (!name) return missing('本地仓库没有可核实的 GitHub 元数据。');
  try {
    const response = await fetcher(sourceUrl, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'multi-agent-ops-research' },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return missing(`GitHub 元数据获取失败（HTTP ${response.status}）。`);
    const data = await response.json();
    if (
      typeof data.full_name !== 'string' ||
      data.full_name.toLowerCase() !== name.toLowerCase() ||
      !Number.isSafeInteger(data.stargazers_count) ||
      data.stargazers_count < 0 ||
      !(data.language === null || (typeof data.language === 'string' && data.language.trim()))
    )
      return missing('GitHub 元数据响应不完整或项目不匹配。');
    return {
      stars: data.stargazers_count,
      primaryLanguage: data.language,
      sourceUrl,
      capturedAt: new Date().toISOString(),
      missingReason: data.language === null ? 'GitHub 未标明主要语言。' : null,
    };
  } catch {
    return missing('GitHub 元数据暂不可用；不得猜测 Star 数或主要语言。');
  }
}
