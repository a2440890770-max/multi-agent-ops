import { z } from 'zod';
import {
  SupervisorLimitsSchema,
  ResearchAuthorizationPolicySchema,
  ResearchWebConfigSchema,
  assembleResearchProcessingSkill,
  RESEARCH_PROCESSING_SKILL_FILES,
  researchRolePromptVersion,
  type ResearchProcessingSkillName,
} from '@multi-agent-ops/shared';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readExecutionLimits } from './execution-config.js';
import { readExecutionPricing } from './execution-pricing.js';

export const AgentConfigurationSchema = z.strictObject({
  version: z.literal(1),
  supervisor: SupervisorLimitsSchema,
  maxSessionTokens: z.int().positive().nullable().default(null),
  pricing: z.strictObject({
    version: z.string().min(1),
    inputMicrosCnyPerMillion: z.int().nonnegative(),
    outputMicrosCnyPerMillion: z.int().nonnegative(),
  }),
  research: z
    .strictObject({
      policy: ResearchAuthorizationPolicySchema,
      webConfig: ResearchWebConfigSchema.omit({ root: true }),
      webRequestMicrosCny: z.int().nonnegative(),
      acceptedSdkRedirectLimitation: z.literal(true),
    })
    .optional(),
});
export type AgentConfiguration = z.infer<typeof AgentConfigurationSchema>;

export function readAgentConfiguration(
  env: Record<string, string | undefined>,
): AgentConfiguration {
  const pricing = readExecutionPricing(env);
  if (!pricing) throw new Error('真实执行需要版本化人民币计价，用于记录实际费用。');
  if (env.TASK_RESEARCH_ENABLED && !['true', 'false'].includes(env.TASK_RESEARCH_ENABLED))
    throw new Error('TASK_RESEARCH_ENABLED 必须为 true/false。');
  const enabled = env.TASK_RESEARCH_ENABLED === 'true';
  let research: AgentConfiguration['research'];
  if (enabled) {
    if (!env.TASK_WEB_REQUEST_MICROS_CNY?.trim() || !/^\d+$/.test(env.TASK_WEB_REQUEST_MICROS_CNY))
      throw new Error('Research 需要显式版本化网页请求计价。');
    const number = (key: string, fallback: number) =>
      env[key]?.trim() ? Number(env[key]) : fallback;
    // Source execution uses src assets; built backend and agent use matching dist assets.
    const roleInstructions = readFileSync(
      new URL(
        `../../agent/${new URL(import.meta.url).pathname.endsWith('.ts') ? 'src' : 'dist'}/agents/research/agent.md`,
        import.meta.url,
      ),
      'utf8',
    ).trim();
    if (!roleInstructions) throw new Error('Research 角色提示词 agent.md 不能为空。');
    const webConfig = ResearchWebConfigSchema.omit({ root: true }).parse({
      maxSearchCalls: number('RESEARCH_WEB_MAX_SEARCH_CALLS', 12),
      maxFetchCalls: number('RESEARCH_WEB_MAX_FETCH_CALLS', 10),
      maxSearchResults: number('RESEARCH_WEB_MAX_SEARCH_RESULTS', 10),
      timeoutMs: number('RESEARCH_WEB_TIMEOUT_MS', 60000),
      maxResponseBytes: number('RESEARCH_WEB_MAX_RESPONSE_BYTES', 10485760),
      maxTextCharacters: number('RESEARCH_WEB_MAX_TEXT_CHARACTERS', 50000),
      maxRedirects: number('RESEARCH_WEB_MAX_REDIRECTS', 5),
    });
    research = {
      policy: ResearchAuthorizationPolicySchema.parse({
        promptVersion: researchRolePromptVersion(
          createHash('sha256').update(roleInstructions).digest('hex'),
        ),
        toolPolicyVersion: 'research-dsh-v6',
        configVersion: 1,
        repositoryExecutor: 'dsh',
        skills: (['video-content-extraction'] as ResearchProcessingSkillName[]).map((name) => {
          const files = Object.fromEntries(
            RESEARCH_PROCESSING_SKILL_FILES[name].map((path) => [
              path,
              readFileSync(new URL(`../../agent/skills/${name}/${path}`, import.meta.url), 'utf8'),
            ]),
          );
          const skill = assembleResearchProcessingSkill(name, files);
          return {
            ...skill.metadata,
            contentSha256: createHash('sha256').update(skill.fingerprintInput).digest('hex'),
          };
        }),
        limits: {
          timeoutMs: 900000,
          maxSearchCalls: webConfig.maxSearchCalls,
          maxFetchCalls: webConfig.maxFetchCalls,
          maxVideoCalls: number('RESEARCH_MAX_VIDEO_CALLS', 10),
          maxOutputAttempts: 3,
          maxBudgetUsd: null,
        },
      }),
      webConfig,
      webRequestMicrosCny: Number(env.TASK_WEB_REQUEST_MICROS_CNY),
      acceptedSdkRedirectLimitation: true,
    };
  }
  return AgentConfigurationSchema.parse({
    version: 1,
    pricing,
    supervisor: {
      timeoutMs: 900_000,
      maxTurns: Number(env.AGENT_MAX_TURNS || 32),
      maxBudgetUsd: null,
      maxOutputTokens: Number(env.AGENT_MAX_OUTPUT_TOKENS || 4096),
      maxOutputAttempts: 3,
    },
    maxSessionTokens: null,
    ...(research ? { research } : {}),
  });
}

export function readAgentExecutionLimits(env: Record<string, string | undefined>) {
  return {
    ...readExecutionLimits({
      ...env,
      TASK_CALL_TIMEOUT_MS: '900000',
      TASK_STEP_TIMEOUT_MS: '900000',
      TASK_ATTEMPT_TIMEOUT_MS: '1200000',
      TASK_TECHNICAL_MAX_RETRIES: '0',
    }),
  };
}
