import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  hasResearchContentSource,
  ProjectSourcePlanSchema,
  REPOSITORY_TOOLS,
  researchContentClaimIds,
  RepositoryResumeTargetSchema,
  type TaskDetail,
  type OperationBodies,
  type ResponseModels,
} from '@multi-agent-ops/shared';
import { useAuth } from '../auth.js';
import { Notice } from '../components.js';
import {
  acceptResearchGaps,
  getResearchResult,
  listResearchResults,
  researchCommand,
  validResearchAction,
  type ResearchAction,
} from '../research-api.js';
import { getTaskHistory, TaskRequestError } from '../task-api.js';

type SourcePlanBody = NonNullable<
  OperationBodies['selectProjectAndAuthorizeResearch']['sourcePlan']
>;
function sourcePlanBody(value: ReturnType<typeof ProjectSourcePlanSchema.parse>): SourcePlanBody {
  const { repositoryAnalysis, ...rest } = value;
  return {
    ...rest,
    ...(repositoryAnalysis
      ? {
          repositoryAnalysis: {
            depth: repositoryAnalysis.depth,
            ...(repositoryAnalysis.readingLimits
              ? { readingLimits: repositoryAnalysis.readingLimits }
              : {}),
          },
        }
      : {}),
  };
}
type Pending = { key: string; action: ResearchAction };
function readPending(key: string): Pending | null {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw || raw.length > 1_048_576) return null;
    const data = JSON.parse(raw) as Pending;
    return /^[a-f0-9-]{36}$/.test(data.key) && validResearchAction(data.action) ? data : null;
  } catch {
    return null;
  }
}
function clearPending(key: string) {
  try {
    sessionStorage.removeItem(key);
  } catch {
    /* Storage availability does not change an acknowledged server result. */
  }
}
const date = (value: string) => new Date(value).toLocaleString('zh-CN', { hour12: false });
function SourceLink({ url, children }: { url: string | null; children: ReactNode }) {
  try {
    if (url && ['https:', 'http:'].includes(new URL(url).protocol))
      return (
        <a href={url} target="_blank" rel="noopener noreferrer">
          {children}
        </a>
      );
  } catch {
    /* Show an inert label for unsupported sources. */
  }
  return <span>{children}</span>;
}
export function TaskResearch({
  detail,
  onChanged,
  onRetryEditorial,
  blocked = false,
}: {
  detail: TaskDetail;
  onChanged: () => void;
  onRetryEditorial: () => void;
  blocked?: boolean;
}) {
  const auth = useAuth();
  const state = detail.agentExecution?.research;
  const editorialRetryStage = detail.agentExecution?.editorialRetryStage;
  const storageKey = `ops-research:${JSON.stringify([auth.session?.member.teamId, auth.session?.member.id, detail.task.id])}`;
  const [sourceMode, setSourceMode] = useState<'readme_only' | 'provided'>('readme_only');
  const [depth, setDepth] = useState<'quick' | 'standard' | 'deep'>('standard');
  const [extraText, setExtraText] = useState('');
  const [videoLinks, setVideoLinks] = useState('');
  const [manualReadme, setManualReadme] = useState('');
  const [targetPath, setTargetPath] = useState('');
  const [targetStart, setTargetStart] = useState('1');
  const [targetEnd, setTargetEnd] = useState('40');
  const isResearchResume = detail.currentAttempt?.status === 'awaiting_research_retry';
  const target = RepositoryResumeTargetSchema.safeParse({
    path: targetPath.trim(),
    start: Number(targetStart),
    end: Number(targetEnd),
  });
  const [pending, setPending] = useState<Pending | null>(() => readPending(storageKey));
  const [busy, setBusy] = useState(false),
    working = useRef(false);
  const [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [viewAttempt, setViewAttempt] = useState('');
  const [attempts, setAttempts] = useState<ResponseModels['History']['attempts']>([]);
  const [versions, setVersions] = useState<ResponseModels['ResearchResults']>({
    items: [],
    nextCursor: null,
  });
  const [reportId, setReportId] = useState('');
  const [report, setReport] = useState<ResponseModels['ResearchResult'] | null>(null);
  const coreGaps = report?.extraction?.gaps.filter((gap) => gap.severity === 'core') ?? [];
  const analyzedReport = report?.extraction ? { ...report, extraction: report.extraction } : null;
  const canContinueWithGaps =
    analyzedReport &&
    hasResearchContentSource(analyzedReport) &&
    researchContentClaimIds(analyzedReport).length > 0;
  const decision = detail.agentExecution?.lastDecision;
  const gapsHandedOff =
    decision?.decision === 'ready_for_content' && decision.researchResultId === reportId;
  const failedSourceIds = [
    ...new Set(
      report?.warnings
        .filter((warning) => warning.code === 'SUPPLIED_MATERIAL_FAILED')
        .flatMap((warning) => warning.relatedRefs) ?? [],
    ),
  ];
  const [loading, setLoading] = useState(false),
    [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const listedAttempt = useRef<string | null>(null);
  const listedLatestResult = useRef<string | null>(null);
  const attemptId = viewAttempt || detail.task.currentAttemptId;
  useEffect(() => {
    setPending(readPending(storageKey));
  }, [storageKey]);
  useEffect(() => {
    const controller = new AbortController();
    void getTaskHistory(detail.task.id, controller.signal)
      .then((h) => setAttempts(h.attempts))
      .catch(() => {});
    return () => controller.abort();
  }, [detail.task.id, detail.task.currentAttemptId]);
  useEffect(() => {
    if (!attemptId) return;
    const controller = new AbortController();
    setLoadError('');
    void listResearchResults(detail.task.id, attemptId, controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return;
        const sameAttempt = listedAttempt.current === attemptId;
        const previousLatest = listedLatestResult.current;
        const nextLatest = value.items[0]?.id ?? '';
        listedAttempt.current = attemptId;
        listedLatestResult.current = nextLatest;
        setVersions((old) => ({
          ...value,
          items: sameAttempt
            ? [...value.items, ...old.items.filter((r) => !value.items.some((v) => v.id === r.id))]
            : value.items,
        }));
        // Follow newly completed results when viewing the latest; keep explicit history selection.
        setReportId((old) => (old && sameAttempt && old !== previousLatest ? old : nextLatest));
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted)
          setLoadError(failure instanceof Error ? failure.message : '研究历史读取失败。');
      });
    return () => controller.abort();
  }, [detail.task.id, detail.task.revision, attemptId, reload]);
  useEffect(() => {
    if (!reportId) {
      setReport(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setLoadError('');
    void getResearchResult(detail.task.id, reportId, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setReport(value);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted)
          setLoadError(failure instanceof Error ? failure.message : '正文资料读取失败。');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [detail.task.id, reportId, reload]);
  async function submit(action: Pending) {
    if (working.current || !auth.session) return;
    working.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    setPending(action);
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(action));
    } catch {
      /* Server revisions and unique constraints still fence duplicates. */
    }
    try {
      const response = await researchCommand(
        detail.task.id,
        action.action,
        auth.session.csrfToken,
        action.key,
      );
      if (response.data.task.task.id !== detail.task.id)
        throw new TaskRequestError(
          202,
          'INVALID_RESPONSE',
          '操作结果归属不匹配，请确认原动作。',
          true,
        );
      setPending(null);
      clearPending(storageKey);
      setNotice('生成任务已接受并排队。');
      setExtraText('');
      setVideoLinks('');
      setManualReadme('');
      onChanged();
    } catch (failure) {
      const issue =
        failure instanceof TaskRequestError
          ? failure
          : new TaskRequestError(0, 'UNKNOWN', '操作结果尚未确认，请使用原动作标识重试。', true);
      setError(issue.message);
      if (!issue.uncertain) {
        setPending(null);
        clearPending(storageKey);
        if ([409, 423].includes(issue.status)) onChanged();
      }
      if (issue.status === 401) void auth.refresh();
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  const disabled = busy || !!pending || blocked;
  const selected = state?.selectedProject;
  const latest =
    state?.latestResult?.id === report?.id &&
    report?.execution.attemptId === detail.task.currentAttemptId;
  const planDraft = ProjectSourcePlanSchema.safeParse({
    repositoryAnalysis: { depth },
    mode: sourceMode,
    materials:
      sourceMode === 'provided'
        ? [
            ...(extraText.trim()
              ? [
                  {
                    clientRef: 'pasted-text',
                    label: '补充文本',
                    text: extraText,
                    sourceUrl: null,
                    confirmFirstHand: false,
                  },
                ]
              : []),
            ...videoLinks
              .split(/\r?\n/)
              .map((v) => v.trim())
              .filter(Boolean)
              .map((url, index) => ({
                clientRef: `video-${index}`,
                label: `补充视频 ${index + 1}`,
                text: null,
                sourceUrl: url,
                confirmFirstHand: false,
              })),
          ]
        : [],
    readmeText: manualReadme.trim() || null,
    skipSourceIds: [],
    continueWithAvailable: false,
  });
  const resume = (
    mode = sourceMode,
    continueWithAvailable = false,
    skipSourceIds: string[] = [],
  ) => {
    const retryAnalysis = detail.execution === 'awaiting_analysis';
    const sourcePlan = retryAnalysis
      ? {
          ...(state?.retrySourcePlan?.repositoryAnalysis
            ? {
                repositoryAnalysis: sourcePlanBody({
                  mode: 'readme_only',
                  materials: [],
                  readmeText: null,
                  skipSourceIds: [],
                  continueWithAvailable: false,
                  repositoryAnalysis: state.retrySourcePlan.repositoryAnalysis,
                }).repositoryAnalysis!,
              }
            : {}),
          mode: state?.retrySourcePlan?.mode ?? 'readme_only',
          materials: [],
          readmeText: null,
          skipSourceIds: state?.retrySourcePlan?.skipSourceIds ?? [],
          continueWithAvailable: state?.retrySourcePlan?.continueWithAvailable ?? false,
        }
      : planDraft.success
        ? {
            ...sourcePlanBody(planDraft.data),
            mode,
            materials: mode === 'readme_only' ? [] : planDraft.data.materials,
            continueWithAvailable,
            skipSourceIds,
          }
        : null;
    if (!sourcePlan || !report || !latest) return;
    void submit({
      key: crypto.randomUUID(),
      action: {
        kind: 'supplement',
        body: {
          expectedRevision: detail.task.revision,
          authorizeResearch: true,
          attemptId: detail.task.currentAttemptId!,
          baseResultId: report.id,
          questionIds: report.request.questions.map((q) => q.id),
          materials: [],
          confirmExistingMaterials: [],
          officialSiteGrants: [],
          sourcePlan,
        },
      },
    });
  };
  async function continueWithGaps() {
    if (working.current || !auth.session || !report || !latest) return;
    working.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await acceptResearchGaps(
        detail.task.id,
        {
          expectedRevision: detail.task.revision,
          attemptId: detail.task.currentAttemptId!,
          resultId: report.id,
          gapIds: coreGaps.map((gap) => gap.id),
        },
        auth.session.csrfToken,
        crypto.randomUUID(),
      );
      setNotice('已接受剩余缺口，正在转入内容生成；缺口会作为补充输入，由生成阶段自然融入正文。');
      onChanged();
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : '接受缺口的结果尚未确认，请读取当前任务。',
      );
      if (failure instanceof TaskRequestError && [409, 423].includes(failure.status)) onChanged();
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="panel detail-panel" aria-labelledby="task-research-title">
      <h2 id="task-research-title">项目资料与内容生成</h2>
      <p className="muted">
        这里的补充资料可按需提供给 Research Agent。系统在读取 GitHub
        仓库时会尝试准备作者资料图，可在
        <a href="#browser-publication-title">抖音发布区</a>核对。
      </p>
      {detail.execution !== 'awaiting_analysis' &&
        (!selected ||
          state?.actions.retryResearch.allowed ||
          state?.actions.supplementResearch.allowed) && (
          <fieldset className="project-source-plan" disabled={disabled}>
            <legend>选择资料来源</legend>
            <label className="project-source-choice">
              <input
                type="radio"
                name="source-mode"
                checked={sourceMode === 'readme_only'}
                onChange={() => setSourceMode('readme_only')}
              />
              不提供补充资料：分析仓库后生成内容
            </label>
            <label className="project-source-choice">
              <input
                type="radio"
                name="source-mode"
                checked={sourceMode === 'provided'}
                onChange={() => setSourceMode('provided')}
              />
              提供资料：分析我提供的文本或视频后生成内容
            </label>
            <label>
              仓库分析深度
              <select value={depth} onChange={(e) => setDepth(e.target.value as typeof depth)}>
                <option value="quick">快速概览</option>
                <option value="standard">标准分析</option>
                <option value="deep">深入分析</option>
              </select>
            </label>
            <p className="muted">
              两种方式都会按研究问题读取仓库文档和相关源码。不会自主搜索其他站点的资料。
            </p>
            {sourceMode === 'provided' && (
              <>
                <label>
                  补充文本
                  <textarea
                    value={extraText}
                    maxLength={20000}
                    onChange={(e) => setExtraText(e.target.value)}
                  />
                </label>
                <label>
                  视频链接（每行一条，仅 B 站或小红书）
                  <textarea value={videoLinks} onChange={(e) => setVideoLinks(e.target.value)} />
                </label>
                <small>只分析语音转写文本，不分析视频画面。</small>
              </>
            )}
            <details>
              <summary>手动粘贴 README（作为补充材料）</summary>
              <label>
                README 正文
                <textarea
                  aria-label="README 正文"
                  value={manualReadme}
                  maxLength={100000}
                  onChange={(e) => setManualReadme(e.target.value)}
                />
              </label>
            </details>
            {!planDraft.success && (
              <Notice tone="danger">{planDraft.error.issues[0]?.message}</Notice>
            )}
          </fieldset>
        )}
      {error && <Notice tone="danger">{error}</Notice>}
      {notice && <Notice tone="success">{notice}</Notice>}
      {pending && (
        <Notice tone="warning">
          上次研究操作尚未确认，已保留原请求。
          <button disabled={busy} onClick={() => void submit(pending)}>
            重试确认研究操作
          </button>
        </Notice>
      )}
      {selected ? (
        <p>
          已选项目：<SourceLink url={selected.repositoryUrl}>{selected.name}</SourceLink>
          。更换项目需新建任务。
        </p>
      ) : (
        <>
          <p>选择资料方式后，选定项目开始生成。</p>
          {detail.agentExecution?.hotList?.items.map((item) => (
            <div className="inset" key={item.id}>
              <strong>{item.title}</strong>
              <p>{item.description}</p>
              <button
                disabled={
                  disabled ||
                  !planDraft.success ||
                  !state?.actions.selectProject.allowed ||
                  !detail.task.currentAttemptId
                }
                title={state?.actions.selectProject.reason ?? undefined}
                onClick={() =>
                  void submit({
                    key: crypto.randomUUID(),
                    action: {
                      kind: 'selection',
                      body: {
                        expectedRevision: detail.task.revision,
                        attemptId: detail.task.currentAttemptId!,
                        hotListSnapshotId: detail.agentExecution!.hotList!.id,
                        candidateId: item.id,
                        authorizeResearch: true,
                        ...(planDraft.success
                          ? { sourcePlan: sourcePlanBody(planDraft.data) }
                          : {}),
                      },
                    },
                  })
                }
              >
                选定并开始生成 {item.title}
              </button>
            </div>
          ))}
          {!state?.actions.selectProject.allowed && (
            <p className="muted">{state?.actions.selectProject.reason ?? '等待可选择的榜单。'}</p>
          )}
        </>
      )}
      {selected &&
        !editorialRetryStage &&
        ['failed', 'cancelled', 'awaiting_research_retry'].includes(
          detail.currentAttempt?.status ?? '',
        ) && (
          <>
            <Notice tone="warning">
              {detail.currentAttempt?.status === 'awaiting_research_retry'
                ? '本轮研究已暂停。重新授权会创建新尝试并沿用原选题；部分报告与核心缺口仍保留在本轮。'
                : '重新执行会创建新尝试，沿用原选题和榜单；旧资料、补交资料及官网授权不自动带入，累计费用保留。'}
            </Notice>
            {isResearchResume && (
              <fieldset>
                <legend>确认新的补读目标</legend>
                <label>
                  仓库相对路径
                  <input
                    value={targetPath}
                    onChange={(event) => setTargetPath(event.target.value)}
                    placeholder="src/index.ts"
                  />
                </label>
                <label>
                  起始行
                  <input
                    type="number"
                    min="1"
                    value={targetStart}
                    onChange={(event) => setTargetStart(event.target.value)}
                  />
                </label>
                <label>
                  结束行
                  <input
                    type="number"
                    min="1"
                    value={targetEnd}
                    onChange={(event) => setTargetEnd(event.target.value)}
                  />
                </label>
                {targetPath && !target.success && <p>请输入安全的相对路径及最多 300 行的范围。</p>}
              </fieldset>
            )}
            <button
              disabled={
                disabled ||
                !state?.actions.retryResearch.allowed ||
                (isResearchResume && !target.success) ||
                (detail.currentAttempt?.status !== 'awaiting_research_retry' && !planDraft.success)
              }
              title={state?.actions.retryResearch.reason ?? undefined}
              onClick={() =>
                void submit({
                  key: crypto.randomUUID(),
                  action: {
                    kind: 'retry',
                    body: {
                      expectedRevision: detail.task.revision,
                      previousAttemptId: detail.task.currentAttemptId!,
                      reason:
                        detail.currentAttempt?.status === 'awaiting_research_retry'
                          ? '用户重试研究'
                          : '用户重新执行内容生成',
                      ...(planDraft.success ? { sourcePlan: sourcePlanBody(planDraft.data) } : {}),
                      ...(isResearchResume && target.success
                        ? { repositoryTarget: target.data }
                        : {}),
                      authorizeResearch: true,
                    },
                  },
                })
              }
            >
              {detail.currentAttempt?.status === 'awaiting_research_retry'
                ? '重新授权研究'
                : '重新执行内容生成'}
            </button>
          </>
        )}
      {editorialRetryStage && (
        <>
          <Notice>
            {editorialRetryStage === 'content'
              ? '继续使用已校验的研究资料，从内容生成开始。'
              : '继续使用已保存的稿件，从审核开始。'}
          </Notice>
          <button
            className="primary"
            disabled={disabled || !detail.actions.retry.allowed}
            onClick={onRetryEditorial}
          >
            {editorialRetryStage === 'content' ? '重新执行内容生成' : '重新执行审核'}
          </button>
        </>
      )}
      {state?.pendingAuthorization && <Notice>本轮资料准备与生成已排队。</Notice>}
      {detail.execution === 'awaiting_content' && (
        <Notice tone="success">正文已交接，等待信息提取；这不代表已审核或允许发布。</Notice>
      )}
      {detail.execution === 'awaiting_analysis' && (
        <Notice tone="warning">
          原文资料已保存，分析失败。无需补充资料，点击下方“重试分析”继续；已完成片段会复用。
        </Notice>
      )}
      {detail.execution === 'awaiting_research_retry' && (
        <Notice tone="warning">
          {detail.agentExecution?.lastDecision?.summary ??
            '研究仍有核心问题未完成取证。不会自动重试，可选择重新授权。'}
        </Notice>
      )}
      <h3>正文资料</h3>
      {!!attempts.length && (
        <label>
          查看执行尝试
          <select
            value={attemptId ?? ''}
            onChange={(e) => {
              setViewAttempt(e.target.value);
              setReportId('');
              setReport(null);
            }}
          >
            {attempts.map((a) => (
              <option key={a.id} value={a.id}>
                第 {a.attemptNo} 次执行
                {a.id === detail.task.currentAttemptId ? '（当前）' : '（历史）'}
              </option>
            ))}
          </select>
        </label>
      )}
      {!!versions.items.length && (
        <label>
          资料版本
          <select value={reportId} onChange={(e) => setReportId(e.target.value)}>
            {versions.items.map((r) => (
              <option value={r.id} key={r.id}>
                版本 {r.version} · {r.status === 'completed' ? '原文已保存' : '获取不完整'}
              </option>
            ))}
          </select>
        </label>
      )}
      {versions.nextCursor && (
        <button
          disabled={loading}
          onClick={async () => {
            if (!attemptId || !versions.nextCursor) return;
            try {
              const value = await listResearchResults(
                detail.task.id,
                attemptId,
                new AbortController().signal,
                versions.nextCursor,
              );
              setVersions((old) => ({
                items: [...old.items, ...value.items],
                nextCursor: value.nextCursor,
              }));
            } catch (e) {
              setLoadError(e instanceof Error ? e.message : '版本读取失败。');
            }
          }}
        >
          加载更早版本
        </button>
      )}
      {state?.latestResult && reportId && !latest && attemptId === detail.task.currentAttemptId && (
        <button onClick={() => setReportId(state.latestResult!.id)}>
          查看最新资料（切换会清空本页补查草稿）
        </button>
      )}
      {loadError && (
        <Notice tone="danger">
          {loadError}
          <button onClick={() => setReload((x) => x + 1)}>重新读取正文资料</button>
        </Notice>
      )}
      {loading && <p role="status">正在读取正文资料…</p>}
      {!reportId && !loadError && <p className="muted">尚无已采用的正文资料。</p>}
      {report && !loading && report.id === reportId && (
        <>
          <ResearchMaterialsView result={report} gapsHandedOff={gapsHandedOff} />
          {latest && state?.actions.supplementResearch.allowed && (
            <div className="inset">
              <p>
                {detail.execution === 'awaiting_analysis'
                  ? '原文已取得，重试分析会复用已完成的片段，不需要重新上传资料。'
                  : coreGaps.length
                    ? '仓库报告已生成，仍有核心研究问题未覆盖。可调整仓库分析深度后补查下方缺口。'
                    : '成功取得的资料已保存，可以重试失败项或使用补充资料继续。'}
              </p>
              <button
                disabled={
                  disabled || (detail.execution !== 'awaiting_analysis' && !planDraft.success)
                }
                onClick={() => resume()}
              >
                {detail.execution === 'awaiting_analysis'
                  ? '重试分析'
                  : coreGaps.length
                    ? '补查核心问题'
                    : '重试失败项／使用补充资料继续'}
              </button>
              {detail.execution === 'awaiting_materials' &&
                coreGaps.length > 0 &&
                canContinueWithGaps && (
                  <button disabled={disabled} onClick={() => void continueWithGaps()}>
                    接受缺口并继续（缺口由内容生成阶段补充）
                  </button>
                )}
              {detail.execution !== 'awaiting_analysis' &&
                !coreGaps.length &&
                failedSourceIds.length > 0 &&
                !report.warnings.some((w) => w.code === 'README_REQUIRED') && (
                  <>
                    <button
                      disabled={disabled || !planDraft.success}
                      onClick={() => resume('provided', true, failedSourceIds)}
                    >
                      跳过失败项，使用成功资料
                    </button>
                    <button
                      disabled={disabled || !planDraft.success}
                      onClick={() => resume('readme_only', true)}
                    >
                      仅使用仓库资料继续
                    </button>
                  </>
                )}
            </div>
          )}
          {!latest && <p className="muted">历史资料仅供回查；补查需基于当前尝试最新资料。</p>}
        </>
      )}
    </section>
  );
}

function ResearchMaterialsView({
  result,
  gapsHandedOff,
}: {
  result: ResponseModels['ResearchResult'];
  gapsHandedOff: boolean;
}) {
  const repository = new URL(result.selectedProject.repositoryUrl);
  const repositoryPath = repository.pathname.replace(/\/$/, '').toLowerCase();
  const repositorySourceIds = new Set(
    result.sources
      .filter(({ url, nature }) => {
        // Older reports store fetched repository README files as web pages.
        if (!url || nature === 'user_provided') return false;
        const source = new URL(url);
        const path = source.pathname.toLowerCase();
        return (
          (source.hostname === repository.hostname ||
            source.hostname === 'raw.githubusercontent.com') &&
          (path === repositoryPath || path.startsWith(`${repositoryPath}/`))
        );
      })
      .map(({ id }) => id),
  );
  const materials = result.materials.filter(
    ({ kind, sourceId }) => kind !== 'repository_file' && !repositorySourceIds.has(sourceId),
  );
  const toolAttempts = result.toolAttempts.filter(
    ({ toolName, sourceId }) =>
      !REPOSITORY_TOOLS.some((tool) => tool === toolName) &&
      (sourceId === null || !repositorySourceIds.has(sourceId)),
  );

  return (
    <article className="research-report" data-testid="research-materials">
      <h3>
        版本 {result.version} ·{' '}
        {result.warnings.some((w) => w.code === 'ANALYSIS_FAILED')
          ? '原文已保存，分析失败'
          : result.status === 'completed'
            ? '资料获取完成'
            : '资料获取不完整'}
      </h3>
      {result.warnings.map((warning, index) => (
        <Notice tone="warning" key={index}>
          {warning.message}
        </Notice>
      ))}
      {result.extraction?.repositoryAnalysis && (
        <section className="inset">
          <h4>仓库分析</h4>
          <p>{result.extraction.summary}</p>
          <p className="muted">
            commit：{result.extraction.repositoryAnalysis.snapshot.commit} · 实际阅读{' '}
            {result.extraction.repositoryAnalysis.readingBudget.filesRead} 个文件 /{' '}
            {result.extraction.repositoryAnalysis.readingBudget.linesReturned} 行
          </p>
          <ul>
            {result.extraction.repositoryAnalysis.findingClaimIds.map((id) => {
              const claim = result.extraction!.claims.find((c) => c.id === id)!;
              return (
                <li key={id}>
                  {claim.verificationStatus}：{claim.statement}
                </li>
              );
            })}
          </ul>
          {result.extraction.repositoryAnalysis.unknowns.map((text, i) => (
            <p key={i}>待核实：{text}</p>
          ))}
          <p className="muted">{result.extraction.repositoryAnalysis.readingBudget.coverageNote}</p>
        </section>
      )}
      {!!result.extraction?.gaps.length && (
        <section className="inset" style={{ opacity: 0.6 }}>
          <h4>{gapsHandedOff ? '研究缺口（已交由内容生成阶段补充）' : '研究缺口'}</h4>
          <p className="muted">
            {gapsHandedOff
              ? '内容生成会根据已交接的项目证据补充可支持的内容。'
              : '以下研究问题仍缺少直接证据。'}
          </p>
          {result.extraction.gaps.map((gap) => (
            <div key={gap.id}>
              <p>· {gap.claim}</p>
              <p className="muted">{gap.impact}</p>
            </div>
          ))}
        </section>
      )}
      {materials.map((material) => {
        const source = result.sources.find((s) => s.id === material.sourceId);
        const clue = ['search_snippet', 'sdk_processed'].includes(material.kind);
        return (
          <section className="inset" key={material.id}>
            <h4>
              <SourceLink url={source?.url ?? null}>
                {source?.label ?? material.sourceId}
              </SourceLink>
            </h4>
            <p className="muted">
              {clue ? '搜索或 SDK 处理线索，不是正文' : '原文资料'} · 材料版本 {material.version}
              {material.truncated ? ' · 未取得全文' : ''}
            </p>
            {material.content !== null && <div className="task-original">{material.content}</div>}
            {material.segments.map((segment) => (
              <p className="task-original" key={segment.id}>
                {segment.startSeconds}–{segment.endSeconds} 秒：{segment.text}
              </p>
            ))}
            {source?.nature === 'user_provided' && (
              <small>
                用户提供，未经外部独立核验 ·{' '}
                {material.firstHandConfirmation
                  ? `一手确认：${material.firstHandConfirmation.userId} · ${date(material.firstHandConfirmation.confirmedAt)}`
                  : '尚未确认一手性质，仅作线索。'}
              </small>
            )}
          </section>
        );
      })}
      {toolAttempts.length > 0 && (
        <details>
          <summary>本轮搜索和读取记录（{toolAttempts.length}）</summary>
          {toolAttempts.map((call) => (
            <p key={call.id}>
              {call.toolName} · {call.site ?? '来源读取'} · {call.status}
              {call.errorCode ? ` · ${call.errorCode}` : ''}
            </p>
          ))}
        </details>
      )}
    </article>
  );
}
