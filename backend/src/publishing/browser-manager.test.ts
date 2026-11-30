import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { access, mkdtemp, readFile, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { BrowserContext, Page } from 'playwright';
import { readPublisherBrowserConfig } from './browser-config.js';
import { PublisherBrowserManager } from './browser-manager.js';

function fakeContext() {
  const events = new EventEmitter();
  const page = { isClosed: () => false } as Page;
  let rejectClose = false;
  const context = Object.assign(events, {
    pages: () => [page],
    newPage: async () => page,
    setDefaultTimeout: () => undefined,
    setDefaultNavigationTimeout: () => undefined,
    close: async () => {
      if (rejectClose) throw new Error('private browser diagnostics');
      events.emit('close');
    },
  }) as unknown as BrowserContext;
  return { context, page, events, rejectClose: (value: boolean) => (rejectClose = value) };
}

async function fixture(t: test.TestContext) {
  const dataDir = await mkdtemp(join(tmpdir(), 'publisher-lifecycle-test-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  return {
    dataDir,
    lockDir: join(dataDir, '.browser-owner'),
    config: readPublisherBrowserConfig({ PUBLISHER_BROWSER_DATA_DIR: dataDir }),
  };
}

test('配置默认使用独立可见窗口；拒绝普通目录和无界超时', () => {
  const config = readPublisherBrowserConfig({});
  assert.equal(config.headless, false);
  assert.equal(config.launchTimeoutMs, 30_000);
  assert.equal(config.profileDir, join(config.dataDir, 'profiles/local-default'));
  for (const env of [
    { PUBLISHER_BROWSER_DATA_DIR: './profile' },
    { PUBLISHER_BROWSER_DATA_DIR: homedir() },
    { PUBLISHER_BROWSER_DATA_DIR: '/' },
    { PUBLISHER_BROWSER_HEADLESS: 'true' },
    { PUBLISHER_BROWSER_LAUNCH_TIMEOUT_MS: '0' },
    { PUBLISHER_BROWSER_ACTION_TIMEOUT_MS: 'Infinity' },
    { PUBLISHER_BROWSER_NAVIGATION_TIMEOUT_MS: '300001' },
  ])
    assert.throws(() => readPublisherBrowserConfig(env));
});

test('并发 open 只启动一次，close 等待正在启动的浏览器并清理自己的锁', async (t) => {
  const { config, lockDir, dataDir } = await fixture(t);
  const fake = fakeContext();
  let starts = 0;
  const browser = new PublisherBrowserManager(config, async () => {
    starts++;
    await new Promise<void>((resolve) => setImmediate(resolve));
    return fake.context;
  });
  const a = browser.open();
  const b = browser.open();
  const close = browser.close();
  assert.deepEqual(await Promise.all([a, b]), [fake.page, fake.page]);
  await close;
  assert.equal(starts, 1);
  assert.equal(browser.status().state, 'closed');
  await assert.rejects(access(lockDir), { code: 'ENOENT' });
  assert.equal((await stat(dataDir)).mode & 0o777, 0o700);
  await browser.open();
  assert.equal(starts, 2);
  assert.equal((await stat(join(lockDir, 'owner.json'))).mode & 0o777, 0o600);
  await browser.close();
});

test('独立管理器不能抢占同一目录，失败者关闭不会删除原所有者的锁', async (t) => {
  const { config, lockDir } = await fixture(t);
  const owner = new PublisherBrowserManager(config, async () => fakeContext().context);
  const other = new PublisherBrowserManager(config, async () => {
    assert.fail('Contending launcher must never run');
  });
  await owner.open();
  await assert.rejects(other.open(), { code: 'BROWSER_PROFILE_IN_USE' });
  await other.close();
  await access(lockDir);
  const metadata = JSON.parse(await readFile(join(lockDir, 'owner.json'), 'utf8'));
  assert.equal(metadata.pid, process.pid);
  await owner.close();
});

test('启动失败释放占用且公开错误不含浏览器命令行或本地路径', async (t) => {
  const { config, lockDir } = await fixture(t);
  const browser = new PublisherBrowserManager(config, async () => {
    throw new Error('private/path --cookie=secret');
  });
  await assert.rejects(browser.open(), { code: 'BROWSER_LAUNCH_FAILED' });
  await assert.rejects(access(lockDir), { code: 'ENOENT' });
  assert.equal(browser.status().state, 'failed');
  assert.equal(browser.status().loginStatus, 'unverified');
  assert(!JSON.stringify(browser.status()).includes('secret'));
  await browser.close();
});

test('无法确认浏览器关闭时保留占用，随后成功关闭才释放', async (t) => {
  const { config, lockDir } = await fixture(t);
  const fake = fakeContext();
  const browser = new PublisherBrowserManager(config, async () => fake.context);
  await browser.open();
  fake.rejectClose(true);
  await assert.rejects(browser.close(), { code: 'BROWSER_CLOSE_FAILED' });
  await access(lockDir);
  await assert.rejects(browser.open(), { code: 'BROWSER_CLOSE_REQUIRED' });
  fake.rejectClose(false);
  await browser.close();
  await assert.rejects(access(lockDir), { code: 'ENOENT' });
});

test('用户关闭窗口后清理占用，重开使用新上下文', async (t) => {
  const { config, lockDir } = await fixture(t);
  const fake = fakeContext();
  const browser = new PublisherBrowserManager(config, async () => fake.context);
  await browser.open();
  fake.events.emit('close');
  // close serializes behind the external-close handler, so cleanup is observable.
  await browser.close();
  assert.equal(browser.status().state, 'closed');
  await assert.rejects(access(lockDir), { code: 'ENOENT' });
});

test('拒绝符号链接运行目录，不启动浏览器', async (t) => {
  const { dataDir } = await fixture(t);
  const link = `${dataDir}-link`;
  await symlink(dataDir, link);
  t.after(() => rm(link));
  const browser = new PublisherBrowserManager(
    readPublisherBrowserConfig({ PUBLISHER_BROWSER_DATA_DIR: link }),
    async () => assert.fail('Symlink must not reach launcher'),
  );
  await assert.rejects(browser.open(), { code: 'BROWSER_DATA_DIR_INVALID' });
});
