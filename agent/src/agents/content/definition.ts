import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk';
import { ContentResultSchema } from '@multi-agent-ops/shared';
import { z } from 'zod';
import { buildContentSystemPrompt } from './prompt.js';
import {
  createContentWritingSkillLibrary,
  loadContentSharedStandard,
  type ContentWritingSkillLibrary,
} from './skills.js';
import {
  CONTENT_LOAD_SKILL_TOOL,
  CONTENT_READ_SKILL_RESOURCE_TOOL,
  type ContentToolName,
} from './tools.js';
import { MEMORY_QUERY_TOOL_NAME } from '../../memory/query-tool.js';

export const CONTENT_AGENT_NAME = 'content';
export const CONTENT_DEFINITION_VERSION = 'content-definition-v3';
export class ContentConfigurationError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const optionsSchema = z.strictObject({
  maxTurns: z.int().min(1).max(100),
  memoryEnabled: z.boolean().optional(),
});
export type ContentAgentDefinition = AgentDefinition & {
  tools: ContentToolName[];
  model: 'inherit';
  skills: [];
  background: false;
  omitClaudeMd: true;
  maxTurns: number;
};

/** Captures formal shared text and catalog once; writing bodies are never preloaded. */
export function prepareContentAgentDefinition(
  options: { maxTurns: number; memoryEnabled?: boolean },
  library: ContentWritingSkillLibrary,
) {
  const parsed = optionsSchema.safeParse(options);
  if (!parsed.success)
    throw new ContentConfigurationError(
      'CONTENT_DEFINITION_INVALID',
      'Content 必须配置有效轮数，不能覆盖 Prompt、模型或任意工具。',
    );
  const standard = loadContentSharedStandard();
  const catalog = library.getCatalog();
  const definition: ContentAgentDefinition = {
    description:
      '按需加载写作 Skill，依据已采用研究包生成图文策划；只修订审核指出的问题，不批准、不发布。',
    prompt: `${buildContentSystemPrompt()}\n\n可按需加载的写作 Skill 目录（尚未提供正文）：\n${JSON.stringify(catalog)}\n\n宿主预加载的共享平台规范：${standard.metadata.name}，版本 ${standard.metadata.version}。包含完整正文及实际规则摘要，仅用于平台风险检查，不授予额外权限，不替代事实引用和本项目契约。\n${standard.instructions}\n\n最终输出 JSON Schema。返回单个符合该 Schema 的 JSON 对象，不加代码围栏或附加说明；执行器会独立校验：\n${JSON.stringify(z.toJSONSchema(ContentResultSchema, { target: 'draft-7' }))}`,
    tools: [
      CONTENT_LOAD_SKILL_TOOL,
      CONTENT_READ_SKILL_RESOURCE_TOOL,
      ...(parsed.data.memoryEnabled ? ([MEMORY_QUERY_TOOL_NAME] as const) : []),
    ],
    model: 'inherit',
    skills: [],
    background: false,
    omitClaudeMd: true,
    maxTurns: parsed.data.maxTurns,
  };
  return { definition, sharedStandard: standard.metadata };
}

export function createContentAgentDefinition(options: {
  maxTurns: number;
}): ContentAgentDefinition {
  // A bare definition has no memory registration; the integration supplies that binding.
  const parsed = z.strictObject({ maxTurns: z.int().min(1).max(100) }).safeParse(options);
  if (!parsed.success)
    throw new ContentConfigurationError(
      'CONTENT_DEFINITION_INVALID',
      'Content 定义只接受轮数配置。',
    );
  return prepareContentAgentDefinition(parsed.data, createContentWritingSkillLibrary()).definition;
}
