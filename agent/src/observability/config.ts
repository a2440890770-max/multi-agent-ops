/**
 * Langfuse 观测配置。
 *
 * 设计见 docs/design/observability-langfuse.md。这里只做两件事：
 * 1. 把环境变量解析成可校验的强类型配置，缺项/越界在启动阶段失败；
 * 2. 默认关闭：未显式开启时不读密钥、不注册 provider、不发任何请求。
 *
 * 配置里不出现 Trace 内容策略的实现细节，只保留决策结果（采集分级、审批人），
 * 真正的字段脱敏在构造 span 属性时执行，SDK mask 只做兜底。
 */

/** 可上报的内容分级：L0 密钥永不上送，L1 个人身份，L2 业务正文，L3 运营公开内容。 */
export type ObservabilityCaptureLevel = 'L1' | 'L2' | 'L3';

export type ObservabilityConfig = {
  enabled: boolean;
  publicKey: string;
  secretKey: string;
  baseUrl: string;
  projectId: string;
  environment: string;
  release: string;
  captureLevels: ObservabilityCaptureLevel[];
  captureApprovedBy: string;
  captureApprovedAt: string;
  exportWaitMs: number;
  flushAt: number;
  flushIntervalSeconds: number;
  spoolDir: string;
  spoolMaxMb: number;
  samplingRate: number;
  httpsProxy: string;
  strictStartup: boolean;
  retentionDays: number;
};

export const DEFAULT_LANGFUSE_BASE_URL = 'https://cloud.langfuse.com';
export const DEFAULT_OBSERVABILITY_ENVIRONMENT = 'development';
export const DEFAULT_EXPORT_WAIT_MS = 2_000;
export const DEFAULT_FLUSH_AT = 20;
export const DEFAULT_FLUSH_INTERVAL_SECONDS = 5;
export const DEFAULT_SPOOL_DIR = 'artifacts/observability/spool';
export const DEFAULT_SPOOL_MAX_MB = 200;
export const DEFAULT_RETENTION_DAYS = 30;

const CAPTURE_LEVELS: readonly ObservabilityCaptureLevel[] = ['L1', 'L2', 'L3'];

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

function isTruthy(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
}

function readText(env: NodeJS.ProcessEnv, key: string): string {
  return env[key]?.trim() ?? '';
}

function readNumber(
  env: NodeJS.ProcessEnv,
  key: string,
  fallback: number,
  options: { min: number; max: number; integer?: boolean },
): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < options.min || value > options.max) {
    throw new Error(`${key} 必须是 ${options.min} 到 ${options.max} 之间的数值，当前为 ${raw}`);
  }
  if (options.integer && !Number.isInteger(value)) {
    throw new Error(`${key} 必须是整数，当前为 ${raw}`);
  }
  return value;
}

function readBaseUrl(env: NodeJS.ProcessEnv): string {
  const raw = readText(env, 'LANGFUSE_BASE_URL') || DEFAULT_LANGFUSE_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`LANGFUSE_BASE_URL 不是合法 URL：${raw}`);
  }
  const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new Error(
      `LANGFUSE_BASE_URL 必须使用 https（本地回环地址除外），当前为 ${parsed.protocol}//${parsed.host}`,
    );
  }
  if (parsed.search || parsed.hash) {
    throw new Error('LANGFUSE_BASE_URL 不能带查询参数或锚点');
  }
  return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
}

function readCaptureLevels(env: NodeJS.ProcessEnv): ObservabilityCaptureLevel[] {
  const raw = readText(env, 'LANGFUSE_CAPTURE_LEVELS');
  if (!raw) return [];
  const levels = raw
    .split(',')
    .map((level) => level.trim().toUpperCase())
    .filter((level) => level.length > 0);
  const unknown = levels.filter(
    (level) => !CAPTURE_LEVELS.includes(level as ObservabilityCaptureLevel),
  );
  if (unknown.length > 0) {
    throw new Error(
      `LANGFUSE_CAPTURE_LEVELS 只接受 L1/L2/L3（L0 密钥永不上送），无法识别：${unknown.join(', ')}`,
    );
  }
  return [...new Set(levels)] as ObservabilityCaptureLevel[];
}

function readApprovedAt(env: NodeJS.ProcessEnv): string {
  const raw = readText(env, 'LANGFUSE_CAPTURE_APPROVED_AT');
  if (!raw) return '';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`LANGFUSE_CAPTURE_APPROVED_AT 必须是可解析的日期，当前为 ${raw}`);
  }
  return parsed.toISOString();
}

/**
 * 读取 Langfuse 观测配置。
 *
 * 校验规则（与文档 §6/§16 一致）：
 * - 关闭时不要求密钥，但显式填写的数值仍然校验，避免带病配置悄悄生效；
 * - 开启时必须有 pk/sk，且 production 环境必须有 PROJECT_ID（链接与核对都依赖它）；
 * - 一旦声明要上报内容分级（CAPTURE_LEVELS 非空），必须有审批人和审批时间。
 */
export function readObservabilityConfig(env: NodeJS.ProcessEnv): ObservabilityConfig {
  const enabled = isTruthy(env.LANGFUSE_TRACING_ENABLED);
  const environment =
    readText(env, 'LANGFUSE_TRACING_ENVIRONMENT') || DEFAULT_OBSERVABILITY_ENVIRONMENT;
  const captureLevels = readCaptureLevels(env);
  const captureApprovedBy = readText(env, 'LANGFUSE_CAPTURE_APPROVED_BY');
  const captureApprovedAt = readApprovedAt(env);

  const config: ObservabilityConfig = {
    enabled,
    publicKey: readText(env, 'LANGFUSE_PUBLIC_KEY'),
    secretKey: readText(env, 'LANGFUSE_SECRET_KEY'),
    baseUrl: readBaseUrl(env),
    projectId: readText(env, 'LANGFUSE_PROJECT_ID'),
    environment,
    release: readText(env, 'LANGFUSE_RELEASE'),
    captureLevels,
    captureApprovedBy,
    captureApprovedAt,
    exportWaitMs: readNumber(env, 'LANGFUSE_EXPORT_WAIT_MS', DEFAULT_EXPORT_WAIT_MS, {
      min: 1,
      max: 60_000,
      integer: true,
    }),
    flushAt: readNumber(env, 'LANGFUSE_FLUSH_AT', DEFAULT_FLUSH_AT, {
      min: 1,
      max: 1_000,
      integer: true,
    }),
    flushIntervalSeconds: readNumber(
      env,
      'LANGFUSE_FLUSH_INTERVAL',
      DEFAULT_FLUSH_INTERVAL_SECONDS,
      { min: 0.1, max: 300 },
    ),
    spoolDir: readText(env, 'LANGFUSE_SPOOL_DIR') || DEFAULT_SPOOL_DIR,
    spoolMaxMb: readNumber(env, 'LANGFUSE_SPOOL_MAX_MB', DEFAULT_SPOOL_MAX_MB, {
      min: 1,
      max: 100_000,
      integer: true,
    }),
    samplingRate: readNumber(env, 'LANGFUSE_SAMPLING_RATE', 1, { min: 0, max: 1 }),
    httpsProxy: readText(env, 'LANGFUSE_HTTPS_PROXY') || readText(env, 'HTTPS_PROXY'),
    strictStartup: isTruthy(env.LANGFUSE_STRICT_STARTUP),
    retentionDays: readNumber(env, 'LANGFUSE_RETENTION_DAYS', DEFAULT_RETENTION_DAYS, {
      min: 1,
      max: 3_650,
      integer: true,
    }),
  };

  if (!enabled) return config;

  if (!config.publicKey)
    throw new Error('已开启 LANGFUSE_TRACING_ENABLED，但缺少 LANGFUSE_PUBLIC_KEY');
  if (!config.secretKey)
    throw new Error('已开启 LANGFUSE_TRACING_ENABLED，但缺少 LANGFUSE_SECRET_KEY');
  if (!/^pk-[a-z0-9-]+$/i.test(config.publicKey)) {
    throw new Error('LANGFUSE_PUBLIC_KEY 形如 pk-lf-…，请确认没有把 secret key 填进来');
  }
  if (!/^sk-[a-z0-9-]+$/i.test(config.secretKey)) {
    throw new Error('LANGFUSE_SECRET_KEY 形如 sk-lf-…，请确认没有把 public key 填进来');
  }
  if (config.environment === 'production' && !config.projectId) {
    throw new Error('production 环境必须配置 LANGFUSE_PROJECT_ID，否则无法生成可点开的 Trace 链接');
  }
  if (config.captureLevels.length > 0 && (!config.captureApprovedBy || !config.captureApprovedAt)) {
    throw new Error(
      'LANGFUSE_CAPTURE_LEVELS 非空时必须同时提供 LANGFUSE_CAPTURE_APPROVED_BY 与 LANGFUSE_CAPTURE_APPROVED_AT',
    );
  }

  return config;
}

/** 由 baseUrl、项目 ID 和 traceId 生成 Cloud 链接；与 @langfuse/client 的 getTraceUrl 保持一致。 */
export function buildTraceUrl(baseUrl: string, projectId: string, traceId: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/project/${projectId}/traces/${traceId}`;
}
