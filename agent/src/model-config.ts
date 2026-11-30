import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { createEgressEnvironment } from './egress-environment.js';

export const OPENCODE_GO_BASE_URL = 'https://opencode.ai/inference/go/anthropic';
export const OPENCODE_GO_DEFAULT_MODEL = 'deepseek-v4.1-flash';
export type ModelRole = 'primary' | 'review';
export type ModelConfig = {
  provider: 'opencode-go';
  apiKey: string;
  model: string;
  reviewModel: string;
};

const allowedModels = [OPENCODE_GO_DEFAULT_MODEL, 'deepseek-v4-pro'] as const;

function readModel(value: string | undefined, name: string): string {
  const model = value?.trim() || OPENCODE_GO_DEFAULT_MODEL;
  if (!allowedModels.includes(model as (typeof allowedModels)[number])) {
    throw new Error(`${name} 必须为 deepseek-v4.1-flash 或 deepseek-v4-pro。`);
  }
  return model;
}

/** The only supported inference route is OpenCode Go. */
export function readAgentModelConfig(env: NodeJS.ProcessEnv = process.env): ModelConfig {
  const apiKey = env.OPENCODE_API_KEY?.trim();
  if (!apiKey) throw new Error('缺少 OPENCODE_API_KEY；仅支持 OpenCode Go，尚未发起模型调用。');
  const model = readModel(env.OPENCODE_GO_MODEL, 'OPENCODE_GO_MODEL');
  const reviewModel = readModel(env.OPENCODE_GO_REVIEW_MODEL || model, 'OPENCODE_GO_REVIEW_MODEL');
  return { provider: 'opencode-go', apiKey, model, reviewModel };
}

export function modelBaseUrl(): string {
  return OPENCODE_GO_BASE_URL;
}

// Only runtime/network variables cross into the SDK child process. Provider overrides,
// old gateway headers, database credentials and unrelated API keys are not inherited.
const runtimeVariables = [
  'PATH',
  'HOME',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'SystemRoot',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_USE_ENV_PROXY',
];

export function createModelOptions(
  config: ModelConfig,
  role: ModelRole = 'primary',
  runtimeEnv: NodeJS.ProcessEnv = process.env,
): Options {
  const model = role === 'review' ? config.reviewModel : config.model;
  const baseUrl = modelBaseUrl();
  const networkEnv = createEgressEnvironment(runtimeEnv, [baseUrl]);
  const env: NodeJS.ProcessEnv = {};
  for (const name of runtimeVariables) {
    if (networkEnv[name] !== undefined) env[name] = networkEnv[name];
  }
  Object.assign(env, {
    ANTHROPIC_BASE_URL: baseUrl,
    ANTHROPIC_AUTH_TOKEN: config.apiKey,
    ANTHROPIC_MODEL: model,
    ANTHROPIC_DEFAULT_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    ANTHROPIC_DEFAULT_FABLE_MODEL: model,
    CLAUDE_CODE_SUBAGENT_MODEL: model,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    // Project policy: explicitly enable high-effort thinking in the provider request.
    // Pin both fields so CLI model capability detection cannot silently change them.
    CLAUDE_CODE_EXTRA_BODY: JSON.stringify({
      thinking: { type: 'enabled' },
      output_config: { effort: 'high' },
    }),
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: '1024',
    API_TIMEOUT_MS: '45000',
    NODE_USE_ENV_PROXY: '1',
  });
  return {
    model,
    env,
    // The built-in WebFetch asks api.anthropic.com whether a domain is safe before fetching; that
    // host is unreachable here because inference is routed to OpenCode Go. Our PreToolUse guard is
    // the authoritative egress policy, so the lookup is skipped instead of failing every fetch.
    settings: { skipWebFetchPreflight: true },
    tools: [],
    skills: [],
    settingSources: [],
    mcpServers: {},
    strictMcpConfig: true,
    plugins: [],
    permissionMode: 'dontAsk',
    persistSession: false,
    thinking: { type: 'enabled' },
    effort: 'high',
  };
}
