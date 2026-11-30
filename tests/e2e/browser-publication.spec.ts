import { expect, test, type Page } from '@playwright/test';
import type { BrowserPublicationView } from '@multi-agent-ops/shared';
import { makePreviewTask } from '../../frontend/src/preview.js';
import { mockAuth } from './auth-fixture.js';
const id = '9432dcfc-9beb-4c56-8ce5-400109e598a0';
async function setup(
  page: Page,
  approved = true,
  hasPlan = true,
  prior?: 'failed' | 'cancelled' | 'older-version' | 'verification_required',
) {
  await mockAuth(page);
  const detail = makePreviewTask('approved', id);
  detail.account!.platform = 'douyin';
  detail.account!.platformAccountId = 'fixture';
  detail.account!.registrationVersion = 1;
  const view: BrowserPublicationView = {
    taskId: id,
    revision: 3,
    contentVersionId: detail.currentContent!.id,
    title: '已批准标题',
    body: '原始正文\n保留换行',
    assetRevision: 1,
    assets: [
      {
        id: 'image-a',
        name: '第一页.png',
        mimeType: 'image/png',
        sha256: 'a'.repeat(64),
        bytes: 100,
        width: 64,
        height: 80,
      },
      {
        id: 'image-b',
        name: '第二页.png',
        mimeType: 'image/png',
        sha256: 'b'.repeat(64),
        bytes: 100,
        width: 64,
        height: 80,
      },
    ],
    canPrepare: true,
    canConfirmPreview: approved,
    reason: approved ? null : '当前策划或账号尚未获得有效批准，请重新审核批准。',
    canPublish: false,
    confirmation: null,
    job: null,
  };
  const commands: { key: string; path: string; body: Record<string, unknown> }[] = [];
  if (prior) {
    const publication = makePreviewTask('failed', id).currentPublication!;
    publication.id = 'operation-a';
    publication.currentDispatchId = 'dispatch-old';
    publication.contentVersionId = detail.currentContent!.id;
    publication.status = prior === 'verification_required' ? 'verification_required' : 'failed';
    publication.dispatches[0] = {
      ...publication.dispatches[0]!,
      id: 'dispatch-old',
      operationId: 'operation-a',
      channel: 'browser',
      status: publication.status,
      finishedAt: new Date().toISOString(),
    };
    detail.currentPublication = prior === 'older-version' ? null : publication;
    view.job = {
      id: 'dispatch-old',
      operationId: 'operation-a',
      state: prior === 'older-version' ? 'cancelled' : prior,
      phase: prior === 'verification_required' ? 'verify_result' : 'finished',
      message: '上次发送已停止或等待核实',
      submitIntentAt: null,
      submissionMayHaveOccurred: prior === 'verification_required',
      url: null,
      nextCheckAt: null,
      updatedAt: new Date().toISOString(),
      observations: [],
    };
    if (prior === 'verification_required') {
      view.canPrepare = false;
      view.canConfirmPreview = false;
    }
  }
  if (!hasPlan) {
    view.contentVersionId = null;
    view.title = '';
    view.body = '';
    view.assets = [];
    view.canPrepare = false;
    view.canConfirmPreview = false;
    view.reason =
      '尚未生成图文策划。可选择不提供 Research 补充资料，先生成策划，再上传用于抖音发布的成品图片；已有图片会保留。';
    detail.currentContent = null;
    detail.currentReview = null;
    detail.task.currentContentVersionId = null;
    detail.task.currentReviewCycleId = null;
  }
  let fail = false;
  const reply = (data: unknown) => ({
    data,
    meta: { requestId: 'publication-ui', replayed: false },
  });
  await page.route(`**/api/v1/accounts/${detail.account!.id}/browser-session`, (r) =>
    r.fulfill({
      json: reply({
        accountId: detail.account!.id,
        sessionId: '22222222-2222-4222-8222-222222222222',
        registrationVersion: 1,
        browserState: 'open',
        loginStatus: 'logged_in',
        verificationMode: 'login_only',
        checkedAt: new Date().toISOString(),
        observedAccountId: null,
        bindingMatches: true,
        message: '已登录',
        error: null,
      }),
    }),
  );
  await page.route(`**/api/v1/tasks/${id}{,/**}`, async (route) => {
    const r = route.request(),
      path = new URL(r.url()).pathname;
    if (r.method() === 'POST' || r.method() === 'PUT') {
      const upload = path.endsWith('/publication-assets');
      const body = upload
        ? JSON.parse(
            r
              .postDataBuffer()!
              .toString()
              .match(/name="metadata"\r\n\r\n([^\r]+)\r\n/)![1]!,
          )
        : r.postDataJSON();
      const key = r.headers()['idempotency-key']!;
      commands.push({ key, path, body });
      expect(r.headers()['x-csrf-token']).toBe('c'.repeat(43));
      if (upload) {
        expect(body.expectedRevision).toBe(view.revision);
        expect(body.contentVersionId).toBe(view.contentVersionId);
        view.assets.push({
          mimeType: 'image/png',
          sha256: 'd'.repeat(64),
          bytes: 100,
          width: 64,
          height: 80,
          id: `uploaded-${view.revision}`,
          name: '新图片.png',
        });
        view.assetRevision++;
      } else if (path.endsWith('publication-preview-confirmations')) {
        view.confirmation = {
          id: 'preview-a',
          payloadHash: 'c'.repeat(64),
          valid: true,
          confirmedAt: new Date().toISOString(),
        };
        view.canPublish = true;
      } else if (path.endsWith('publication-assets/order')) {
        view.assets = (body.assetIds as string[]).map((i) => view.assets.find((a) => a.id === i)!);
        view.assetRevision++;
        view.canPublish = false;
        if (view.confirmation) view.confirmation.valid = false;
      } else if (
        path.endsWith('/browser-publication/commands') &&
        ['confirm_published', 'confirm_not_published'].includes(String(body.action))
      ) {
        expect(body.dispatchId).toBe('dispatch-old');
        expect(body.manualConfirmed).toBe(true);
        const status = body.action === 'confirm_published' ? 'published' : 'failed';
        view.job = { ...view.job!, state: status, message: '人工核实已保存。' };
        view.canPrepare = status === 'failed';
        view.canConfirmPreview = status === 'failed';
        if (detail.currentPublication) detail.currentPublication.status = status;
      } else if (path.endsWith('/browser-publication/commands') && body.action === 'retry') {
        expect(body.dispatchId).toBe('dispatch-old');
        expect(body.manualConfirmed).toBe(true);
        expect(body.reason).toBeTruthy();
        view.canPrepare = false;
        view.canConfirmPreview = false;
        view.canPublish = false;
        view.job = {
          ...view.job!,
          id: 'dispatch-retry',
          state: 'queued',
          phase: 'preflight',
          message: '已显式授权重试。',
        };
        if (detail.currentPublication) {
          detail.currentPublication.currentDispatchId = 'dispatch-retry';
          detail.currentPublication.status = 'publishing';
          detail.currentPublication.dispatches.push({
            ...detail.currentPublication.dispatches[0]!,
            id: 'dispatch-retry',
            previousDispatchId: 'dispatch-old',
            dispatchNo: 2,
            status: 'publishing',
            finishedAt: null,
          });
        }
      } else if (path.endsWith('browser-publications')) {
        view.canPrepare = false;
        view.canConfirmPreview = false;
        view.canPublish = false;
        view.job = {
          id: 'dispatch-a',
          operationId: 'operation-a',
          state: 'processing',
          phase: 'verify_result',
          message: '平台审核中，将继续核实。',
          submitIntentAt: new Date().toISOString(),
          submissionMayHaveOccurred: false,
          url: null,
          nextCheckAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          observations: [],
        };
      }
      view.revision++;
      if (fail) {
        fail = false;
        return route.abort('failed');
      }
      return route.fulfill({ status: 202, json: reply(view) });
    }
    if (path.endsWith('/browser-publication')) return route.fulfill({ json: reply(view) });
    if (path.endsWith('/file'))
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="800"><rect width="640" height="800" fill="${path.includes('image-a') ? '#e8edff' : '#ffecd9'}"/><text x="60" y="160" font-size="42" fill="#243447">${path.includes('image-a') ? '第一页' : '第二页'}</text><text x="60" y="230" font-size="24" fill="#243447">成品图片预览</text></svg>`,
      });
    if (path === `/api/v1/tasks/${id}`) return route.fulfill({ json: reply(detail) });
    if (path.endsWith('/history'))
      return route.fulfill({
        json: reply({
          attempts: [],
          steps: [],
          clarificationAnswers: [],
          calls: [],
          budget: null,
          auditEvents: [],
        }),
      });
    if (path.endsWith('/content-versions'))
      return route.fulfill({
        json: reply({
          items: detail.currentContent ? [detail.currentContent] : [],
          nextCursor: null,
        }),
      });
    if (path.endsWith('/reviews'))
      return route.fulfill({
        json: reply({
          items: detail.currentReview ? [detail.currentReview] : [],
          nextCursor: null,
        }),
      });
    return route.fulfill({ status: 200, json: reply({ items: [], nextCursor: null }) });
  });
  await page.goto(`/tasks/${id}`);
  const panel = page.getByRole('region', { name: '抖音图文发布' });
  await expect(
    panel.getByRole('heading', { name: hasPlan ? '已批准标题' : '等待图文策划生成' }),
  ).toBeVisible();
  return {
    panel,
    view,
    commands,
    failNext: () => {
      fail = true;
    },
  };
}
for (const published of [false, true])
  test(`发布占用使预览禁用时仍可独立人工确认${published ? '已发布' : '未发布'}`, async ({
    page,
  }) => {
    const { panel, commands } = await setup(page, true, true, 'verification_required');
    await expect(
      panel.getByRole('checkbox', { name: '我已核对当前登录的抖音账号', exact: false }),
    ).toBeDisabled();
    await expect(panel.getByRole('button', { name: '确认发布预览', exact: true })).toBeDisabled();
    const result = panel.getByRole('checkbox', { name: '我已确认旧执行已停止', exact: false });
    await expect(result).toBeEnabled();
    const action = panel.getByRole('button', {
      name: published ? '确认已公开发布' : '确认明确未发布',
      exact: true,
    });
    await panel
      .getByLabel('处理说明', { exact: true })
      .fill('已在抖音核实原发送结果，原执行已停止');
    await expect(action).toBeDisabled();
    await result.check();
    if (published) {
      await expect(action).toBeDisabled();
      await panel
        .getByLabel('该条公开作品链接', { exact: true })
        .fill('https://www.douyin.com/note/123456789');
    }
    await action.click();
    await expect(panel.getByText('人工核实已保存。')).toBeVisible();
    expect(commands).toHaveLength(1);
    expect(commands[0]!.path).toContain('/browser-publication/commands');
    expect(commands[0]!.body).toMatchObject({
      dispatchId: 'dispatch-old',
      action: published ? 'confirm_published' : 'confirm_not_published',
      manualConfirmed: true,
      reason: '已在抖音核实原发送结果，原执行已停止',
    });
  });
test('确认预览不会提交；独立点击发布后展示审核中及只核实提示', async ({ page }) => {
  const { panel, commands } = await setup(page);
  const checkbox = panel.getByRole('checkbox').first();
  await expect(panel.getByRole('button', { name: '发布到抖音', exact: true })).toBeDisabled();
  await checkbox.check();
  await panel.getByRole('button', { name: '确认发布预览' }).click();
  await expect.poll(() => commands.length).toBe(1);
  await expect(panel.getByText('当前发布预览已确认；点击“发布到抖音”才会执行。')).toBeVisible();
  expect(commands[0]!.path).toContain('publication-preview-confirmations');
  await checkbox.check();
  await panel.getByRole('button', { name: '发布到抖音', exact: true }).click();
  await expect(panel.getByText('平台审核中，将继续核实。')).toBeVisible();
  expect(commands[1]!.body.authorizePublish).toBe(true);
  await expect(
    panel.getByText('本次提交可能已经发生，系统只核实结果，不会自动再次发布。'),
  ).toBeVisible();
});
test('排序使原预览失效，移动端显示不溢出；请求失败可复用原键确认', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { panel, commands, failNext } = await setup(page);
  await panel.getByRole('checkbox').first().check();
  await panel.getByRole('button', { name: '确认发布预览' }).click();
  await expect(panel.getByText('当前发布预览已确认；点击“发布到抖音”才会执行。')).toBeVisible();
  failNext();
  await panel.getByRole('button', { name: '后移' }).first().click();
  await expect(panel.getByRole('button', { name: '确认上次请求' })).toBeVisible();
  await panel.getByRole('button', { name: '确认上次请求' }).click();
  expect(commands.at(-1)!.key).toBe(commands.at(-2)!.key);
  await expect(panel.getByRole('button', { name: '发布到抖音', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await panel.screenshot({ path: 'test-results/browser-publication-mobile.png' });
});
test('批准失效后仍能点击选择图片并上传，预览和发布继续阻断', async ({ page }) => {
  const { panel, commands } = await setup(page, false);
  const input = panel.getByLabel('上传成品图片（PNG/JPEG，每张最多 20 MiB、最多 30 张）');
  await expect(input).toBeEnabled();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), input.click()]);
  await chooser.setFiles({
    name: '新图片.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l1YAAAAASUVORK5CYII=',
      'base64',
    ),
  });
  await expect(panel.getByText('3. 新图片.png · 64×80')).toBeVisible();
  await expect(panel.getByRole('checkbox').first()).toBeDisabled();
  await expect(panel.getByRole('button', { name: '确认发布预览' })).toBeDisabled();
  await expect(panel.getByRole('button', { name: '发布到抖音', exact: true })).toBeDisabled();
  expect(commands).toHaveLength(1);
  expect(commands[0]!.path).toMatch(/\/publication-assets$/);
});
test('无策划时说明两个独立步骤，不把Research补充资料当成发布图片', async ({ page }) => {
  const { panel, commands } = await setup(page, false, false);
  await expect(panel.getByText(/暂不能上传图片：尚未生成图文策划/)).toBeVisible();
  await expect(
    panel.getByRole('link', { name: '前往生成策划（可不提供补充资料）' }),
  ).toHaveAttribute('href', '#task-research-title');
  await expect(panel.locator('input[type=file]')).toHaveCount(0);
  expect(commands).toHaveLength(0);
});

test('刷新发布状态清除上次已确定失败的旧提示', async ({ page }) => {
  const { panel } = await setup(page);
  await panel.getByRole('checkbox').first().check();
  await panel.getByRole('button', { name: '确认发布预览' }).click();
  await expect(panel.getByRole('button', { name: '发布到抖音', exact: true })).toBeEnabled();
  await page.route(`**/api/v1/tasks/${id}/browser-publications`, (route) =>
    route.fulfill({
      status: 423,
      json: {
        error: { code: 'PUBLICATION_LOCKED', message: '此账号存在未完成发布，请先核实原发送。' },
        meta: { requestId: 'old-lock' },
      },
    }),
  );
  await panel.getByRole('button', { name: '发布到抖音', exact: true }).click();
  await expect(panel.getByText('此账号存在未完成发布，请先核实原发送。')).toBeVisible();
  await panel.getByRole('button', { name: '刷新发布状态' }).click();
  await expect(panel.getByText('此账号存在未完成发布，请先核实原发送。')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: '确认上次请求' })).toHaveCount(0);
});

for (const state of ['failed', 'cancelled'] as const) {
  test(`${state} 后主发布按钮重新确认预览再走原发送重试`, async ({ page }) => {
    const { panel, commands } = await setup(page, true, true, state);
    const publish = panel.getByRole('button', { name: '重新发布到抖音', exact: true });
    await expect(publish).toBeDisabled();
    await panel.getByRole('checkbox').first().check();
    await panel.getByRole('button', { name: '确认发布预览' }).click();
    await expect(publish).toBeEnabled();
    expect(commands).toHaveLength(1);
    await publish.click();
    await expect(panel.getByText('已显式授权重试。')).toBeVisible();
    expect(commands.at(-1)!.path).toMatch(/\/browser-publication\/commands$/);
    expect(commands.at(-1)!.body.action).toBe('retry');
    expect(commands.at(-1)!.body.dispatchId).toBe('dispatch-old');
    expect(commands.some((command) => command.path.endsWith('/browser-publications'))).toBe(false);
  });
}
test('新内容版本不重试旧版本的发送，仍使用首次发布入口', async ({ page }) => {
  const { panel, commands } = await setup(page, true, true, 'older-version');
  await panel.getByRole('checkbox').first().check();
  await panel.getByRole('button', { name: '确认发布预览' }).click();
  await panel.getByRole('button', { name: '发布到抖音', exact: true }).click();
  expect(commands.at(-1)!.path).toMatch(/\/browser-publications$/);
  expect(commands.at(-1)!.body.authorizePublish).toBe(true);
});
test('重试响应丢失后刷新仍复用原请求，不退回首次发布', async ({ page }) => {
  const { panel, commands, failNext } = await setup(page, true, true, 'cancelled');
  await panel.getByRole('checkbox').first().check();
  await panel.getByRole('button', { name: '确认发布预览' }).click();
  await expect(panel.getByRole('button', { name: '重新发布到抖音', exact: true })).toBeEnabled();
  failNext();
  await panel.getByRole('button', { name: '重新发布到抖音', exact: true }).click();
  await expect(panel.getByText('操作结果尚未确认，请重试确认上次操作。')).toBeVisible();
  await expect(panel.getByRole('button', { name: '确认上次请求' })).toBeVisible();
  const original = commands.at(-1)!;
  await page.reload();
  const restored = page.getByRole('region', { name: '抖音图文发布' });
  await restored.getByRole('button', { name: '确认上次请求' }).click();
  await expect(restored.getByRole('button', { name: '确认上次请求' })).toHaveCount(0);
  expect(commands.at(-1)).toEqual(original);
});
test('结果未知时主按钮不能创建新发送或重试', async ({ page }) => {
  const { panel, commands } = await setup(page, true, true, 'verification_required');
  await expect(panel.getByRole('button', { name: '发布到抖音', exact: true })).toBeDisabled();
  await expect(panel.getByRole('button', { name: '重新发布到抖音', exact: true })).toHaveCount(0);
  expect(commands).toHaveLength(0);
});
