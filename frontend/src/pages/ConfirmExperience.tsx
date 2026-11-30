import { useEffect, useState } from 'react';
import { ConfirmMemoryCandidateSchema, type Memory } from '@multi-agent-ops/shared';
import { Notice } from '../components.js';
import { confirmMemoryCandidate, findConfirmedExperience, getMemory } from '../memory-api.js';
import { useMemoryCommand } from '../use-memory-command.js';
import { evidenceLabel, experienceRoles } from './MemoryEvidence.js';

export function ConfirmExperience({
  candidate,
  onConfirmed,
  onBusyChange,
}: {
  candidate: Memory;
  onConfirmed: (memory: Memory) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [reason, setReason] = useState(''),
    [consent, setConsent] = useState(false);
  const [scope, setScope] = useState<'task' | 'account'>('task');
  const [roles, setRoles] = useState<Array<'content' | 'review'>>(() =>
    candidate.applicability.roles.filter(
      (value): value is 'content' | 'review' => value === 'content' || value === 'review',
    ),
  );
  const [existing, setExisting] = useState<Memory | null>(null),
    [loading, setLoading] = useState(true),
    [readError, setReadError] = useState(''),
    [reload, setReload] = useState(0),
    [validation, setValidation] = useState('');
  const command = useMemoryCommand({
    resource: `confirm:${candidate.id}`,
    schema: ConfirmMemoryCandidateSchema,
    send: (value, csrf, key) => confirmMemoryCandidate(candidate, value, csrf, key),
    onSuccess: (result) => onConfirmed(result.confirmed),
  });
  useEffect(() => {
    onBusyChange?.(command.busy);
    return () => onBusyChange?.(false);
  }, [command.busy, onBusyChange]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setReadError('');
    const existingRequest =
      candidate.confirmedExperience === undefined
        ? findConfirmedExperience(candidate, controller.signal)
        : candidate.confirmedExperience
          ? getMemory(candidate.confirmedExperience.id, controller.signal).then(
              (result) => result.data,
            )
          : Promise.resolve(null);
    void existingRequest
      .then((value) => {
        if (!controller.signal.aborted) setExisting(value);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setReadError(error instanceof Error ? error.message : '确认状态读取失败。');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [
    candidate.id,
    candidate.version,
    candidate.accountId,
    candidate.confirmedExperience?.id,
    candidate.confirmedExperience?.status,
    reload,
  ]);
  const pending = command.pending?.body;
  const evidence = candidate.provenance?.evidence ?? [];
  const locked = command.busy || !!pending;
  function confirm() {
    if (!consent) {
      setValidation('请先勾选确认声明。');
      return;
    }
    const value = ConfirmMemoryCandidateSchema.safeParse({
      expectedVersion: candidate.version,
      confirmed: true,
      reason: reason.trim(),
      evidence: evidence.map(({ kind, id, version }) => ({ kind, id, version })),
      applicability: {
        accountId: candidate.accountId,
        platform: 'douyin',
        roles,
        purposes: ['creation'],
        taskId: scope === 'task' ? candidate.sourceTaskId : null,
      },
    });
    if (!value.success) {
      setValidation('请填写确认依据并至少选择一个参考环节，证据和来源任务必须完整。');
      return;
    }
    setValidation('');
    void command.execute(value.data);
  }
  if (loading) return <p role="status">正在核对候选确认状态…</p>;
  if (readError)
    return (
      <>
        <Notice tone="danger">{readError}</Notice>
        <button onClick={() => setReload((value) => value + 1)}>重新核对确认状态</button>
      </>
    );
  if (existing && !pending)
    return (
      <div className="inset">
        <Notice>
          {existing.status === 'deleted'
            ? '该候选对应的已确认经验已删除，不能再次恢复。'
            : `该候选已生成独立的已确认经验${existing.status === 'disabled' ? '，目前已禁用' : ''}。`}
        </Notice>
        <a className="button" href={`/memories?memoryId=${encodeURIComponent(existing.id)}`}>
          查看已确认经验
        </a>
      </div>
    );
  if (!candidate.sourceTaskId || !evidence.length)
    return (
      <Notice tone="warning">
        候选缺少可核对的来源或证据，暂不能确认。请从来源任务重新保存完整候选。
      </Notice>
    );
  return (
    <form
      className="memory-form"
      onChange={() => setValidation('')}
      aria-labelledby="confirm-experience-title"
      onSubmit={(event) => {
        event.preventDefault();
        confirm();
      }}
    >
      <h3 id="confirm-experience-title">确认经验</h3>
      <p className="muted">
        确认会创建独立经验，正文与适用范围保存后固定。仅表示同意在指定范围内参考，不代表已证明有效。
      </p>
      {command.error && <Notice tone="danger">{command.error}</Notice>}
      {validation && <Notice tone="danger">{validation}</Notice>}
      <fieldset disabled={locked}>
        <div className="memory-field">
          <label htmlFor="experience-scope">适用范围</label>
          <select
            id="experience-scope"
            value={pending ? (pending.applicability.taskId === null ? 'account' : 'task') : scope}
            onChange={(event) => setScope(event.target.value as 'task' | 'account')}
          >
            <option value="task">仅来源任务</option>
            <option value="account">当前账号的任务（可跨任务参考）</option>
          </select>
        </div>
        <fieldset>
          <legend>参考环节</legend>
          {Object.entries(experienceRoles).map(([role, label]) => (
            <label className="checkbox-row" key={role}>
              <input
                type="checkbox"
                checked={(pending?.applicability.roles ?? roles).includes(
                  role as 'content' | 'review',
                )}
                onChange={(event) =>
                  setRoles((current) =>
                    event.target.checked
                      ? [...current, role as 'content' | 'review']
                      : current.filter((value) => value !== role),
                  )
                }
              />
              {label}
            </label>
          ))}
        </fieldset>
        <p className="muted">用途：创作与审核参考。平台：抖音。账号沿用候选所属账号。</p>
        <div className="memory-field">
          <label htmlFor="experience-reason">确认依据</label>
          <textarea
            id="experience-reason"
            required
            maxLength={2000}
            rows={3}
            value={pending?.reason ?? reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="说明你核对了哪些证据，以及为何同意在上述范围内参考。"
          />
        </div>
        <label className="checkbox-row">
          <input
            type="checkbox"
            required
            checked={!!pending || consent}
            onChange={(event) => setConsent(event.target.checked)}
          />
          我已核对正文、证据、不确定性和适用范围，确认可作为经验参考。
        </label>
      </fieldset>
      {pending && !command.busy && (
        <Notice tone="warning">上次确认结果尚未核实，请重试同一次确认；不会重复创建经验。</Notice>
      )}
      {pending && (
        <p className="muted">本次确认绑定：{pending.evidence.map(evidenceLabel).join('、')}。</p>
      )}
      {pending ? (
        <button
          className="primary"
          type="button"
          disabled={command.busy}
          onClick={() => {
            void command.retry();
          }}
        >
          {command.busy ? '正在确认…' : '重试确认经验'}
        </button>
      ) : (
        <button className="primary" type="submit" disabled={!consent}>
          确认经验
        </button>
      )}
    </form>
  );
}
