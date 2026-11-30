import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

export interface PublisherBrowserConfig {
  dataDir: string;
  profileDir: string;
  headless: boolean;
  launchTimeoutMs: number;
  actionTimeoutMs: number;
  navigationTimeoutMs: number;
}

export class PublisherBrowserConfigError extends Error {}

function timeout(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const value = env[name];
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value) || Number(value) < 100 || Number(value) > 300_000)
    throw new PublisherBrowserConfigError(`${name} 必须是 100–300000 的整数毫秒。`);
  return Number(value);
}

export function readPublisherBrowserConfig(
  env: NodeJS.ProcessEnv = process.env,
): PublisherBrowserConfig {
  const dataDir =
    env.PUBLISHER_BROWSER_DATA_DIR ?? join(homedir(), '.multi-agent-ops/douyin-publisher');
  if (
    !isAbsolute(dataDir) ||
    [resolve('/'), resolve(homedir()), resolve(process.cwd())].includes(resolve(dataDir))
  )
    throw new PublisherBrowserConfigError('PUBLISHER_BROWSER_DATA_DIR 必须是专用目录的绝对路径。');
  const headless = env.PUBLISHER_BROWSER_HEADLESS ?? '0';
  if (!['0', '1'].includes(headless))
    throw new PublisherBrowserConfigError('PUBLISHER_BROWSER_HEADLESS 仅接受 0 或 1。');
  return {
    dataDir: resolve(dataDir),
    // Only our own profile subdirectory is used, never a daily Chrome profile.
    profileDir: join(resolve(dataDir), 'profiles/local-default'),
    headless: headless === '1',
    launchTimeoutMs: timeout(env, 'PUBLISHER_BROWSER_LAUNCH_TIMEOUT_MS', 30_000),
    actionTimeoutMs: timeout(env, 'PUBLISHER_BROWSER_ACTION_TIMEOUT_MS', 30_000),
    navigationTimeoutMs: timeout(env, 'PUBLISHER_BROWSER_NAVIGATION_TIMEOUT_MS', 30_000),
  };
}
