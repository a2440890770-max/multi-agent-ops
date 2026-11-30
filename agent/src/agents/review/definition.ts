import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk';
import { ReviewResultSchema } from '@multi-agent-ops/shared';
import { z } from 'zod';
import { buildReviewSystemPrompt } from './prompt.js';
import { loadReviewPolicySkill } from './skills.js';
import { MEMORY_QUERY_TOOL_NAME, MEMORY_QUERY_GUIDANCE } from '../../memory/query-tool.js';

export const REVIEW_AGENT_NAME = 'review';
export const REVIEW_DEFINITION_VERSION = 'review-definition-d10-v2';

export type ReviewAgentDefinition = AgentDefinition & {
  tools: (typeof MEMORY_QUERY_TOOL_NAME)[];
  model: 'inherit';
  skills: [];
  background: false;
  omitClaudeMd: true;
  maxTurns: number;
};

const optionsSchema = z.strictObject({
  maxTurns: z.int().min(1).max(100),
  memoryEnabled: z.boolean().optional(),
});

export class ReviewConfigurationError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Preloads the shared content-review Skill into the child system prompt; does not call a
 * model or grant authority. Review has no tools: structured output is produced by embedding
 * the result JSON Schema in the prompt and independently validating the returned JSON.
 */
export function prepareReviewAgentDefinition(options: {
  maxTurns: number;
  memoryEnabled?: boolean;
}) {
  const parsed = optionsSchema.safeParse(options);
  if (!parsed.success)
    throw new ReviewConfigurationError(
      'REVIEW_DEFINITION_INVALID',
      'Review 必须配置有效的轮数上限。',
    );
  const resultSchema = z.toJSONSchema(ReviewResultSchema, { target: 'draft-7' });
  const skill = loadReviewPolicySkill();
  const definition: ReviewAgentDefinition = {
    description:
      '审核 Content 生成的抖音图文策划包，输出检查项、阻断问题和修改建议；不做批准、不决定轮次。',
    prompt: `${buildReviewSystemPrompt()}\n\n宿主预加载的共享平台规范：${skill.metadata.name}，版本 ${skill.metadata.version}。正文与规则摘要均已完整提供；只用于平台风险检查，不授予额外权限，不替代事实引用和输入中的明确规则。\n<douyin-policy-skill>\n${skill.instructions}\n</douyin-policy-skill>\n\n最终结果的 JSON Schema 如下。返回单个符合该 Schema 的 JSON 对象，不加代码围栏或附加说明；执行器会独立校验。\n${JSON.stringify(resultSchema)}`,
    tools: options.memoryEnabled ? [MEMORY_QUERY_TOOL_NAME] : [],
    model: 'inherit',
    // Host preloading avoids SDK discovery and general file access.
    skills: [],
    background: false,
    omitClaudeMd: true,
    maxTurns: parsed.data.maxTurns,
  };
  if (options.memoryEnabled) definition.prompt += `\n\n${MEMORY_QUERY_GUIDANCE}`;
  return { definition, skillMetadata: { ...skill.metadata } };
}

export function createReviewAgentDefinition(options: { maxTurns: number }): ReviewAgentDefinition {
  return prepareReviewAgentDefinition(options).definition;
}
