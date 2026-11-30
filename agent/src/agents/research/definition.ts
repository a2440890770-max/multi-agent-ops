import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk';
import { ResearchCollectionOutputSchema } from '@multi-agent-ops/shared';
import { z } from 'zod';
import { ResearchToolNameSchema } from '../../tools/names.js';
import { buildResearchSystemPrompt } from './prompt.js';
import { loadResearchProcessingSkills } from './processing-skills.js';

export const RESEARCH_AGENT_NAME = 'research';
export const RESEARCH_DEFINITION_VERSION = 'research-definition-v10';

// Generic file access is a legacy adapter capability, not part of this Research definition.
const researchAgentToolSchema = ResearchToolNameSchema.exclude(['Read']);
const optionsSchema = z.strictObject({
  tools: z.array(researchAgentToolSchema),
  maxTurns: z.int().min(1).max(100),
});
export type ResearchAgentToolName = z.infer<typeof researchAgentToolSchema>;
export type ResearchAgentDefinition = AgentDefinition & {
  tools: ResearchAgentToolName[];
  model: 'inherit';
  skills: [];
  background: false;
  omitClaudeMd: true;
  maxTurns: number;
};

export class ResearchConfigurationError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Preloads the fixed Skill into the child system prompt; does not call a model or grant authority. */
export function createResearchAgentDefinition(options: {
  tools: ResearchAgentToolName[];
  maxTurns: number;
}): ResearchAgentDefinition {
  const parsed = optionsSchema.safeParse(options);
  if (!parsed.success || new Set(parsed.data.tools).size !== parsed.data.tools.length)
    throw new ResearchConfigurationError(
      'RESEARCH_DEFINITION_INVALID',
      'Research 必须显式配置唯一的受限工具集合及有效的轮数上限。',
    );

  // AgentDefinition in the pinned SDK has no outputFormat. This is guidance, not SDK
  // constrained output: the host must independently validate the returned collection manifest.
  const outputSchema = z.toJSONSchema(ResearchCollectionOutputSchema, { target: 'draft-7' });
  const processing = loadResearchProcessingSkills()
    .map(
      (s) =>
        `<research-processing-skill name="${s.metadata.name}" version="${s.metadata.version}" sha256="${s.contentSha256}">\n${s.instructions}\n</research-processing-skill>`,
    )
    .join('\n\n');
  return {
    description:
      '用户已选定 GitHub 热榜项目并授权后，对该项目执行一轮研究或明确授权的补充研究，获取并交付完整正文及来源，不生成研究报告；不选择项目、不创作发布文案、不发布。',
    prompt: `${buildResearchSystemPrompt()}\n\n${JSON.stringify({ currentStage: 'collection' })}\n\n${processing}\n\n正文登记清单的 JSON Schema（当前阶段）：\n${JSON.stringify(outputSchema)}`,
    tools: [...parsed.data.tools],
    model: 'inherit',
    // Host preloading avoids SDK discovery, Skill tools and general file access.
    skills: [],
    background: false,
    omitClaudeMd: true,
    maxTurns: parsed.data.maxTurns,
  };
}
