import type { Memory, MemoryEvidence } from '@multi-agent-ops/shared';

export const experienceRoles = { content: '创作时参考', review: '审核时参考' } as const;
const kinds = { research_result: '研究报告', content_version: '文案', publication: '已发布记录' };
export const evidenceKey = (value: MemoryEvidence) => `${value.kind}:${value.id}:${value.version}`;
export const evidenceLabel = (value: MemoryEvidence) =>
  value.kind === 'publication' ? kinds[value.kind] : `${kinds[value.kind]} V${value.version}`;

function excerpt(snapshot: string) {
  try {
    const value = JSON.parse(snapshot);
    const text = value?.body ?? value?.report?.summary ?? value?.snapshot?.content?.body;
    return typeof text === 'string' ? text : null;
  } catch {
    return null;
  }
}

export function MemoryEvidenceDetails({
  memory,
  showUncertainties = true,
}: {
  memory: Memory;
  showUncertainties?: boolean;
}) {
  const evidence = memory.provenance?.evidence ?? [];
  return (
    <div className="memory-evidence">
      <h3>{showUncertainties ? '证据与不确定性' : '保存时的证据'}</h3>
      {evidence.length ? (
        evidence.map((value) => {
          const text = excerpt(value.snapshot);
          return (
            <div key={evidenceKey(value)} className="inset">
              <strong>{evidenceLabel(value)}</strong>
              {text && (
                <details>
                  <summary>查看保存时的证据内容</summary>
                  <p className="task-original">{text}</p>
                </details>
              )}
            </div>
          );
        })
      ) : (
        <p className="muted">暂无可核对的证据。</p>
      )}
      {showUncertainties && memory.uncertainties.length > 0 && (
        <ul>
          {memory.uncertainties.map((value, index) => (
            <li key={index}>{value}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
