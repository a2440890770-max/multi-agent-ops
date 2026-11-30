import type { ContentPlan } from '@multi-agent-ops/shared';

export function ContentPlanView({ plan }: { plan: ContentPlan }) {
  return (
    <div className="content-plan" data-testid="content-plan">
      <h3>{plan.title}</h3>
      <p className="muted">{plan.projectName}</p>
      <div className="task-original">{plan.body}</div>
      <a href={plan.projectLink} target="_blank" rel="noopener noreferrer">
        查看项目来源 ↗
      </a>
      {!!plan.claimRefs.length && (
        <details>
          <summary>事实、观点与推断引用</summary>
          <ul>
            {plan.claimRefs.map((ref) => (
              <li key={ref.claimId}>
                {ref.claimId} ·{' '}
                {{ fact: '事实', third_party_opinion: '第三方观点', inference: '推断' }[ref.role]}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
