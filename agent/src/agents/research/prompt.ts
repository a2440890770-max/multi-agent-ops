import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { researchRolePromptVersion, researchSourcePromptVersion } from '@multi-agent-ops/shared';

const promptFile = new URL('./agent.md', import.meta.url);
let instructions: string;
try {
  instructions = readFileSync(promptFile, 'utf8').trim();
} catch (cause) {
  throw new Error('Research 角色提示词 agent.md 缺失或无法读取。', { cause });
}
if (!instructions) throw new Error('Research 角色提示词 agent.md 不能为空。');

// One process freezes the same role text and audit version for all Research stages.
export const RESEARCH_PROMPT_VERSION = researchRolePromptVersion(
  createHash('sha256').update(instructions).digest('hex'),
);
export const RESEARCH_SOURCE_PROMPT_VERSION = researchSourcePromptVersion(RESEARCH_PROMPT_VERSION);
export const RESEARCH_VIDEO_SKILL_NAME = 'video-content-extraction';

export function buildResearchSystemPrompt(): string {
  return instructions;
}

const README_ANALYSIS_INSTRUCTIONS =
  '仅分析宿主提供的 README 正文片段，解释项目用途、输入输出、工作流程、机制和工程取舍。每条正向结论附原文连续引文，区分文档声明与推断，未证实内容列为未知。按宿主提供的 README 分析 Schema 交付。';

export function buildResearchAnalysisPrompt(input: {
  kind: 'readme' | 'material';
  task: string;
  project: string;
  source: { label: string; nature: string };
  skillInstructions: string[];
  material: string;
}): string {
  const { kind, ...data } = input;
  return `${instructions}\n\n${JSON.stringify({ currentStage: kind === 'readme' ? 'readme_analysis' : 'material_analysis', ...data, ...(kind === 'readme' ? { readmeInstructions: README_ANALYSIS_INSTRUCTIONS } : {}) })}`;
}
