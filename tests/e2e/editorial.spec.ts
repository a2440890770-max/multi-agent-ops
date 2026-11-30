import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import type { ContentPlan, ReviewResult, TaskDetail } from '@multi-agent-ops/shared';
import { makePreviewTask } from '../../frontend/src/preview.js';
import { mockAuth } from './auth-fixture.js';

const taskId = 'editorial-flow';
const plan = JSON.parse(
  readFileSync(new URL('../../shared/tests/fixtures/review.json', import.meta.url), 'utf8'),
).content.plan as ContentPlan;
const outcome = (pass: boolean): ReviewResult => ({
  schemaVersion: '1.0',
  outcome: pass ? 'pass' : 'changes_required',
  summary: pass ? '当前策划满足要求' : '正文有阻断',
  checks: [
    {
      id: 'check',
      label: '事实与策划',
      status: pass ? 'pass' : 'fail',
      detail: '检查已提供的内容',
    },
  ],
  blockingIssues: pass
    ? []
    : [
        {
          id: 'old-issue',
          kind: 'factual',
          message: '旧版本事实阻断',
          relatedRefs: ['claim-1'],
          suggestion: '修正正文',
        },
      ],
  suggestions: [{ id: 'suggestion', message: '可选建议，不自动修改', relatedRefs: [] }],
  scores: [],
  basisRefs: [],
});
async function setup(page: Page, blocked = false, accountChanged = false) {
  await mockAuth(page);
  const detail = makePreviewTask('ready', taskId);
  const current = detail.currentContent!;
  Object.assign(current, {
    sourceKind: 'agent',
    plan,
    body: plan.body,
    revisionRound: blocked ? 3 : 1,
    planHash: 'b'.repeat(64),
  });
  detail.currentAttempt!.executorMode = 'agent';
  detail.currentAttempt!.autoRevisionCount = blocked ? 3 : 1;
  detail.currentAttempt!.currentStep = blocked
    ? '三次修改后仍有阻断，转人工处理'
    : '审核通过，等待人工批准';
  detail.currentStep = detail.currentAttempt!.currentStep;
  detail.execution = blocked ? 'manual_required' : 'ready';
  detail.actions.review = { allowed: false, reason: '图文策划已由 Review 审核' };
  detail.actions.approve = { allowed: !blocked, reason: blocked ? '当前版本仍有阻断' : null };
  detail.actions.manual_publish_entry = { allowed: false, reason: '等待成品图片' };
  const review = detail.currentReview!;
  review.trigger = 'initial_generation';
  const last = review.records[0]!;
  const initial = {
    ...structuredClone(current),
    id: 'version-initial',
    versionNo: 1,
    revisionRound: 0,
    parentVersionId: null,
    plan: { ...plan, body: '初稿正文' },
    body: '初稿正文',
  };
  current.parentVersionId = initial.id;
  review.inputVersionId = initial.id;
  const earlier = {
    ...structuredClone(last),
    id: 'review-initial',
    contentVersionId: initial.id,
    outcome: 'changes_required' as const,
    blockingIssues: [
      { id: 'old-issue', kind: 'factual' as const, message: '旧版本事实阻断', resolved: false },
    ],
    details: outcome(false),
  };
  Object.assign(last, {
    details: outcome(!blocked),
    outcome: blocked ? 'changes_required' : 'pass',
    blockingIssues: blocked ? earlier.blockingIssues : [],
  });
  review.records = [earlier, last];
  if (accountChanged) {
    detail.approval = 'invalidated';
    detail.currentReview = null;
    detail.task.currentReviewCycleId = null;
    detail.currentApproval = {
      id: 'old-approval',
      taskId,
      accountId: detail.account!.id,
      contentVersionId: current.id,
      contentHash: current.contentHash,
      planHash: current.planHash!,
      reviewCycleId: review.id,
      status: 'invalidated',
      approvedBy: 'ui-member',
      approvedAt: current.createdAt,
      invalidatedAt: current.createdAt,
      invalidatedReason: '账号变更',
    };
    detail.actions.review = { allowed: true, reason: null };
    detail.actions.approve = { allowed: false, reason: '请按当前账号复核' };
  }
  const posts: Record<string, unknown>[] = [];
  const reply = (data: unknown) => ({
    data,
    meta: { requestId: 'offline-editorial-ui', replayed: false },
  });
  await page.route(`**/api/v1/tasks/${taskId}{,/**}`, async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (request.method() === 'POST') {
      posts.push(request.postDataJSON());
      if (path.endsWith('/reviews')) {
        expect(accountChanged).toBe(true);
        const recheckRecord = structuredClone(last);
        delete recheckRecord.details;
        detail.currentReview = {
          ...structuredClone(review),
          id: 'recheck-current',
          attemptId: null,
          trigger: 'manual_submit',
          records: [
            {
              ...recheckRecord,
              id: 'recheck-record',
              cycleId: 'recheck-current',
              checks: ['按当前账号复核'],
            },
          ],
        };
        detail.task.currentReviewCycleId = detail.currentReview.id;
        detail.actions.review = { allowed: false, reason: '已复核' };
        detail.actions.approve = { allowed: true, reason: null };
        detail.task.revision++;
        return route.fulfill({ status: 202, json: reply(detail.currentReview) });
      }
      expect(path.endsWith('/approvals')).toBe(true);
      expect(request.headers()['x-csrf-token']).toBe('c'.repeat(43));
      const approval: NonNullable<TaskDetail['currentApproval']> = {
        id: 'approved-current',
        taskId,
        contentVersionId: current.id,
        contentHash: current.contentHash,
        accountId: detail.account!.id,
        reviewCycleId: detail.currentReview!.id,
        status: 'approved',
        approvedBy: 'ui-member',
        approvedAt: current.createdAt,
        invalidatedAt: null,
        invalidatedReason: null,
      };
      detail.currentApproval = approval;
      detail.task.currentApprovalId = approval.id;
      detail.approval = 'approved';
      detail.task.revision++;
      return route.fulfill({ status: 201, json: reply({ approval, task: detail }) });
    }
    if (path.endsWith('/content-versions'))
      return route.fulfill({ json: reply({ items: [current, initial], nextCursor: null }) });
    if (path.endsWith('/reviews'))
      return route.fulfill({ json: reply({ items: [review], nextCursor: null }) });
    if (path === `/api/v1/tasks/${taskId}`) return route.fulfill({ json: reply(detail) });
    if (path.endsWith('/history'))
      return route.fulfill({
        json: reply({
          attempts: [detail.currentAttempt],
          steps: [],
          clarificationAnswers: [],
          audit: { items: [], nextCursor: null },
        }),
      });
    return route.fulfill({ json: reply({ items: [], nextCursor: null }) });
  });
  await page.goto(`/tasks/${taskId}`);
  await expect(page.getByTestId('content-plan').first()).toBeVisible();
  return { detail, posts };
}
test('策划展示标题和正文，按当前版本审核批准', async ({ page }) => {
  const { detail, posts } = await setup(page);
  await expect(page.getByTestId('content-plan').first()).toContainText(plan.title);
  await expect(page.getByTestId('content-plan').first()).toContainText(plan.body);
  await expect(page.getByText('逐页文案与画面建议', { exact: true })).toHaveCount(0);
  await expect(page.getByText('模拟产出仅用于流程验证，不代表真实研究或审核结果。')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '继续执行', exact: true })).toHaveCount(0);
  const issues = page.locator('[aria-labelledby="manual-review-title"]');
  await expect(issues).not.toContainText('旧版本事实阻断');
  await expect(issues).toContainText('非阻断建议（不自动修改）');
  await expect(page.getByTestId('review-history')).toContainText('旧版本事实阻断');
  await page.getByRole('button', { name: '查看 V1', exact: true }).click();
  await expect(page.getByTestId('content-plan').last()).toContainText('初稿正文');
  await page.screenshot({ path: 'artifacts/content-review-offline/desktop.png', fullPage: true });
  await page.getByRole('button', { name: '批准当前版本', exact: true }).click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]).toMatchObject({
    contentVersionId: detail.currentContent!.id,
    contentHash: detail.currentContent!.contentHash,
    reviewCycleId: detail.currentReview!.id,
  });
  await expect(page.getByRole('button', { name: '批准当前版本', exact: true })).toBeDisabled();
});
test('三次修改仍阻断显示转人工，移动端可读且不允许批准', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page, true);
  await expect(page.getByRole('button', { name: '批准当前版本', exact: true })).toBeDisabled();
  await expect(page.getByText('三次修改后仍有阻断，转人工处理').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'artifacts/content-review-offline/mobile.png', fullPage: true });
});
test('换号后保留完整策划，按当前账号复核再批准，无需退回纯文案编辑或Research', async ({ page }) => {
  const { detail, posts } = await setup(page, false, true);
  const editor = page.getByRole('region', { name: '图文策划审核与批准' });
  await expect(editor.getByLabel('文案内容')).toBeDisabled();
  await expect(editor.getByText(/审核覆盖策划文案/)).toBeVisible();
  await editor.getByRole('button', { name: '按当前账号复核策划' }).click();
  await expect(editor.getByRole('button', { name: '批准当前版本', exact: true })).toBeEnabled();
  await editor.getByRole('button', { name: '批准当前版本', exact: true }).click();
  await expect.poll(() => posts.length).toBe(2);
  expect(posts[0]).toMatchObject({ contentVersionId: detail.currentContent!.id });
  expect(posts[1]).toMatchObject({
    contentVersionId: detail.currentContent!.id,
    reviewCycleId: 'recheck-current',
  });
});
