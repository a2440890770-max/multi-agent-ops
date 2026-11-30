import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright';
import type { BrowserSessionView } from '@multi-agent-ops/shared';
import { AuthError } from '../auth.js';
import { PublisherBrowserError, PublisherBrowserManager } from './browser-manager.js';
import type { PublisherBrowserConfig } from './browser-config.js';
import { DOUYIN_CREATOR_URL, observeDouyinLogin } from './douyin-login.js';
import type { LoginObservation } from './douyin-login.js';
import type {
  BrowserAccount,
  BrowserActor,
  BrowserSessionStore,
  SessionCommandInput,
} from './browser-session-store.js';

type BrowserHandle = Pick<PublisherBrowserManager, 'open' | 'close' | 'status'>;
type Runtime = {
  id: string;
  targetId: string;
  registrationVersion: number;
  browser: BrowserHandle;
  page: Page | null;
  observation: LoginObservation | null;
  checkedAt: string | null;
  error: BrowserSessionView['error'];
  navigationEpoch: number;
};
export const browserSessionOperations = new Set([
  'getBrowserSession',
  'openBrowserSession',
  'closeBrowserSession',
  'checkBrowserSession',
]);

export class BrowserSessionService {
  private readonly sessions = new Map<string, Runtime>();
  private pending: Promise<unknown> = Promise.resolve();
  private stopped = false;
  constructor(
    private readonly store: BrowserSessionStore,
    private readonly config: PublisherBrowserConfig,
    private readonly makeBrowser: (config: PublisherBrowserConfig) => BrowserHandle = (config) =>
      new PublisherBrowserManager(config),
    private readonly observe: (page: Page) => Promise<LoginObservation> = observeDouyinLogin,
  ) {}

  private key(account: BrowserAccount) {
    return `${account.teamId}:${account.id}`;
  }
  private runtime(account: BrowserAccount): Runtime {
    const fingerprint = createHash('sha256')
      .update(`${account.teamId}:${account.id}:${account.platformAccountId}`)
      .digest('hex');
    const dataDir = join(this.config.dataDir, 'sessions', fingerprint);
    return {
      id: randomUUID(),
      targetId: account.platformAccountId,
      registrationVersion: account.registrationVersion,
      browser: this.makeBrowser({
        ...this.config,
        dataDir,
        profileDir: join(dataDir, 'profiles/local-default'),
      }),
      page: null,
      observation: null,
      checkedAt: null,
      error: null,
      navigationEpoch: 0,
    };
  }
  private view(
    account: BrowserAccount,
    runtime = this.sessions.get(this.key(account)),
  ): BrowserSessionView {
    const status = runtime?.browser.status();
    const bindingMatches =
      !runtime ||
      (runtime.targetId === account.platformAccountId &&
        runtime.registrationVersion === account.registrationVersion);
    const live =
      !this.stopped && status?.state === 'open' && !!runtime?.page && !runtime.page.isClosed();
    const observation = live && bindingMatches ? runtime.observation : null;
    return {
      accountId: account.id,
      registrationVersion: account.registrationVersion,
      sessionId: runtime?.id ?? null,
      verificationMode: 'login_only',
      browserState: this.stopped ? 'unavailable' : (status?.state ?? 'closed'),
      loginStatus:
        observation?.loginStatus ?? (status?.state === 'failed' ? 'unavailable' : 'unverified'),
      observedAccountId: null,
      checkedAt: observation ? runtime!.checkedAt : null,
      bindingMatches,
      message: this.stopped
        ? '浏览器服务正在停止。'
        : !bindingMatches
          ? '账号登记已变化，旧核验结论已失效；请关闭旧会话，再为当前账号打开浏览器。'
          : (runtime?.error?.message ??
            status?.error?.message ??
            observation?.message ??
            (live
              ? '请在专用窗口人工登录，完成后点击检查登录。'
              : '浏览器尚未打开；打开后需要人工登录并检查账号。')),
      error: runtime?.error ?? status?.error ?? null,
    };
  }
  async get(input: { actor: BrowserActor; accountId: string }) {
    const account = await this.store.account(input.actor, input.accountId);
    return this.view(account);
  }
  /** Internal worker entry: shares the exact registered profile and serial browser ownership. */
  withPublicationPage<T>(account: BrowserAccount, action: (page: Page) => Promise<T>): Promise<T> {
    const result = this.pending.then(async () => {
      if (this.stopped) throw new PublisherBrowserError('BROWSER_STOPPED', '浏览器服务正在停止。');
      const key = this.key(account);
      let runtime = this.sessions.get(key);
      if (
        runtime &&
        (runtime.targetId !== account.platformAccountId ||
          runtime.registrationVersion !== account.registrationVersion)
      )
        throw new PublisherBrowserError('ACCOUNT_REGISTRATION_CHANGED', '账号登记已变化。');
      if (!runtime) {
        runtime = this.runtime(account);
        this.sessions.set(key, runtime);
      }
      const page = await runtime.browser.open();
      runtime.page = page;
      if (page.url() === 'about:blank')
        await page.goto(DOUYIN_CREATOR_URL, { waitUntil: 'domcontentloaded' });
      runtime.observation = null;
      runtime.checkedAt = null;
      return action(page);
    });
    this.pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  fencePublication(account: BrowserAccount, expectedSessionId?: string | null): Promise<void> {
    return this.withFencedPublication(account, expectedSessionId, async () => {});
  }
  /** Keep new window operations queued until durable publication ownership is released. */
  withFencedPublication<T>(
    account: BrowserAccount,
    expectedSessionId: string | null | undefined,
    release: () => Promise<T>,
  ): Promise<T> {
    const result = this.pending.then(async () => {
      await this.fence(account, expectedSessionId);
      return release();
    });
    this.pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  private async fence(account: BrowserAccount, expectedSessionId?: string | null) {
    const runtime = this.sessions.get(this.key(account));
    if (runtime && expectedSessionId !== undefined && runtime.id !== expectedSessionId)
      throw new AuthError(409, 'REVISION_CONFLICT', '发布浏览器会话已变化，已停止旧发送释放。');
    if (runtime) await runtime.browser.close();
    const fingerprint = createHash('sha256')
      .update(`${account.teamId}:${account.id}:${account.platformAccountId}`)
      .digest('hex');
    if (existsSync(join(this.config.dataDir, 'sessions', fingerprint, '.browser-owner')))
      throw new AuthError(
        409,
        'PUBLICATION_LOCKED',
        '原发布浏览器仍被其他进程占用，请先停止原执行器再核实。',
      );
    this.sessions.delete(this.key(account));
  }
  command(input: SessionCommandInput): Promise<{ data: BrowserSessionView; replayed: boolean }> {
    const result = this.pending.then(() => this.execute(input));
    this.pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  private async execute(input: SessionCommandInput) {
    if (this.stopped) throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '浏览器服务正在停止。');
    const account = await this.store.account(input.actor, input.accountId);
    const key = this.key(account);
    let runtime = this.sessions.get(key);
    const accepted = { ...this.view(account), message: '浏览器操作已接受；可刷新状态查看结果。' };
    const admission = await this.store.admit(input, accepted, () => {
      if ((runtime?.id ?? null) !== input.body.expectedSessionId)
        throw new AuthError(409, 'REVISION_CONFLICT', '浏览器会话已变化，请刷新状态后重新操作。');
      if (
        input.operation !== 'closeBrowserSession' &&
        runtime &&
        runtime.targetId !== account.platformAccountId
      )
        throw new AuthError(409, 'REVISION_CONFLICT', '目标账号已变化，请先关闭旧浏览器会话。');
      if (
        input.operation === 'checkBrowserSession' &&
        (!runtime?.page || runtime.browser.status().state !== 'open' || runtime.page.isClosed())
      )
        throw new AuthError(409, 'INVALID_STATE', '请先打开发布浏览器并人工登录。');
    });
    if (admission.replayed) {
      // Historical ID-matching results cannot be reused as proof of login.
      const cached = admission.data;
      if (cached.verificationMode === 'login_only') return admission;
      return {
        replayed: true,
        data: {
          ...cached,
          verificationMode: 'login_only' as const,
          loginStatus: 'unverified' as const,
          observedAccountId: null,
          checkedAt: null,
          message: '原操作已记录，请刷新并按登录状态重新检查。',
        },
      };
    }
    if (!runtime) {
      runtime = this.runtime(account);
      this.sessions.set(key, runtime);
    }
    runtime.error = null;
    try {
      if (input.operation === 'closeBrowserSession') {
        await runtime.browser.close();
        runtime.page = null;
        runtime.observation = null;
        runtime.checkedAt = null;
        this.sessions.delete(key);
      } else if (input.operation === 'openBrowserSession') {
        const wasOpen = runtime.browser.status().state === 'open';
        const previousPage = runtime.page;
        const page = await runtime.browser.open();
        runtime.page = page;
        if (runtime.registrationVersion !== account.registrationVersion) runtime.observation = null;
        runtime.registrationVersion = account.registrationVersion;
        if (!wasOpen || previousPage !== page) {
          // A manually closed and reopened window is a new runtime generation.
          // Requests addressed to the previous window must not close this one.
          runtime.id = randomUUID();
          runtime.observation = null;
          runtime.checkedAt = null;
          const tracked = runtime;
          page.on('framenavigated', (frame) => {
            if (frame === page.mainFrame() && tracked.page === page) {
              tracked.navigationEpoch++;
              tracked.observation = null;
              tracked.checkedAt = null;
            }
          });
          try {
            await page.goto(DOUYIN_CREATOR_URL, { waitUntil: 'domcontentloaded' });
          } catch {
            runtime.observation = {
              loginStatus: 'unavailable',
              message: '抖音入口未加载完成，浏览器保持打开；请检查网络或手动刷新后检查登录。',
            };
          }
        }
        await page.bringToFront();
      } else {
        runtime.observation = null;
        runtime.checkedAt = null;
        const page = runtime.page!;
        const navigationEpoch = runtime.navigationEpoch;
        const observation = await this.observe(page);
        if (runtime.navigationEpoch !== navigationEpoch)
          throw new PublisherBrowserError(
            'BROWSER_PAGE_CHANGED',
            '检查期间页面发生变化，请等待加载完成后重新检查。',
          );
        if (page.isClosed())
          throw new PublisherBrowserError(
            'BROWSER_PAGE_CLOSED',
            '检查期间窗口已关闭，请重新打开。',
          );
        runtime.registrationVersion = account.registrationVersion;
        runtime.observation = observation;
        runtime.checkedAt = new Date().toISOString();
      }
      // Account or member changes during browser I/O must never produce a valid result.
      const latest = await this.store.account(input.actor, input.accountId);
      if (
        latest.registrationVersion !== account.registrationVersion ||
        latest.platformAccountId !== account.platformAccountId
      )
        throw new PublisherBrowserError(
          'ACCOUNT_REGISTRATION_CHANGED',
          '账号登记在操作期间发生变化，请刷新后重新核对。',
        );
    } catch (error) {
      runtime.observation = null;
      runtime.checkedAt = null;
      runtime.error =
        error instanceof PublisherBrowserError
          ? { code: error.code, message: error.message }
          : {
              code: 'BROWSER_OPERATION_FAILED',
              message: '浏览器操作未完成，请刷新状态或检查专用窗口后重试。',
            };
      if (
        error instanceof AuthError ||
        (error instanceof PublisherBrowserError && error.code === 'ACCOUNT_REGISTRATION_CHANGED')
      )
        await runtime.browser.close().catch(() => undefined);
    }
    const data = this.view(account, this.sessions.get(key));
    await this.store.finish(input, data);
    return { data, replayed: false };
  }
  async shutdown() {
    this.stopped = true;
    await this.pending;
    await Promise.all([...this.sessions.values()].map((runtime) => runtime.browser.close()));
    this.sessions.clear();
  }
}
