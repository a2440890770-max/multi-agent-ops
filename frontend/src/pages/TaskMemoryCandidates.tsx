import { useState } from 'react';
import {
  SaveMemoryCandidateSchema,
  type Memory,
  type MemoryEvidence,
  type TaskDetail,
} from '@multi-agent-ops/shared';
import { Notice } from '../components.js';
import { saveMemoryCandidate } from '../memory-api.js';
import { useMemoryCommand } from '../use-memory-command.js';
import { evidenceKey, experienceRoles } from './MemoryEvidence.js';

type EvidenceOption = { evidence: MemoryEvidence; label: string };
export function TaskMemoryCandidates({ detail }: { detail: TaskDetail }) {
  const [body, setBody] = useState(''),
    [uncertainties, setUncertainties] = useState(''),
    [reason, setReason] = useState('');
  const [roles, setRoles] = useState<Array<'content' | 'review'>>(['content', 'review']);
  const [selected, setSelected] = useState<string[]>([]);
  const [validation, setValidation] = useState('');
  const [saved, setSaved] = useState<Memory | null>(null);
  const command = useMemoryCommand({
    resource: `candidate:${detail.task.id}`,
    schema: SaveMemoryCandidateSchema,
    send: (value, csrf, key) => saveMemoryCandidate(detail.task.id, value, csrf, key),
    onSuccess: setSaved,
  });
  const evidence: EvidenceOption[] = [];
  const report = detail.agentExecution?.research?.latestResult;
  if (report)
    evidence.push({
      evidence: { kind: 'research_result', id: report.id, version: String(report.version) },
      label: `已保存研究报告 V${report.version}`,
    });
  if (detail.currentContent)
    evidence.push({
      evidence: {
        kind: 'content_version',
        id: detail.currentContent.id,
        version: String(detail.currentContent.versionNo),
      },
      label: `已保存文案 V${detail.currentContent.versionNo}`,
    });
  if (detail.currentPublication?.status === 'published')
    evidence.push({
      evidence: {
        kind: 'publication',
        id: detail.currentPublication.id,
        version: detail.currentPublication.contentVersionId,
      },
      label: '本任务已核实的发布记录',
    });
  const pending = command.pending?.body;
  const locked = command.busy || !!pending;
  const available = !!detail.account && detail.account.platform === 'douyin' && evidence.length > 0;

  function save() {
    const value = SaveMemoryCandidateSchema.safeParse({
      accountId: detail.account?.id,
      body: body.trim(),
      evidence: evidence
        .filter((value) => selected.includes(evidenceKey(value.evidence)))
        .map((value) => value.evidence),
      uncertainties: uncertainties
        .split('\n')
        .map((value) => value.trim())
        .filter(Boolean),
      roles,
      purposes: ['reflection'],
      reason: reason.trim(),
    });
    if (!value.success) {
      setValidation('请填写候选正文、至少一条不确定性和保存理由，并选择证据及参考环节。');
      return;
    }
    setValidation('');
    void command.execute(value.data);
  }
  return (
    <section className="panel detail-panel" aria-labelledby="memory-candidates-title">
      <h2 id="memory-candidates-title">保存候选经验</h2>
      <p className="muted">
        记录本任务中有证据、仍需验证的经验。候选不会进入正式检索，人工确认后才可在指定范围内参考。
      </p>
      {!detail.account && <Notice>任务尚未绑定账号，暂不能保存候选经验。</Notice>}
      {detail.account && detail.account.platform !== 'douyin' && (
        <Notice>请先将任务绑定到已登记的抖音账号。</Notice>
      )}
      {evidence.length === 0 && (
        <Notice>暂无可用证据。请先保存文案、完成研究，或核实发布结果。</Notice>
      )}
      {command.error && <Notice tone="danger">{command.error}</Notice>}
      {validation && <Notice tone="danger">{validation}</Notice>}
      {saved ? (
        <>
          <Notice tone="success">
            {saved.status === 'deleted'
              ? '本次保存对应的候选已删除，未恢复。'
              : '候选已保存，尚未进入正式检索。'}
          </Notice>
          <div className="button-row">
            <a
              className="button primary"
              href={`/memories?memoryId=${encodeURIComponent(saved.id)}`}
            >
              前往记忆管理确认经验
            </a>
            <button
              onClick={() => {
                setSaved(null);
                setBody('');
                setUncertainties('');
                setReason('');
                setSelected([]);
              }}
            >
              再保存一条候选
            </button>
          </div>
        </>
      ) : (
        <form
          className="memory-form"
          onChange={() => setValidation('')}
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <fieldset disabled={locked || !available}>
            <div className="memory-field">
              <label htmlFor="candidate-body">候选正文</label>
              <textarea
                id="candidate-body"
                required
                maxLength={10000}
                rows={4}
                value={pending?.body ?? body}
                onChange={(event) => setBody(event.target.value)}
                placeholder="例如：介绍这类项目时，先展示实际使用场景可能更清晰。"
              />
            </div>
            <fieldset>
              <legend>证据（至少选择一项）</legend>
              {evidence.map((value) => (
                <label className="checkbox-row" key={evidenceKey(value.evidence)}>
                  <input
                    type="checkbox"
                    checked={
                      pending
                        ? pending.evidence.some(
                            (item) => evidenceKey(item) === evidenceKey(value.evidence),
                          )
                        : selected.includes(evidenceKey(value.evidence))
                    }
                    onChange={(event) =>
                      setSelected((current) =>
                        event.target.checked
                          ? [...current, evidenceKey(value.evidence)]
                          : current.filter((item) => item !== evidenceKey(value.evidence)),
                      )
                    }
                  />
                  {value.label}
                </label>
              ))}
            </fieldset>
            <div className="memory-field">
              <label htmlFor="candidate-uncertainties">不确定性（每行一条）</label>
              <textarea
                id="candidate-uncertainties"
                required
                maxLength={10000}
                rows={3}
                value={pending?.uncertainties.join('\n') ?? uncertainties}
                onChange={(event) => setUncertainties(event.target.value)}
                placeholder="例如：尚未比较不同开头的效果，不能认定该方法普遍有效。"
              />
            </div>
            <fieldset>
              <legend>建议参考环节</legend>
              {Object.entries(experienceRoles).map(([role, label]) => (
                <label className="checkbox-row" key={role}>
                  <input
                    type="checkbox"
                    checked={(pending?.roles ?? roles).includes(role as 'content' | 'review')}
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
            <div className="memory-field">
              <label htmlFor="candidate-reason">保存理由</label>
              <textarea
                id="candidate-reason"
                required
                maxLength={2000}
                rows={2}
                value={pending?.reason ?? reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </div>
          </fieldset>
          {pending && !command.busy && (
            <Notice tone="warning">上次保存结果尚未确认，表单已锁定。请重试确认同一次保存。</Notice>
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
              {command.busy ? '正在保存…' : '重试保存候选'}
            </button>
          ) : (
            <button className="primary" type="submit" disabled={!available || command.busy}>
              保存候选
            </button>
          )}
        </form>
      )}
    </section>
  );
}
