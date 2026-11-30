import { useEffect, useRef, useState } from 'react';
import type { BrowserPublicationView, TaskDetail } from '@multi-agent-ops/shared';
import { Notice } from '../components.js';
import { useAuth } from '../auth.js';
import {
  publicationCommand,
  readBrowserPublication,
  uploadPublicationAsset,
} from '../browser-publication-api.js';
import { readBrowserSession } from '../browser-session-api.js';
import { BrowserSessionPanel } from './BrowserSession.js';
import { TaskRequestError } from '../task-api.js';

type Pending = { operation: string; body: Record<string, unknown>; key: string };
const labels: Record<string, string> = {
  queued: '等待执行',
  running: '正在准备发布',
  awaiting_user: '等待你处理',
  submitting: '正在提交',
  processing: '平台处理中或结果查验中',
  published: '已确认公开发布',
  failed: '明确发布失败',
  verification_required: '需要人工核实',
  cancelled: '已停止，确认未提交',
};
export function BrowserPublication({
  detail,
  onChanged,
}: {
  detail: TaskDetail;
  onChanged: () => void;
}) {
  const auth = useAuth(),
    storageKey = `browser-publication:${auth.session?.member.id}:${detail.task.id}`;
  const [view, setView] = useState<BrowserPublicationView | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [refresh, setRefresh] = useState(0);
  const [pending, setPending] = useState<Pending | null>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
    } catch {
      return null;
    }
  });
  const [confirmed, setConfirmed] = useState(false),
    [resultConfirmed, setResultConfirmed] = useState(false),
    [url, setUrl] = useState(''),
    [reason, setReason] = useState('');
  const working = useRef(false),
    fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setConfirmed(false);
  }, [view?.contentVersionId, view?.assetRevision, detail.account?.registrationVersion]);
  useEffect(() => {
    setResultConfirmed(false);
  }, [detail.task.id, view?.job?.id, detail.account?.registrationVersion]);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      if (!working.current)
        try {
          const r = await readBrowserPublication(detail.task.id, controller.signal);
          if (!controller.signal.aborted) setView(r.data);
        } catch (e) {
          if (!controller.signal.aborted)
            setError(e instanceof Error ? e.message : '发布准备读取失败。');
        }
      if (!controller.signal.aborted) timer = setTimeout(() => void load(), 3000);
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [detail.task.id, detail.task.revision, refresh]);
  async function mutate(operation: string, body: Record<string, unknown>) {
    if (working.current || !auth.session) return;
    const command = pending ?? { operation, body, key: crypto.randomUUID() };
    working.current = true;
    setBusy(true);
    setError('');
    setPending(command);
    sessionStorage.setItem(storageKey, JSON.stringify(command));
    try {
      const r = await publicationCommand(
        detail.task.id,
        command.operation,
        command.body,
        command.key,
        auth.session.csrfToken,
      );
      setView(r.data);
      setPending(null);
      sessionStorage.removeItem(storageKey);
      setConfirmed(command.operation === 'confirmPublicationPreview');
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : '请求未完成。');
      if (e instanceof TaskRequestError && !e.uncertain) {
        setPending(null);
        sessionStorage.removeItem(storageKey);
      }
    } finally {
      working.current = false;
      setBusy(false);
      setRefresh((v) => v + 1);
    }
  }
  async function upload(files: FileList | null) {
    if (!files || !view || working.current || !auth.session) return;
    working.current = true;
    setBusy(true);
    setError('');
    let current = view;
    try {
      for (const file of files) {
        current = await uploadPublicationAsset(
          detail.task.id,
          { expectedRevision: current.revision, contentVersionId: current.contentVersionId },
          file,
          crypto.randomUUID(),
          auth.session.csrfToken,
        );
        setView(current);
      }
      onChanged();
      setConfirmed(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : '上传失败。');
    } finally {
      working.current = false;
      setBusy(false);
      if (fileInput.current) fileInput.current.value = '';
      setRefresh((v) => v + 1);
    }
  }
  function order(index: number, offset: number) {
    if (!view) return;
    const ids = view.assets.map((a) => a.id);
    const other = index + offset;
    if (other < 0 || other >= ids.length) return;
    [ids[index], ids[other]] = [ids[other]!, ids[index]!];
    void mutate('orderPublicationAssets', {
      expectedRevision: view.revision,
      contentVersionId: view.contentVersionId,
      assetIds: ids,
    });
  }
  async function confirmPreview() {
    if (!view || !detail.account) return;
    try {
      const { data: session } = await readBrowserSession(detail.account.id);
      if (!session.sessionId) throw new Error('请先打开专用浏览器并检查登录。');
      await mutate('confirmPublicationPreview', {
        expectedRevision: view.revision,
        contentVersionId: view.contentVersionId,
        assetRevision: view.assetRevision,
        sessionId: session.sessionId,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法确认登录。');
    }
  }
  const job = view?.job;
  const operation = detail.currentPublication;
  const hasCurrentPublication = !!(
    view &&
    operation &&
    operation.contentVersionId === view.contentVersionId &&
    operation.accountId === detail.account?.id
  );
  const retry = !!(
    hasCurrentPublication &&
    job &&
    operation?.id === job.operationId &&
    operation.currentDispatchId === job.id &&
    ['failed', 'cancelled'].includes(job.state)
  );
  function publish() {
    if (!view?.confirmation || !view.canPublish || !confirmed || (hasCurrentPublication && !retry))
      return;
    if (retry && job) {
      void mutate('commandBrowserPublication', {
        expectedRevision: view.revision,
        dispatchId: job.id,
        action: 'retry',
        reason: reason.trim() || '用户重新确认当前预览并授权重新发送',
        manualConfirmed: true,
        url: null,
      });
    } else {
      void mutate('createBrowserPublication', {
        expectedRevision: view.revision,
        confirmationId: view.confirmation.id,
        payloadHash: view.confirmation.payloadHash,
        authorizePublish: true,
      });
    }
  }
  const control = (action: string) => {
    if (view && job)
      void mutate('commandBrowserPublication', {
        expectedRevision: view.revision,
        dispatchId: job.id,
        action,
        reason: reason.trim() || '用户在发布面板请求操作',
        manualConfirmed: ['confirm_published', 'confirm_not_published'].includes(action)
          ? resultConfirmed
          : confirmed,
        url: url.trim() || null,
      });
  };
  return (
    <section className="panel detail-panel" aria-labelledby="browser-publication-title">
      <h2 id="browser-publication-title">抖音图文发布</h2>
      <p className="muted">
        读取 GitHub
        仓库时，系统会尝试截取作者资料图。截图会显示在这里，策划生成后也可上传其他成品图片。
      </p>
      <p className="muted">
        发布新任务时，会自动结束同账号已暂停且尚未提交的旧发送；旧任务的文案、图片和历史会保留。
      </p>
      {error && <Notice tone="danger">{error}</Notice>}
      <button
        disabled={busy}
        onClick={() => {
          setError('');
          setRefresh((v) => v + 1);
        }}
      >
        刷新发布状态
      </button>
      {pending && (
        <Notice>
          上次请求结果尚未确认。
          <button disabled={busy} onClick={() => void mutate(pending.operation, pending.body)}>
            确认上次请求
          </button>
        </Notice>
      )}
      {!view ? (
        <p>正在读取发布准备…</p>
      ) : (
        <>
          {view.canPrepare && view.reason && <Notice>{view.reason}</Notice>}
          {detail.account?.platform === 'douyin' && (
            <BrowserSessionPanel account={detail.account} />
          )}
          <h3>{view.title || '等待图文策划生成'}</h3>
          <pre className="publication-frozen-copy">{view.body}</pre>
          {view.canPrepare ? (
            <label>
              上传成品图片（PNG/JPEG，每张最多 20 MiB、最多 30 张）
              <input
                ref={fileInput}
                type="file"
                accept="image/png,image/jpeg"
                multiple
                disabled={busy || !!pending}
                onChange={(e) => void upload(e.target.files)}
              />
            </label>
          ) : (
            <Notice tone="warning">
              暂不能上传图片：{view.reason ?? '当前任务状态不允许准备图片。'}
              {!view.title && (
                <p>
                  <a href="#task-research-title">前往生成策划（可不提供补充资料）</a>
                </p>
              )}
            </Notice>
          )}
          {view.canPrepare && !view.canConfirmPreview && (
            <p className="muted">
              策划已生成，可以上传、排序成品图片，无需再给 Research 上传资料。
              <a href="#manual-editor-title">前往策划审核与批准</a>，完成后即可确认发布预览。
            </p>
          )}
          <p>
            当前 {view.assets.length} 张 · 素材版本 {view.assetRevision}
            。这里的图片仅用于抖音发布，请核对是否与当前策划一致。
          </p>
          <ol className="publication-assets">
            {view.assets.map((asset, index) => (
              <li key={asset.id}>
                <img
                  src={`/api/v1/tasks/${detail.task.id}/publication-assets/${asset.id}/file`}
                  alt={`第 ${index + 1} 张：${asset.name}`}
                />
                <span>
                  {index + 1}. {asset.name} · {asset.width}×{asset.height}
                </span>
                <div className="button-row">
                  <button
                    disabled={busy || !!pending || !view.canPrepare || index === 0}
                    onClick={() => order(index, -1)}
                  >
                    前移
                  </button>
                  <button
                    disabled={
                      busy || !!pending || !view.canPrepare || index === view.assets.length - 1
                    }
                    onClick={() => order(index, 1)}
                  >
                    后移
                  </button>
                  <button
                    disabled={busy || !!pending || !view.canPrepare}
                    onClick={() =>
                      void mutate('orderPublicationAssets', {
                        expectedRevision: view.revision,
                        contentVersionId: view.contentVersionId,
                        assetIds: view.assets.filter((a) => a.id !== asset.id).map((a) => a.id),
                      })
                    }
                  >
                    移除
                  </button>
                </div>
              </li>
            ))}
          </ol>
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy || !!pending || !view.canConfirmPreview}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            我已核对当前登录的抖音账号、完整文案、成品图片及顺序；图片与批准策划一致。
          </label>
          {retry && (
            <p className="muted">
              上次发送已结束。重新确认当前预览后，可点击“重新发布到抖音”；历史记录会保留。
            </p>
          )}
          <div className="button-row">
            <button
              disabled={
                busy || !!pending || !view.canConfirmPreview || !view.assets.length || !confirmed
              }
              onClick={() => void confirmPreview()}
            >
              确认发布预览
            </button>
            <button
              className="primary"
              disabled={
                busy ||
                !!pending ||
                !view.canPublish ||
                !confirmed ||
                (hasCurrentPublication && !retry)
              }
              onClick={publish}
            >
              {retry ? '重新发布到抖音' : '发布到抖音'}
            </button>
          </div>
          {view.confirmation && (
            <Notice tone={view.confirmation.valid ? 'success' : 'warning'}>
              {view.confirmation.valid
                ? `当前发布预览已确认；点击“${retry ? '重新发布到抖音' : '发布到抖音'}”才会执行。`
                : '预览已失效，需要重新确认。'}
            </Notice>
          )}
          {job && (
            <section>
              <h3>{labels[job.state]}</h3>
              <p>{job.message}</p>
              <p className="muted">
                阶段：{job.phase} · 更新于 {new Date(job.updatedAt).toLocaleString('zh-CN')}
              </p>
              {job.url && (
                <a href={job.url} target="_blank" rel="noopener noreferrer">
                  查看该条抖音作品
                </a>
              )}
              {(job.submitIntentAt || job.submissionMayHaveOccurred) && (
                <Notice>本次提交可能已经发生，系统只核实结果，不会自动再次发布。</Notice>
              )}
              <label>
                处理说明
                <input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={1000}
                />
              </label>
              <div className="button-row">
                {['awaiting_user', 'processing', 'verification_required'].includes(job.state) && (
                  <button
                    disabled={busy || !!pending}
                    onClick={() => control(job.state === 'awaiting_user' ? 'resume' : 'check')}
                  >
                    检查并继续
                  </button>
                )}
                {[
                  'queued',
                  'running',
                  'awaiting_user',
                  'processing',
                  'verification_required',
                ].includes(job.state) && (
                  <button disabled={busy || !!pending} onClick={() => control('cancel')}>
                    停止自动操作并核实
                  </button>
                )}
              </div>
              {['awaiting_user', 'processing', 'verification_required'].includes(job.state) && (
                <>
                  <label>
                    该条公开作品链接
                    <input
                      type="url"
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                      placeholder="https://www.douyin.com/note/…"
                    />
                  </label>
                  <Notice>
                    人工核实前须确认旧执行已停止；确认成功还须核对账号、作品全部图片和文案以及公开状态。
                  </Notice>
                  <label>
                    <input
                      type="checkbox"
                      checked={resultConfirmed}
                      disabled={busy || !!pending}
                      onChange={(e) => setResultConfirmed(e.target.checked)}
                    />
                    我已确认旧执行已停止，并已人工核实这次发送的实际结果。
                  </label>
                  <div className="button-row">
                    <button
                      disabled={busy || !!pending || !resultConfirmed || !url || !reason.trim()}
                      onClick={() => control('confirm_published')}
                    >
                      确认已公开发布
                    </button>
                    <button
                      disabled={busy || !!pending || !resultConfirmed || !reason.trim()}
                      onClick={() => control('confirm_not_published')}
                    >
                      确认明确未发布
                    </button>
                  </div>
                </>
              )}
              <details>
                <summary>发布观察历史</summary>
                <ol>
                  {job.observations.map((o, i) => (
                    <li key={i}>
                      {new Date(o.at).toLocaleString('zh-CN')} · {labels[o.status] ?? o.status} ·{' '}
                      {o.message}
                    </li>
                  ))}
                </ol>
              </details>
            </section>
          )}
        </>
      )}
    </section>
  );
}
