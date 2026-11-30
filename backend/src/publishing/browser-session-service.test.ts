import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import type { Page } from 'playwright';
import type { BrowserSessionView } from '@multi-agent-ops/shared';
import { AuthError } from '../auth.js';
import { BrowserSessionService } from './browser-session-service.js';
import { readPublisherBrowserConfig } from './browser-config.js';
import type {
  BrowserActor,
  BrowserSessionStore,
  SessionCommandInput,
} from './browser-session-store.js';

const actor: BrowserActor = {
  id: randomUUID(),
  teamId: randomUUID(),
  displayName: 'Test',
  role: 'operator',
  status: 'active',
  version: 1,
};
function setup() {
  const account = {
    id: randomUUID(),
    teamId: actor.teamId,
    platformAccountId: 'profile_1',
    registrationVersion: 1,
  };
  const records = new Map<string, { fingerprint: string; data: BrowserSessionView }>();
  let finishFails = false;
  const store: BrowserSessionStore = {
    async account(who, id) {
      if (who.teamId !== account.teamId || id !== account.id)
        throw new AuthError(404, 'NOT_FOUND', 'Not found');
      return { ...account };
    },
    async admit(input, accepted, validate) {
      if (input.body.expectedRegistrationVersion !== account.registrationVersion)
        throw new AuthError(409, 'REVISION_CONFLICT', 'Changed');
      const key = `${input.operation}:${input.key}`,
        prior = records.get(key),
        fingerprint = JSON.stringify(input.body);
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          throw new AuthError(409, 'IDEMPOTENCY_KEY_REUSED', 'Changed request');
        return { replayed: true, data: prior.data };
      }
      validate();
      records.set(key, { fingerprint, data: accepted });
      return { replayed: false, data: accepted };
    },
    async finish(input, data) {
      if (finishFails) throw new Error('private database failure');
      records.get(`${input.operation}:${input.key}`)!.data = data;
    },
  };
  let opens = 0,
    closes = 0;
  let checkHook = () => {};
  const contexts: { page: Page; event: EventEmitter; closePage: () => void }[] = [];
  const service = new BrowserSessionService(
    store,
    readPublisherBrowserConfig({}),
    () => {
      let state: 'open' | 'closed' = 'closed',
        pageClosed = false;
      const event = new EventEmitter(),
        frame = {};
      const page = Object.assign(event, {
        isClosed: () => pageClosed,
        goto: async () => {
          event.emit('framenavigated', frame);
        },
        mainFrame: () => frame,
        bringToFront: async () => undefined,
      }) as unknown as Page;
      contexts.push({
        page,
        event,
        closePage: () => {
          pageClosed = true;
          state = 'closed';
        },
      });
      return {
        async open() {
          opens++;
          state = 'open';
          pageClosed = false;
          return page;
        },
        async close() {
          closes++;
          state = 'closed';
          pageClosed = true;
        },
        status: () => ({
          state,
          browser: 'chromium',
          headless: false,
          loginStatus: 'unverified',
          error: null,
        }),
      };
    },
    async () => {
      checkHook();
      return { loginStatus: 'logged_in', message: 'Logged in' };
    },
  );
  const input = (
    operation: SessionCommandInput['operation'],
    sessionId: string | null,
    key = randomUUID(),
  ): SessionCommandInput => ({
    actor,
    accountId: account.id,
    operation,
    body: {
      expectedRegistrationVersion: account.registrationVersion,
      expectedSessionId: sessionId,
    },
    key,
    requestId: randomUUID(),
  });
  return {
    account,
    service,
    input,
    contexts,
    counts: () => ({ opens, closes }),
    failFinish: () => {
      finishFails = true;
    },
    onCheck: (hook: () => void) => {
      checkHook = hook;
    },
    recordLegacy: async (input: SessionCommandInput) => {
      const legacy: Record<string, unknown> = {
        ...(await service.get({ actor, accountId: account.id })),
        sessionId: randomUUID(),
        browserState: 'open',
        loginStatus: 'ready',
        observedAccountId: 'old_profile_id',
        checkedAt: new Date().toISOString(),
      };
      delete legacy.verificationMode;
      records.set(`${input.operation}:${input.key}`, {
        fingerprint: JSON.stringify(input.body),
        data: legacy as unknown as BrowserSessionView,
      });
    },
  };
}

test('未打开时不核验；打开、检查、关闭和历史请求重放不会重复操作', async () => {
  const f = setup();
  await assert.rejects(f.service.command(f.input('checkBrowserSession', null)), {
    code: 'INVALID_STATE',
  });
  const open = f.input('openBrowserSession', null);
  const first = await f.service.command(open);
  assert.equal(first.data.loginStatus, 'unverified');
  assert(first.data.sessionId);
  assert.equal((await f.service.command(open)).replayed, true);
  assert.equal(f.counts().opens, 1);
  const checked = await f.service.command(f.input('checkBrowserSession', first.data.sessionId));
  assert.equal(checked.data.loginStatus, 'logged_in');
  const close = f.input('closeBrowserSession', first.data.sessionId);
  await f.service.command(close);
  const fresh = await f.service.command(f.input('openBrowserSession', null));
  assert.notEqual(fresh.data.sessionId, first.data.sessionId);
  const closedCount = f.counts().closes;
  assert.equal((await f.service.command(close)).replayed, true);
  assert.equal(f.counts().closes, closedCount, 'Old close replay must not close a fresh session');
  await f.service.shutdown();
});

test('旧会话 ID 和不同团队不能操作当前浏览器', async () => {
  const f = setup();
  await f.service.command(f.input('openBrowserSession', null));
  await assert.rejects(f.service.command(f.input('closeBrowserSession', randomUUID())), {
    code: 'REVISION_CONFLICT',
  });
  await assert.rejects(
    f.service.get({ actor: { ...actor, teamId: randomUUID() }, accountId: f.account.id }),
    { code: 'NOT_FOUND' },
  );
  assert.equal(f.counts().closes, 0);
  await f.service.shutdown();
});

test('旧账号匹配响应重放不能作为新模式的登录证明，也不能重新打开浏览器', async () => {
  const f = setup(),
    input = f.input('openBrowserSession', null);
  await f.recordLegacy(input);
  const replay = await f.service.command(input);
  assert.equal(replay.replayed, true);
  assert.equal(replay.data.verificationMode, 'login_only');
  assert.equal(replay.data.loginStatus, 'unverified');
  assert.equal(replay.data.observedAccountId, null);
  assert.equal(replay.data.checkedAt, null);
  assert.equal(f.counts().opens, 0);
  assert.equal((await f.service.get({ actor, accountId: f.account.id })).browserState, 'closed');
  await f.service.shutdown();
});

test('导航和账号登记变化立即使历史核验无效；换账号须先关闭原会话', async () => {
  const f = setup();
  const opened = await f.service.command(f.input('openBrowserSession', null));
  await f.service.command(f.input('checkBrowserSession', opened.data.sessionId));
  f.contexts[0]!.event.emit('framenavigated', f.contexts[0]!.page.mainFrame());
  assert.equal((await f.service.get({ actor, accountId: f.account.id })).loginStatus, 'unverified');
  await f.service.command(f.input('checkBrowserSession', opened.data.sessionId));
  f.account.registrationVersion++;
  f.account.platformAccountId = 'profile_2';
  const changed = await f.service.get({ actor, accountId: f.account.id });
  assert.equal(changed.bindingMatches, false);
  assert.equal(changed.loginStatus, 'unverified');
  await assert.rejects(f.service.command(f.input('openBrowserSession', opened.data.sessionId)), {
    code: 'REVISION_CONFLICT',
  });
  await f.service.command(f.input('closeBrowserSession', opened.data.sessionId));
  await f.service.shutdown();
});

test('结果持久化丢失后重放不再次打开；GET 返回实时状态', async () => {
  const f = setup(),
    open = f.input('openBrowserSession', null);
  f.failFinish();
  await assert.rejects(f.service.command(open));
  const replay = await f.service.command(open);
  assert.equal(replay.replayed, true);
  assert.equal(f.counts().opens, 1);
  assert.equal((await f.service.get({ actor, accountId: f.account.id })).browserState, 'open');
  await f.service.shutdown();
});

test('检查期间同地址导航也不能采用迟到账号结果', async () => {
  const f = setup();
  const opened = await f.service.command(f.input('openBrowserSession', null));
  f.onCheck(() => f.contexts[0]!.event.emit('framenavigated', f.contexts[0]!.page.mainFrame()));
  const result = await f.service.command(f.input('checkBrowserSession', opened.data.sessionId));
  assert.equal(result.data.loginStatus, 'unverified');
  assert.equal(result.data.checkedAt, null);
  assert.equal(result.data.error?.code, 'BROWSER_PAGE_CHANGED');
  await f.service.shutdown();
});

test('手动关闭重开后轮换会话ID，旧请求不能关闭新窗口；停止服务后拒绝新动作', async () => {
  const f = setup();
  const opened = await f.service.command(f.input('openBrowserSession', null));
  await f.service.command(f.input('checkBrowserSession', opened.data.sessionId));
  f.contexts[0]!.closePage();
  assert.equal((await f.service.get({ actor, accountId: f.account.id })).loginStatus, 'unverified');
  const reopened = await f.service.command(f.input('openBrowserSession', opened.data.sessionId));
  assert.notEqual(reopened.data.sessionId, opened.data.sessionId);
  await assert.rejects(f.service.command(f.input('closeBrowserSession', opened.data.sessionId)), {
    code: 'REVISION_CONFLICT',
  });
  await f.service.shutdown();
  await assert.rejects(f.service.command(f.input('openBrowserSession', null)), {
    code: 'DEPENDENCY_UNAVAILABLE',
  });
});

test('停止旧发布按会话代次串行执行，过期释放不能关闭新窗口', async () => {
  const f = setup();
  const opened = await f.service.command(f.input('openBrowserSession', null));
  await f.service.fencePublication(f.account, opened.data.sessionId);
  assert.equal(f.counts().closes, 1);
  const next = await f.service.command(f.input('openBrowserSession', null));
  assert.notEqual(next.data.sessionId, opened.data.sessionId);
  await assert.rejects(f.service.fencePublication(f.account, opened.data.sessionId), {
    code: 'REVISION_CONFLICT',
  });
  assert.equal(f.counts().closes, 1);
  assert.equal((await f.service.get({ actor, accountId: f.account.id })).browserState, 'open');
  await f.service.shutdown();
});

test('数据库释放提交之前不能打开下一窗口，过期会话不能执行数据库释放', async () => {
  const f = setup();
  try {
    const opened = await f.service.command(f.input('openBrowserSession', null));
    const entered = Promise.withResolvers<void>();
    const commit = Promise.withResolvers<void>();
    const releasing = f.service.withFencedPublication(
      f.account,
      opened.data.sessionId,
      async () => {
        entered.resolve();
        await commit.promise;
        return 'database-released';
      },
    );
    await entered.promise;
    assert.equal(f.counts().closes, 1);
    const next = f.service.command(f.input('openBrowserSession', null));
    await Promise.resolve();
    assert.equal(f.counts().opens, 1);
    commit.resolve();
    assert.equal(await releasing, 'database-released');
    await next;
    assert.equal(f.counts().opens, 2);
    let writes = 0;
    await assert.rejects(
      f.service.withFencedPublication(f.account, opened.data.sessionId, async () => {
        writes++;
      }),
      { code: 'REVISION_CONFLICT' },
    );
    assert.equal(writes, 0);
    assert.equal(f.counts().closes, 1);
  } finally {
    await f.service.shutdown();
  }
});
