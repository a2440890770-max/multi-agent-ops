import { expect, test, type Page } from '@playwright/test';
import type { BrowserSessionView } from '@multi-agent-ops/shared';
import { mockAuth } from './auth-fixture.js';

const accountId = '11111111-1111-4111-8111-111111111111';
const sessionId = '22222222-2222-4222-8222-222222222222';
const reply = (data: unknown, replayed = false) => ({
  data,
  meta: { requestId: 'browser-session-ui', replayed },
});
async function setup(page: Page, role: 'admin' | 'operator' = 'operator') {
  await mockAuth(page, { role });
  const account = {
    id: accountId,
    displayName: '测试抖音账号',
    platform: 'douyin',
    platformAccountId: 'MS4wLjABAAAA_profile_id_with_long_readable_test_fixture',
    registrationVersion: 3,
    authorizationStatus: 'unconfigured',
    officialPublishAvailable: false,
    manualPublishEnabled: false,
  };
  let state: BrowserSessionView = {
    accountId,
    registrationVersion: 3,
    verificationMode: 'login_only',
    sessionId: null,
    browserState: 'closed',
    loginStatus: 'unverified',
    observedAccountId: null,
    checkedAt: null,
    bindingMatches: true,
    message: '打开后请人工登录。',
    error: null,
  };
  let mismatch = false,
    dropCloseResponse = false,
    locked = false,
    reads = 0;
  const calls: { action: string; key: string; body: unknown }[] = [];
  const saved = new Map<string, BrowserSessionView>();
  await page.route('**/api/v1/account-registration', (route) =>
    route.fulfill({
      json: reply({ account, registeredBy: 'ui-member', registeredAt: '2026-11-13T03:00:00.000Z' }),
    }),
  );
  await page.route(`**/api/v1/accounts/${accountId}/browser-session{,/**}`, async (route) => {
    const request = route.request();
    if (request.method() === 'GET') {
      reads++;
      return route.fulfill({ json: reply(state) });
    }
    const action = new URL(request.url()).pathname.split('/').at(-1)!;
    const key = request.headers()['idempotency-key']!,
      body = request.postDataJSON();
    expect(request.headers()['x-csrf-token']).toBe('c'.repeat(43));
    expect(key).toMatch(/^[a-f0-9-]{36}$/);
    expect(Object.keys(body).sort()).toEqual(['expectedRegistrationVersion', 'expectedSessionId']);
    expect(body.expectedRegistrationVersion).toBe(3);
    calls.push({ action, key, body });
    if (action === 'open' && locked)
      return route.fulfill({
        status: 423,
        json: {
          error: { code: 'PUBLICATION_LOCKED', message: '账号存在未决发布，请先处理原发送。' },
        },
      });
    if (saved.has(key)) return route.fulfill({ status: 202, json: reply(saved.get(key), true) });
    if (action === 'open')
      state = { ...state, sessionId, browserState: 'open', message: '请在专用窗口人工登录。' };
    if (action === 'check')
      state = {
        ...state,
        loginStatus: mismatch ? 'awaiting_login' : 'logged_in',
        observedAccountId: null,
        checkedAt: new Date().toISOString(),
        message: mismatch ? '当前未登录，请在专用窗口登录。' : '已进入登录后的创作者工作台。',
      };
    if (action === 'close')
      state = {
        ...state,
        sessionId: null,
        browserState: 'closed',
        loginStatus: 'unverified',
        observedAccountId: null,
        checkedAt: null,
        message: '浏览器已关闭。',
      };
    saved.set(key, state);
    if (action === 'close' && dropCloseResponse) {
      dropCloseResponse = false;
      return route.abort('failed');
    }
    return route.fulfill({ status: 202, json: reply(state) });
  });
  await page.goto('/settings');
  if (role === 'admin') await page.getByRole('button', { name: '目标账号与授权' }).click();
  const panel = page.getByTestId('browser-session');
  await expect(panel.getByText('未打开', { exact: true })).toBeVisible();
  return {
    panel,
    calls,
    mismatch: () => {
      mismatch = true;
    },
    loseCloseResponse: () => {
      dropCloseResponse = true;
    },
    lock: (value: boolean) => {
      locked = value;
    },
    reads: () => reads,
  };
}

test('打开失败的原因在操作后和定时状态刷新后持续显示，成功后清除', async ({ page }) => {
  await page.clock.install();
  const { panel, calls, lock, reads } = await setup(page);
  lock(true);
  const before = reads();
  await panel.getByRole('button', { name: '打开浏览器', exact: true }).click();
  await expect.poll(() => calls.length).toBe(1);
  await expect.poll(reads).toBeGreaterThan(before);
  await expect(panel.getByText('账号存在未决发布，请先处理原发送。')).toBeVisible();
  await page.clock.fastForward(6000);
  await expect.poll(reads).toBeGreaterThan(before + 1);
  await expect(panel.getByText('账号存在未决发布，请先处理原发送。')).toBeVisible();
  lock(false);
  await panel.getByRole('button', { name: '打开浏览器', exact: true }).click();
  await expect(panel.getByText('已打开', { exact: true })).toBeVisible();
  await expect(panel.getByText('账号存在未决发布，请先处理原发送。')).toHaveCount(0);
});

test('运营可打开、核验及关闭已登记会话，不能修改账号登记', async ({ page }) => {
  const { panel, calls, mismatch } = await setup(page);
  await expect(page.getByRole('button', { name: '保存目标账号登记' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: '检查登录' })).toBeDisabled();
  await panel.getByRole('button', { name: '打开浏览器', exact: true }).click();
  await expect(panel.getByText('已打开', { exact: true })).toBeVisible();
  await expect(panel.getByText('登录状态待确认', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: '检查登录' }).click();
  await expect(panel.getByText('已登录', { exact: true })).toBeVisible();
  mismatch();
  await expect(panel.getByRole('button', { name: '检查登录' })).toBeEnabled();
  await panel.getByRole('button', { name: '检查登录' }).click();
  await expect(panel.getByText('未登录或需要验证', { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: '关闭浏览器' })).toBeEnabled();
  await panel.getByRole('button', { name: '关闭浏览器' }).click();
  await expect(panel.getByText('未打开', { exact: true })).toBeVisible();
  expect(calls.map((call) => call.action)).toEqual(['open', 'check', 'check', 'close']);
});

test('关闭响应丢失后使用原动作键重试；页面刷新读取真实会话状态', async ({ page }) => {
  const { panel, calls, loseCloseResponse } = await setup(page);
  await panel.getByRole('button', { name: '打开浏览器', exact: true }).click();
  await expect(panel.getByText('已打开', { exact: true })).toBeVisible();
  await page.reload();
  await expect(panel.getByText('已打开', { exact: true })).toBeVisible();
  loseCloseResponse();
  await panel.getByRole('button', { name: '关闭浏览器' }).click();
  await panel.getByRole('button', { name: '重试确认上次操作' }).click();
  await expect(panel.getByText('未打开', { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: '重试确认上次操作' })).toHaveCount(0);
  const closing = calls.filter((call) => call.action === 'close');
  expect(closing).toHaveLength(2);
  expect(closing[0]).toEqual(closing[1]);
});

test('管理员在账号登记区操作会话；移动端登录状态区域不溢出', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { panel } = await setup(page, 'admin');
  await expect(page.getByRole('button', { name: '保存目标账号登记' })).toBeVisible();
  await panel.getByRole('button', { name: '打开浏览器', exact: true }).click();
  await expect(panel.getByRole('button', { name: '检查登录' })).toBeEnabled();
  await panel.getByRole('button', { name: '检查登录' }).click();
  await expect(panel.getByText('已登录', { exact: true })).toBeVisible();
  const size = await panel.boundingBox();
  expect(size!.x + size!.width).toBeLessThanOrEqual(390);
  expect(
    await page.locator('main').evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
  await panel.screenshot({ path: 'test-results/browser-session-mobile.png' });
});
