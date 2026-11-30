import { existsSync } from 'node:fs';
import { chmod, lstat, mkdir, rm, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import type { BrowserContext, Page } from 'playwright';
import type { PublisherBrowserConfig } from './browser-config.js';

export class PublisherBrowserError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PublisherBrowserError';
  }
}

export interface PublisherBrowserStatus {
  state: 'closed' | 'opening' | 'open' | 'closing' | 'failed';
  browser: 'chromium';
  headless: boolean;
  // Opening a browser never establishes platform identity or publishing authority.
  loginStatus: 'unverified';
  error: { code: string; message: string } | null;
}

type Launcher = (config: PublisherBrowserConfig) => Promise<BrowserContext>;

async function launch(config: PublisherBrowserConfig): Promise<BrowserContext> {
  if (!existsSync(chromium.executablePath()))
    throw new PublisherBrowserError(
      'BROWSER_NOT_INSTALLED',
      '尚未安装匹配的 Chromium，请先运行 npm run publisher:install。',
    );
  return chromium.launchPersistentContext(config.profileDir, {
    headless: config.headless,
    viewport: null,
    acceptDownloads: false,
    timeout: config.launchTimeoutMs,
    // The caller owns shutdown; do not lose our profile lock before Chrome exits.
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  });
}

async function privateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new PublisherBrowserError(
      'BROWSER_DATA_DIR_INVALID',
      '浏览器运行目录必须是独立真实目录。',
    );
  await chmod(path, 0o700);
}

/** Local lifecycle only. Account verification, database leases and posting are separate stages. */
export class PublisherBrowserManager {
  private context: BrowserContext | null = null;
  private pending: Promise<unknown> = Promise.resolve();
  private state: PublisherBrowserStatus['state'] = 'closed';
  private error: PublisherBrowserStatus['error'] = null;
  private lockHeld = false;
  private readonly lockDir: string;

  constructor(
    private readonly config: PublisherBrowserConfig,
    private readonly launcher: Launcher = launch,
  ) {
    this.lockDir = join(config.dataDir, '.browser-owner');
  }

  status(): PublisherBrowserStatus {
    return {
      state: this.state,
      browser: 'chromium',
      headless: this.config.headless,
      loginStatus: 'unverified',
      error: this.error ? { ...this.error } : null,
    };
  }

  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const result = this.pending.then(action);
    this.pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async acquireLock(): Promise<void> {
    await privateDirectory(this.config.dataDir);
    await privateDirectory(join(this.config.dataDir, 'profiles'));
    await privateDirectory(this.config.profileDir);
    try {
      // Atomic across CLI processes, not merely an in-memory busy flag.
      await mkdir(this.lockDir, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        throw new PublisherBrowserError(
          'BROWSER_PROFILE_IN_USE',
          '专用浏览器目录已被占用。请先关闭原执行器；异常退出遗留的锁需确认旧进程已停止后处理。',
        );
      throw error;
    }
    this.lockHeld = true;
    await writeFile(
      join(this.lockDir, 'owner.json'),
      JSON.stringify({
        pid: process.pid,
        hostname: hostname(),
        startedAt: new Date().toISOString(),
      }),
      { flag: 'wx', mode: 0o600 },
    );
  }

  private async releaseLock(): Promise<void> {
    if (!this.lockHeld) return;
    await rm(this.lockDir, { recursive: true });
    this.lockHeld = false;
  }

  open(): Promise<Page> {
    return this.serialize(async () => {
      if (this.context && this.state === 'open')
        return this.context.pages().find((page) => !page.isClosed()) ?? this.context.newPage();
      if (this.context)
        throw new PublisherBrowserError('BROWSER_CLOSE_REQUIRED', '请先完成原浏览器的关闭再重开。');
      this.state = 'opening';
      this.error = null;
      try {
        await this.acquireLock();
        const context = await this.launcher(this.config);
        this.context = context;
        context.once('close', () => {
          void this.serialize(async () => {
            if (this.context !== context) return;
            this.context = null;
            try {
              await this.releaseLock();
              this.state = 'closed';
              this.error = null;
            } catch {
              this.fail('BROWSER_LOCK_RELEASE_FAILED', '浏览器已关闭，但本地所有权锁未能清理。');
            }
          });
        });
        context.setDefaultTimeout(this.config.actionTimeoutMs);
        context.setDefaultNavigationTimeout(this.config.navigationTimeoutMs);
        const page = context.pages()[0] ?? (await context.newPage());
        this.state = 'open';
        return page;
      } catch (error) {
        const failure =
          error instanceof PublisherBrowserError
            ? error
            : new PublisherBrowserError(
                'BROWSER_LAUNCH_FAILED',
                '专用浏览器启动失败，请检查运行目录、Chromium 安装及本机桌面环境。',
              );
        // A failed launch must not leave a lock, unless browser shutdown is uncertain.
        let stopped = this.context === null;
        if (this.context) {
          try {
            await this.context.close();
            this.context = null;
            stopped = true;
          } catch {
            stopped = false;
          }
        }
        if (stopped) {
          try {
            await this.releaseLock();
          } catch {
            this.fail('BROWSER_LOCK_RELEASE_FAILED', '启动失败且本地所有权锁未能清理。');
            throw new PublisherBrowserError(this.error!.code, this.error!.message);
          }
        }
        this.fail(failure.code, failure.message);
        throw failure;
      }
    });
  }

  close(): Promise<void> {
    return this.serialize(async () => {
      this.state = 'closing';
      try {
        await this.context?.close();
        this.context = null;
        await this.releaseLock();
        this.state = 'closed';
        this.error = null;
      } catch {
        this.fail('BROWSER_CLOSE_FAILED', '浏览器关闭尚未确认，保留本地所有权锁，请处理原进程。');
        throw new PublisherBrowserError(this.error!.code, this.error!.message);
      }
    });
  }

  private fail(code: string, message: string): void {
    this.state = 'failed';
    this.error = { code, message };
  }
}
