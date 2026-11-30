/** Apply the explicit Agent proxy consistently to subprocesses without changing the parent. */
export function createEgressEnvironment(
  runtimeEnv: NodeJS.ProcessEnv,
  destinations: readonly string[],
): NodeJS.ProcessEnv {
  const env = { ...runtimeEnv };
  const proxy = runtimeEnv.AGENT_EGRESS_PROXY?.trim();
  if (!proxy) return env;
  for (const name of [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'http_proxy',
    'https_proxy',
    'all_proxy',
  ])
    env[name] = proxy;
  env.NODE_USE_ENV_PROXY = '1';
  const targets = destinations.map((destination) => new URL(destination));
  for (const name of ['NO_PROXY', 'no_proxy']) {
    if (env[name] === undefined) continue;
    env[name] = env[name]!.split(',')
      .filter((entry) => {
        const value = entry.trim().toLowerCase();
        if (value === '*') return false;
        const [rawHost, port] = value.split(':');
        const host = rawHost?.replace(/^\*?\./, '');
        return !targets.some(
          (target) =>
            (!port || port === (target.port || (target.protocol === 'https:' ? '443' : '80'))) &&
            host &&
            (target.hostname === host || target.hostname.endsWith(`.${host}`)),
        );
      })
      .join(',');
  }
  return env;
}
