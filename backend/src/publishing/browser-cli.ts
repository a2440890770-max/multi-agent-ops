import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PublisherBrowserConfigError, readPublisherBrowserConfig } from './browser-config.js';
import { PublisherBrowserError, PublisherBrowserManager } from './browser-manager.js';
import { verifyPublisherBrowser } from './browser-verify.js';

const envPath = fileURLToPath(new URL('../../../../.env', import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);

async function main(): Promise<void> {
  const [command, ...flags] = process.argv.slice(2);
  if (command === 'verify' && flags.every((flag) => flag === '--headless')) {
    await verifyPublisherBrowser(flags.includes('--headless'));
    return;
  }
  if (command !== 'open' || flags.some((flag) => flag !== '--blank'))
    throw new PublisherBrowserConfigError(
      '用法：npm run publisher:browser -- open [--blank] 或 verify [--headless]',
    );

  const browser = new PublisherBrowserManager(readPublisherBrowserConfig());
  let stopping = false;
  const stop = () => {
    stopping = true;
    void browser.close().catch(() => {
      console.error('专用浏览器关闭失败，请检查原进程；目录锁仍保留。');
      process.exitCode = 1;
    });
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, stop);
  try {
    const page = await browser.open();
    if (stopping) return;
    // Establish the close listener before navigation, including manual window closure.
    const closed = new Promise<void>((resolve) => page.context().once('close', () => resolve()));
    if (page.isClosed()) return;
    if (!flags.includes('--blank')) {
      try {
        await page.goto('https://creator.douyin.com/', { waitUntil: 'domcontentloaded' });
      } catch {
        console.error('抖音入口暂未加载完成；浏览器保持打开，可在窗口内检查网络或手动刷新。');
      }
    }
    if (stopping || page.isClosed()) return;
    console.log(JSON.stringify(browser.status()));
    console.log(
      '专用浏览器已打开。可人工登录；尚未核验抖音账号，不会自动上传或发布。关闭窗口或 Ctrl+C 退出。',
    );
    await closed;
  } finally {
    await browser.close();
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.off(signal, stop);
  }
}

try {
  await main();
} catch (error) {
  // Playwright launch errors may contain local paths or browser command lines.
  console.error(
    error instanceof PublisherBrowserError
      ? `${error.code}: ${error.message}`
      : error instanceof PublisherBrowserConfigError
        ? error.message
        : '浏览器验证失败，请检查 Chromium 安装、本机桌面和运行目录。',
  );
  process.exitCode = 1;
}
