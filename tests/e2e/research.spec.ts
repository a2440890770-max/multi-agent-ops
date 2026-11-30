import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import {
  ResearchAcceptedResultSchema,
  ResearchExtractionResultSchema,
  type TaskDetail,
  type ResponseModels,
} from '@multi-agent-ops/shared';
import { makePreviewTask } from '../../frontend/src/preview.js';
import { mockAuth } from './auth-fixture.js';

const taskId = 'research-ui';
const attemptId = '11111111-1111-4111-8111-111111111111';
const base = ResearchAcceptedResultSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../shared/tests/fixtures/research.json', import.meta.url), 'utf8'),
  ).result,
);
base.selectedProject.hotListSnapshotId = '22222222-2222-4222-8222-222222222222';
function result(version = 1): ResponseModels['ResearchResult'] {
  const value = structuredClone(base);
  value.id = `report-${version}`;
  value.execution = { ...value.execution, taskId, attemptId };
  value.version = version;
  value.parentResultId = version > 1 ? `report-${version - 1}` : null;
  value.status = 'partial';
  value.materials[0]!.truncated = true;
  return value;
}
function detail(report: ReturnType<typeof result> | null = null): TaskDetail {
  const value = makePreviewTask('draft', taskId);
  Object.assign(value.task, {
    teamId: 'ui-team',
    createdBy: 'ui-member',
    currentAttemptId: attemptId,
    currentContentVersionId: null,
    currentReviewCycleId: null,
    currentApprovalId: null,
  });
  Object.assign(value.currentAttempt!, {
    id: attemptId,
    taskId,
    executorMode: 'agent',
    simulationScenario: null,
    status: report ? 'awaiting_materials' : 'awaiting_selection',
    currentStep: 'supervisor',
    error: null,
    finishedAt: null,
  });
  value.execution = report ? 'awaiting_materials' : 'awaiting_selection';
  value.currentContent = null;
  value.currentReview = null;
  value.currentApproval = null;
  value.agentExecution = {
    executorMode: 'agent',
    hotList: {
      id: base.selectedProject.hotListSnapshotId,
      provider: 'xxapi',
      fetchedAt: value.task.createdAt,
      rankingDescription: null,
      items: [
        {
          id: base.selectedProject.candidateId,
          title: base.selectedProject.name,
          description: '候选项目',
          repositoryUrl: base.selectedProject.repositoryUrl,
        },
      ],
    },
    lastDecision: null,
    research: {
      selectedProject: report ? base.selectedProject : null,
      pendingAuthorization: null,
      latestResult: report ? { id: report.id, version: report.version } : null,
      actions: {
        selectProject: { allowed: !report, reason: null },
        retryResearch: { allowed: false, reason: '当前未失败' },
        supplementResearch: { allowed: !!report, reason: null },
      },
    },
  };
  return value;
}
async function setup(page: Page, initial: TaskDetail, reports: ReturnType<typeof result>[] = []) {
  await mockAuth(page);
  const state = { detail: initial, reports };
  const posts: { path: string; key: string; body: Record<string, unknown> }[] = [];
  let outcome: 'accepted' | 'conflict' | 'unknown' = 'accepted';
  const response = (data: unknown) => ({
    data,
    meta: { requestId: 'research-ui', replayed: false },
  });
  await page.route(`**/api/v1/tasks/${taskId}{,/**}`, async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname;
    if (req.method() === 'POST') {
      posts.push({ path, key: req.headers()['idempotency-key']!, body: req.postDataJSON() });
      expect(req.headers()['x-csrf-token']).toBe('c'.repeat(43));
      if (outcome !== 'accepted')
        return route.fulfill({
          status: outcome === 'conflict' ? 409 : 503,
          json: {
            error: {
              code: outcome === 'conflict' ? 'REVISION_CONFLICT' : 'DEPENDENCY_UNAVAILABLE',
              message: outcome === 'conflict' ? '版本已变化，请刷新后重试' : '结果尚未确认',
            },
            meta: { requestId: 'research-ui' },
          },
        });
      const body = req.postDataJSON() as { baseResultId?: string };
      if (path.endsWith('/attempt-retries'))
        return route.fulfill({ status: 202, json: response(state.detail) });
      return route.fulfill({
        status: 202,
        json: response({
          task: state.detail,
          selection: base.selectedProject,
          authorization: {
            id: 'auth-new',
            attemptId,
            mode: path.endsWith('research-supplements') ? 'supplement' : 'initial',
            baseResultId: body.baseResultId ?? null,
            consumedAt: null,
          },
          submissionId: body.baseResultId ? 'submission-new' : null,
        }),
      });
    }
    if (path.endsWith('/history'))
      return route.fulfill({
        json: response({
          attempts: [state.detail.currentAttempt],
          steps: [],
          clarificationAnswers: [],
          audit: { items: [], nextCursor: null },
        }),
      });
    if (path.endsWith('/research-results'))
      return route.fulfill({
        json: response({
          items: state.reports.map((r) => ({
            id: r.id,
            attemptId,
            version: r.version,
            parentResultId: r.parentResultId,
            status: r.status,
            materialCount: r.materials.length,
            createdAt: state.detail.task.createdAt,
          })),
          nextCursor: null,
        }),
      });
    if (path.includes('/research-results/'))
      return route.fulfill({
        json: response(state.reports.find((r) => path.endsWith(`/${r.id}`))),
      });
    if (path === `/api/v1/tasks/${taskId}`) return route.fulfill({ json: response(state.detail) });
    return route.fulfill({ json: response({ items: [], nextCursor: null }) });
  });
  await page.goto(`/tasks/${taskId}`);
  await expect(
    page.getByRole('heading', { name: '项目资料与内容生成', exact: true }),
  ).toBeVisible();
  return {
    state,
    posts,
    setOutcome: (next: typeof outcome) => {
      outcome = next;
    },
  };
}

test('选题同时授权；未知结果保留完整请求，刷新后用同一幂等键确认', async ({ page }) => {
  const h = await setup(page, detail());
  h.setOutcome('unknown');
  await page.getByRole('button', { name: `选定并开始生成 ${base.selectedProject.name}` }).click();
  await expect(page.getByRole('button', { name: '重试确认研究操作' })).toBeVisible();
  await expect(
    page.getByRole('button', { name: `选定并开始生成 ${base.selectedProject.name}` }),
  ).toBeDisabled();
  const first = structuredClone(h.posts[0]!);
  expect(first.body).toEqual({
    expectedRevision: 12,
    attemptId,
    hotListSnapshotId: base.selectedProject.hotListSnapshotId,
    candidateId: base.selectedProject.candidateId,
    authorizeResearch: true,
    sourcePlan: {
      repositoryAnalysis: { depth: 'standard' },
      mode: 'readme_only',
      materials: [],
      readmeText: null,
      skipSourceIds: [],
      continueWithAvailable: false,
    },
  });
  await page.reload();
  h.setOutcome('accepted');
  await page.getByRole('button', { name: '重试确认研究操作' }).click();
  await expect(page.getByText('生成任务已接受并排队。')).toBeVisible();
  expect(h.posts[1]).toEqual(first);
});

test('提供文本和视频仅提交明确输入，其他平台链接在发送前拒绝', async ({ page }) => {
  const h = await setup(page, detail());
  await page.getByLabel('仓库分析深度').selectOption('deep');
  await page.getByRole('radio', { name: '提供资料：分析我提供的文本或视频后生成内容' }).check();
  await page.getByLabel('补充文本', { exact: true }).fill('这是我提供的项目体验。');
  const links = page.getByLabel('视频链接（每行一条，仅 B 站或小红书）');
  await links.fill('https://www.douyin.com/video/123');
  const start = page.getByRole('button', { name: `选定并开始生成 ${base.selectedProject.name}` });
  await expect(start).toBeDisabled();
  expect(h.posts).toHaveLength(0);
  await links.fill(
    'https://www.bilibili.com/video/BV1test\nhttps://www.xiaohongshu.com/explore/fixture',
  );
  await start.click();
  await expect(page.getByText('生成任务已接受并排队。')).toBeVisible();
  expect(h.posts[0]!.body).toMatchObject({
    sourcePlan: {
      repositoryAnalysis: { depth: 'deep' },
      mode: 'provided',
      materials: [
        { text: '这是我提供的项目体验。', sourceUrl: null, confirmFirstHand: false },
        { text: null, sourceUrl: 'https://www.bilibili.com/video/BV1test' },
        { text: null, sourceUrl: 'https://www.xiaohongshu.com/explore/fixture' },
      ],
    },
  });
});

test('README 失败只提供重试和手动补交，冲突后保留草稿', async ({ page }) => {
  const first = result();
  first.warnings.push({ code: 'README_REQUIRED', message: '未取得完整 README。', relatedRefs: [] });
  const h = await setup(page, detail(first), [first]);
  await expect(page.getByRole('button', { name: '仅使用仓库资料继续' })).toHaveCount(0);
  await page.getByText('手动粘贴 README（作为补充材料）', { exact: true }).click();
  const readme = page.getByRole('textbox', { name: 'README 正文', exact: true });
  await readme.fill('我手动提供的完整 README。');
  h.setOutcome('conflict');
  await page.getByRole('button', { name: '重试失败项／使用补充资料继续' }).click();
  await expect(page.getByText('版本已变化，请刷新后重试')).toBeVisible();
  await expect(readme).toHaveValue('我手动提供的完整 README。');
  expect(h.posts[0]!.body).toMatchObject({
    baseResultId: first.id,
    sourcePlan: { readmeText: '我手动提供的完整 README。' },
    materials: [],
    officialSiteGrants: [],
  });
  await page.screenshot({ path: 'artifacts/project-sources-readme-ui.png', fullPage: true });
});

test('任务详情省去仓库文件原文和读取记录，保留用户补充资料', async ({ page }) => {
  const report = result();
  const readme = report.materials[0]!;
  const readmeSource = report.sources[0]!;
  const repositoryUrl = report.selectedProject.repositoryUrl;
  const commit = 'a'.repeat(40);
  const path = 'scripts/monitor.py';
  const repositorySourceId = 'repository-source';
  const suppliedSourceId = 'supplied-source';
  report.sources.push(
    {
      ...readmeSource,
      id: repositorySourceId,
      label: path,
      url: `${repositoryUrl}/blob/${commit}/${path}`,
    },
    {
      ...readmeSource,
      id: suppliedSourceId,
      label: '补充背景',
      url: null,
      nature: 'user_provided',
    },
  );
  report.materials.push(
    {
      ...readme,
      id: 'repository-material',
      sourceId: repositorySourceId,
      kind: 'repository_file',
      content: 'def repository_example(): pass',
      repositoryLocation: { repositoryUrl, commit, path, lineStart: 1, lineEnd: 1 },
    },
    {
      ...readme,
      id: 'supplied-material',
      sourceId: suppliedSourceId,
      kind: 'pasted_text',
      content: '用户提供的项目背景。',
    },
  );
  const search = report.toolAttempts[0]!;
  report.toolAttempts = [
    { ...search, id: 'repository-read', toolName: 'RepositoryRead', sourceId: repositorySourceId },
    { ...search, id: 'readme-fetch', toolName: 'WebFetch', sourceId: readmeSource.id },
  ];

  await setup(page, detail(report), [report]);

  const materials = page.getByTestId('research-materials');
  await expect(materials.getByText('用户提供的项目背景。')).toBeVisible();
  await expect(materials.getByText(path, { exact: false })).toHaveCount(0);
  await expect(materials.getByText('def repository_example(): pass')).toHaveCount(0);
  await expect(materials.getByText(readmeSource.label)).toHaveCount(0);
  await expect(materials.getByText(readme.content!)).toHaveCount(0);
  await expect(materials.getByText('本轮搜索和读取记录', { exact: false })).toHaveCount(0);
});

test('补充资料失败可跳过失败项，历史版本禁止继续提交', async ({ page }) => {
  const first = result();
  first.warnings.push({
    code: 'SUPPLIED_MATERIAL_FAILED',
    message: '视频下载失败。',
    relatedRefs: ['video-failed'],
  });
  const h = await setup(page, detail(first), [first]);
  await expect(page.getByTestId('research-materials')).toBeVisible();
  await page.getByRole('button', { name: '跳过失败项，使用成功资料' }).click();
  await expect(page.getByText('生成任务已接受并排队。')).toBeVisible();
  expect(h.posts[0]!.body).toMatchObject({
    sourcePlan: { mode: 'provided', continueWithAvailable: true, skipSourceIds: ['video-failed'] },
  });
  const second = result(2);
  h.state.reports = [second, first];
  h.state.detail = detail(second);
  h.state.detail.task.revision++;
  await page.reload();
  await page.getByLabel('资料版本').selectOption(first.id);
  await expect(page.getByRole('button', { name: '跳过失败项，使用成功资料' })).toHaveCount(0);
});

test('核心研究缺口展示具体原因并提供补查，隐藏无效的跳过操作', async ({ page }) => {
  const report = result();
  const analyzed = ResearchExtractionResultSchema.parse(
    JSON.parse(
      readFileSync(
        new URL('../../shared/tests/fixtures/research-extraction.json', import.meta.url),
        'utf8',
      ),
    ),
  );
  report.extraction = analyzed.extraction;
  report.warnings = [];
  const gap = {
    id: 'core-gap-ui',
    severity: 'core' as const,
    availability: 'actionable' as const,
    claim: '主调用链已验证，状态增量应用与前端工具执行路径尚未读取。',
    impact: '当前证据未完整回答该研究问题。',
    requestedMaterial: '补查尚未读取的实现。',
    questionIds: [report.extraction.questions[0]!.id],
    sectionIds: [],
  };
  report.extraction.status = 'partial';
  report.extraction.gaps = [gap];
  report.extraction.questions[0]!.status = 'partial';
  report.extraction.questions[0]!.gapIds = [gap.id];
  const h = await setup(page, detail(report), [report]);
  await expect(page.getByText(/仓库报告已生成，仍有核心研究问题未覆盖/)).toBeVisible();
  await expect(page.getByRole('heading', { name: '研究缺口', exact: true })).toBeVisible();
  await expect(page.getByText('已交由内容生成阶段补充', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /接受缺口并继续/ })).toHaveCount(0);
  await expect(page.getByText(gap.claim, { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: '跳过失败项，使用成功资料' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '仅使用仓库资料继续' })).toHaveCount(0);
  expect(h.posts).toHaveLength(0);
  await page.getByLabel('仓库分析深度').selectOption('deep');
  await page.getByRole('button', { name: '补查核心问题', exact: true }).click();
  expect(h.posts[0]!.body).toMatchObject({
    baseResultId: report.id,
    sourcePlan: { repositoryAnalysis: { depth: 'deep' }, continueWithAvailable: false },
  });

  h.state.detail.execution = 'running';
  h.state.detail.currentAttempt!.status = 'running';
  h.state.detail.agentExecution!.research!.actions.supplementResearch.allowed = false;
  h.state.detail.agentExecution!.lastDecision = {
    decision: 'ready_for_content',
    summary: '研究资料已交接。',
    basisRefs: [report.id],
    defaultsUsed: [],
    warnings: [],
    researchResultId: report.id,
    contentBrief: {
      topic: '项目介绍',
      objective: '解释项目用途',
      constraints: [],
      usableClaimIds: [report.extraction.claims[0]!.id],
      exclusions: [],
    },
  };
  await page.reload();
  await expect(
    page.getByRole('heading', { name: '研究缺口（已交由内容生成阶段补充）' }),
  ).toBeVisible();
});

for (const stage of ['content', 'review'] as const) {
  test(`从 ${stage} 失败阶段继续时不重新授权研究`, async ({ page }) => {
    const report = result();
    const failed = detail(report);
    failed.execution = 'failed';
    failed.currentAttempt!.status = 'failed';
    failed.actions.retry = { allowed: true, reason: null };
    failed.agentExecution!.editorialRetryStage = stage;
    failed.agentExecution!.research!.actions.supplementResearch.allowed = false;
    const h = await setup(page, failed, [report]);
    const name = stage === 'content' ? '重新执行内容生成' : '重新执行审核';
    await expect(page.getByRole('group', { name: '选择资料来源' })).toHaveCount(0);
    await page.getByRole('button', { name, exact: true }).click();
    await expect.poll(() => h.posts.length).toBe(1);
    expect(h.posts[0]!.path).toBe(`/api/v1/tasks/${taskId}/attempt-retries`);
    expect(h.posts[0]!.body).toMatchObject({
      previousAttemptId: attemptId,
      restartTerminated: false,
    });
  });
}

test('没有失败资料时不提供跳过失败项操作', async ({ page }) => {
  const report = result();
  report.warnings = [];
  const h = await setup(page, detail(report), [report]);
  await expect(page.getByTestId('research-materials')).toBeVisible();
  await expect(page.getByRole('button', { name: '跳过失败项，使用成功资料' })).toHaveCount(0);
  expect(h.posts).toHaveLength(0);
});

test('分析失败显示重试分析，不再要求补资料或假装资料获取失败', async ({ page }) => {
  const report = result();
  report.status = 'completed';
  report.materials[0]!.truncated = false;
  report.warnings = [
    {
      code: 'ANALYSIS_FAILED',
      message: '模型结构化输出无效（MODEL_OUTPUT_INVALID / error_max_turns），已保留 1/5 段分析。',
      relatedRefs: [],
    },
  ];
  const d = detail(report);
  d.execution = 'awaiting_analysis';
  d.currentAttempt!.status = 'awaiting_analysis';
  d.agentExecution!.research!.retrySourcePlan = {
    mode: 'provided',
    skipSourceIds: [],
    continueWithAvailable: true,
  };
  const { posts } = await setup(page, d, [report]);
  await expect(
    page.getByTestId('execution-attempt').getByText('分析失败，待重试', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: /原文已保存，分析失败/ })).toBeVisible();
  await expect(page.getByText(/MODEL_OUTPUT_INVALID/)).toBeVisible();
  await expect(
    page.getByRole('button', { name: '跳过失败项，使用成功资料', exact: true }),
  ).toHaveCount(0);
  await page.getByRole('button', { name: '重试分析', exact: true }).click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]!.body.baseResultId).toBe(report.id);
  expect(posts[0]!.body.sourcePlan).toEqual({
    mode: 'provided',
    materials: [],
    readmeText: null,
    skipSourceIds: [],
    continueWithAvailable: true,
  });
  await page.screenshot({
    path: 'artifacts/verification/research-analysis-retry.png',
    fullPage: true,
  });
});

test('新分析结果到达后跟随最新版本，手动查看历史时保留历史选择', async ({ page }) => {
  const first = result();
  first.status = 'completed';
  first.materials[0]!.truncated = false;
  first.warnings = [
    {
      code: 'ANALYSIS_FAILED',
      message: 'MODEL_OUTPUT_INVALID / error_max_turns，已保留 0/0 段分析。',
      relatedRefs: [],
    },
  ];
  const initial = detail(first);
  initial.execution = 'awaiting_analysis';
  initial.currentAttempt!.status = 'awaiting_analysis';
  const h = await setup(page, initial, [first]);
  await expect(page.getByText(/已保留 0\/0 段分析/)).toBeVisible();
  const second = result(2);
  second.status = 'completed';
  second.materials[0]!.truncated = false;
  second.warnings = [];
  h.state.reports = [second, first];
  h.state.detail = detail(second);
  h.state.detail.task.revision = initial.task.revision + 1;
  await page.getByRole('button', { name: '刷新详情', exact: true }).click();
  await expect(page.getByLabel('资料版本')).toHaveValue(second.id);
  await expect(
    page.getByRole('heading', { name: '版本 2 · 资料获取完成', exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/已保留 0\/0 段分析/)).toHaveCount(0);

  await page.getByLabel('资料版本').selectOption(first.id);
  await expect(page.getByText(/已保留 0\/0 段分析/)).toBeVisible();
  const third = result(3);
  h.state.reports = [third, second, first];
  h.state.detail = detail(third);
  h.state.detail.task.revision = initial.task.revision + 2;
  await page.getByRole('button', { name: '刷新详情', exact: true }).click();
  await expect(page.getByLabel('资料版本').locator('option')).toHaveCount(3);
  await expect(page.getByLabel('资料版本')).toHaveValue(first.id);
  await expect(page.getByRole('button', { name: /查看最新资料/ })).toBeVisible();
});
