import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { PublisherBrowserManager } from './browser-manager.js';
import { readPublisherBrowserConfig } from './browser-config.js';
import { observeDouyinLogin } from './douyin-login.js';

/** Exercises real Chromium using a disposable profile and an entirely local page. */
export async function verifyPublisherBrowser(headless: boolean): Promise<void> {
  const dataDir = await mkdtemp(join(tmpdir(), 'publisher-browser-verify-'));
  const config = readPublisherBrowserConfig({
    PUBLISHER_BROWSER_DATA_DIR: dataDir,
    PUBLISHER_BROWSER_HEADLESS: headless ? '1' : '0',
  });
  const browser = new PublisherBrowserManager(config);
  const competitor = new PublisherBrowserManager(config);
  let interrupted = false;
  const stop = () => {
    interrupted = true;
    process.exitCode = 1;
    void browser.close().catch(() => {
      console.error('验证浏览器尚未确认关闭，请检查验证进程。');
    });
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, stop);
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="zh-CN"><title>发布浏览器本地验证</title>
      <h1>Playwright 本地调用验证</h1><label>标题<input id="title"></label>
      <label>文件<input id="file" type="file"></label>
      <button onclick="document.body.dataset.clicked='true'">验证点击</button></html>`);
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address !== 'string');
    const url = `http://127.0.0.1:${address.port}`;
    const [page, reused] = await Promise.all([browser.open(), browser.open()]);
    if (interrupted) throw new Error('Verification interrupted');
    assert.equal(page, reused, 'Concurrent open must reuse one page');
    await page.goto(url);
    assert.equal(await page.title(), '发布浏览器本地验证');
    await page.getByLabel('标题', { exact: true }).fill('冻结标题测试');
    assert.equal(await page.getByLabel('标题', { exact: true }).inputValue(), '冻结标题测试');
    await page.getByLabel('文件', { exact: true }).setInputFiles({
      name: 'local-verification.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Local file input verification; no platform upload.'),
    });
    assert.match(
      await page.getByLabel('文件', { exact: true }).inputValue(),
      /local-verification\.txt$/,
    );
    await page.getByRole('button', { name: '验证点击', exact: true }).click();
    assert.equal(await page.locator('body').getAttribute('data-clicked'), 'true');
    await page.evaluate(() => localStorage.setItem('publisher-verification', 'persisted'));
    await page.context().addCookies([
      {
        name: 'publisher-verification',
        value: 'persisted',
        url,
        expires: Date.now() / 1000 + 3600,
      },
    ]);
    await assert.rejects(competitor.open(), { code: 'BROWSER_PROFILE_IN_USE' });
    await browser.close();
    assert.equal(browser.status().state, 'closed');
    const reopened = await browser.open();
    if (interrupted) throw new Error('Verification interrupted');
    await reopened.goto(url);
    assert.equal(
      await reopened.evaluate(() => localStorage.getItem('publisher-verification')),
      'persisted',
    );
    assert.equal(
      (await reopened.context().cookies(url)).find(
        (cookie) => cookie.name === 'publisher-verification',
      )?.value,
      'persisted',
    );
    // Fulfilled locally: no Douyin request, login or platform operation occurs.
    await reopened.context().route('https://creator.douyin.com/**', (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<aside><a href="/creator-micro/home">首页</a><a href="/creator-micro/content/manage">作品管理</a></aside><header><a href="https://www.douyin.com/user/arbitrary-account">我的主页</a></header>',
      }),
    );
    await reopened.goto('https://creator.douyin.com/creator-micro/home');
    assert.equal((await observeDouyinLogin(reopened)).loginStatus, 'logged_in');
    await reopened.locator('aside').evaluate((element) => element.remove());
    assert.equal((await observeDouyinLogin(reopened)).loginStatus, 'unverified');
    console.log(
      'PASS：Chromium 启动、页面读取、文本填写、文件输入、点击、并发互斥及登录态存储重开保留。',
    );
  } finally {
    try {
      await competitor.close();
      await browser.close();
    } finally {
      for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.off(signal, stop);
      if (server.listening)
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      // Never delete a profile whose browser shutdown could not be confirmed.
      if (browser.status().state === 'closed') await rm(dataDir, { recursive: true, force: true });
    }
  }
}
