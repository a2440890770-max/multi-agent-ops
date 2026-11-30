import type { Memory } from '@multi-agent-ops/shared';
import { Notice } from '../components.js';
import {
  memoryTypes,
  memoryRoles,
  memoryPurposes,
  memoryState,
  memoryTime,
  memorySyncLabels,
  memoryCleanupLabels,
} from '../memory-presentation.js';
import { ConfirmExperience } from './ConfirmExperience.js';
import { MemoryEvidenceDetails } from './MemoryEvidence.js';
import { MemoryActions } from './MemoryActions.js';

export function MemoryDetails({
  memory,
  accountName,
  disabled,
  onConfirmed,
  onChanged,
  onBusyChange,
}: {
  memory: Memory;
  accountName: string;
  disabled: boolean;
  onConfirmed: (memory: Memory) => void;
  onChanged: (memory: Memory, action: 'active' | 'disabled' | 'delete') => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const state = memoryState(memory);
  const deleted = memory.status === 'deleted';
  return (
    <>
      <div className="memory-detail-heading">
        <span>{memoryTypes[memory.type]}</span>
        <span className={`memory-badge ${state.tone}`}>
          {state.label} · {state.hint}
        </span>
      </div>
      <section className="memory-detail-section" aria-label="正文与不确定性">
        <h3>正文与不确定性</h3>
        <p className="task-original">{memory.body ?? '正文、历史正文及记忆内来源副本已清空。'}</p>
        {!deleted &&
          (memory.uncertainties.length ? (
            <div className="memory-uncertainties">
              <h4>使用前留意</h4>
              <ul>
                {memory.uncertainties.map((text, index) => (
                  <li key={index}>{text}</li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="muted small">未记录不确定性，不代表内容已被证明有效。</p>
          ))}
      </section>
      {!deleted && (
        <>
          <section className="memory-detail-section" aria-label="适用范围">
            <h3>适用范围</h3>
            <dl className="memory-metadata">
              <dt>所属账号</dt>
              <dd>{accountName}</dd>
              <dt>任务范围</dt>
              <dd>{memory.applicability.taskId ? '仅指定任务' : '当前账号跨任务参考'}</dd>
              <dt>参考环节</dt>
              <dd>{memory.applicability.roles.map((role) => memoryRoles[role]).join('、')}</dd>
              <dt>用途</dt>
              <dd>
                {memory.applicability.purposes.map((purpose) => memoryPurposes[purpose]).join('、')}
              </dd>
            </dl>
            {memory.applicability.taskId && (
              <a href={`/tasks/${memory.applicability.taskId}`}>
                {memory.applicability.taskId === memory.sourceTaskId
                  ? (memory.sourceTaskTitle ?? '查看适用任务')
                  : '查看适用任务'}
              </a>
            )}
            {memory.type === 'candidate' && (
              <p className="muted small">
                这是候选记录的范围，尚未获得正式使用资格；确认时会明确独立经验的适用范围。
              </p>
            )}
          </section>
          <section className="memory-detail-section" aria-label="来源与证据">
            <h3>来源与证据</h3>
            {memory.sourceTaskId ? (
              <p>
                来源任务：
                <a href={`/tasks/${memory.sourceTaskId}`}>
                  {memory.sourceTaskTitle ?? '查看来源任务'}
                </a>
              </p>
            ) : (
              <p className="muted">未关联来源任务。</p>
            )}
            {memory.sourceCandidateId && (
              <p>
                <a href={`/memories?memoryId=${memory.sourceCandidateId}`}>查看源候选</a>
              </p>
            )}
            {memory.provenance?.citations.map((citation, index) => (
              <blockquote key={index}>{citation.quote}</blockquote>
            ))}
            {['candidate', 'confirmed_experience'].includes(memory.type) && (
              <MemoryEvidenceDetails memory={memory} showUncertainties={false} />
            )}
          </section>
          <section className="memory-detail-section" aria-label="确认信息">
            <h3>确认信息</h3>
            {memory.type === 'candidate' ? (
              <>
                {memory.status === 'active' ? (
                  <ConfirmExperience
                    key={`${memory.id}:${memory.version}`}
                    candidate={memory}
                    onConfirmed={onConfirmed}
                    onBusyChange={onBusyChange}
                  />
                ) : memory.confirmedExperience ? (
                  <>
                    <Notice>
                      {memory.confirmedExperience.status === 'deleted'
                        ? '该候选对应的已确认经验已删除，不能再次恢复。'
                        : `该候选已生成独立经验${memory.confirmedExperience.status === 'disabled' ? '，目前已禁用' : ''}。原候选仍保留。`}
                    </Notice>
                    <a
                      className="button"
                      href={`/memories?memoryId=${memory.confirmedExperience.id}`}
                    >
                      查看已确认经验
                    </a>
                  </>
                ) : (
                  <Notice>候选已禁用，启用后才可确认经验。</Notice>
                )}
              </>
            ) : memory.confirmedBy ? (
              <>
                <dl className="memory-metadata">
                  <dt>首次确认人</dt>
                  <dd>{memory.confirmedByName ?? '成员信息不可用'}</dd>
                  <dt>确认时间</dt>
                  <dd>{memoryTime(memory.confirmedAt)}（北京时间）</dd>
                  <dt>确认依据</dt>
                  <dd className="task-original">{memory.confirmationReason ?? '未记录'}</dd>
                </dl>
                <p className="muted small">
                  确认表示同意在指定范围内参考，不代表已证明有效。正文和适用范围保存后固定。
                </p>
              </>
            ) : (
              <p className="muted">未记录人工确认信息。</p>
            )}
          </section>
        </>
      )}
      <section className="memory-detail-section" aria-label="治理与同步">
        <h3>治理与同步</h3>
        <dl className="memory-metadata">
          <dt>治理版本</dt>
          <dd>V{memory.version}</dd>
          <dt>更新于</dt>
          <dd>{memoryTime(memory.updatedAt)}（北京时间）</dd>
          <dt>索引状态</dt>
          <dd>{memorySyncLabels[memory.syncStatus]}</dd>
        </dl>
        {memory.lastSyncError && memory.lastSyncError.code !== 'SQLITE_HISTORY_RETAINED' && (
          <Notice tone="warning">{memory.lastSyncError.message}</Notice>
        )}
        {memory.status === 'disabled' && (
          <Notice>已停止使用。索引同步状态不会改变禁用决定。</Notice>
        )}
        {deleted && (
          <Notice>
            {memoryCleanupLabels[memory.cleanupStatus ?? 'pending']}
            。原任务、独立业务记录、已派发上下文与备份按原政策保留。
          </Notice>
        )}
        {state.hint === '可检索' && (
          <p className="muted small">
            可检索表示满足当前基础状态；实际使用仍需校验任务、环节和用途，不保证每次召回。
          </p>
        )}
        <details>
          <summary>记录标识</summary>
          <p className="small task-original">{memory.id}</p>
        </details>
      </section>
      <MemoryActions
        key={memory.id}
        memory={memory}
        disabled={disabled}
        onChanged={onChanged}
        onBusyChange={onBusyChange}
      />
    </>
  );
}
