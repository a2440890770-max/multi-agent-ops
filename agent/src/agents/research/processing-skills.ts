import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  assembleResearchProcessingSkill,
  RESEARCH_PROCESSING_SKILL_FILES,
  type ResearchProcessingSkillName,
} from '@multi-agent-ops/shared';

/** Host preloading is explicit; adding a directory alone never grants tools. */
export const RESEARCH_PROCESSING_SKILLS = {
  video: { name: 'video-content-extraction', status: 'loaded', execution: 'connected' },
} as const;

export function loadResearchProcessingSkill(name: ResearchProcessingSkillName) {
  const files = Object.fromEntries(
    RESEARCH_PROCESSING_SKILL_FILES[name].map((path) => [
      path,
      readFileSync(new URL(`../../../skills/${name}/${path}`, import.meta.url), 'utf8'),
    ]),
  );
  const skill = assembleResearchProcessingSkill(name, files);
  return {
    ...skill,
    contentSha256: createHash('sha256').update(skill.fingerprintInput).digest('hex'),
  };
}

export function loadResearchProcessingSkills(names?: readonly string[]) {
  return (names ?? ['video-content-extraction'])
    .filter((name): name is ResearchProcessingSkillName => name in RESEARCH_PROCESSING_SKILL_FILES)
    .map(loadResearchProcessingSkill);
}

export function pendingResearchProcessing(kind: keyof typeof RESEARCH_PROCESSING_SKILLS) {
  const skill = RESEARCH_PROCESSING_SKILLS[kind];
  return {
    code: 'VIDEO_TRANSCRIPTION_PENDING',
    message: `${skill.name} Skill 已加载，视频尚未完成转写。`,
  };
}
