import type { ResearchContext } from '@multi-agent-ops/shared';
import { loadResearchProcessingSkills } from './processing-skills.js';

type RuntimeContext = ResearchContext['runtimeContext'];
export type ResearchSkillMetadata = RuntimeContext['skills'][number];

export class ResearchSkillError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ResearchSkillError';
  }
}

/** Metadata is derived only from the fixed Skills actually preloaded by the host. */
export function getResearchSkillMetadata(): ResearchSkillMetadata[] {
  try {
    return loadResearchProcessingSkills().map((skill) => skill.metadata);
  } catch {
    throw new ResearchSkillError(
      'RESEARCH_SKILL_UNAVAILABLE',
      '必需的 Research Skill 无法读取，未启动研究。',
    );
  }
}

/** Runtime input must name every method actually preloaded into the child. */
export function validateResearchSkillRuntimeContext(context: RuntimeContext): void {
  const expected = getResearchSkillMetadata();
  if (JSON.stringify(context.skills) !== JSON.stringify(expected))
    throw new ResearchSkillError(
      'RESEARCH_SKILL_CONTEXT_MISMATCH',
      '研究输入声明的 Skill、版本或必需章节与实际加载内容不一致。',
    );
}
