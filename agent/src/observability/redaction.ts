import type { MaskFunction } from '@langfuse/otel';

/**
 * 上报前的兜底脱敏。
 *
 * 第一道防线在构造 span 属性时（只放 ID/版本/计数），这里只负责第二道：
 * 无论调用方误传了什么，密钥、Bearer 令牌、SDK 认证变量都不会以原文离开进程。
 * 命中即替换，保留可读的占位符，便于回查「当时确实传了东西」。
 */

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/oc_sk_[a-z0-9_-]{8,}/gi, '[redacted:secret-key]'],
  [/sk-[a-z0-9-]{8,}/gi, '[redacted:secret-key]'],
  [/pk-[a-z0-9-]{8,}/gi, '[redacted:public-key]'],
  [/Bearer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer [redacted]'],
  [/ANTHROPIC_AUTH_TOKEN\s*[=:]\s*\S+/gi, 'ANTHROPIC_AUTH_TOKEN=[redacted]'],
  [/ANTHROPIC_API_KEY\s*[=:]\s*\S+/gi, 'ANTHROPIC_API_KEY=[redacted]'],
  [/DEEPSEEK_API_KEY\s*[=:]\s*\S+/gi, 'DEEPSEEK_API_KEY=[redacted]'],
  [/OPENCODE_API_KEY\s*[=:]\s*\S+/gi, 'OPENCODE_API_KEY=[redacted]'],
];

const MAX_DEPTH = 6;
const MAX_ARRAY_LENGTH = 50;

export function redactText(value: string): string {
  let result = value;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

function redactValue(value: unknown, depth: number): unknown {
  if (typeof value === 'string') return redactText(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '[truncated:depth]';
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY_LENGTH).map((item) => redactValue(item, depth + 1));
    return value.length > MAX_ARRAY_LENGTH ? [...items, '[truncated:length]'] : items;
  }
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    result[key] = redactValue(item, depth + 1);
  }
  return result;
}

/** 供 LangfuseSpanProcessor 使用的深度脱敏函数。 */
export const maskSensitiveData: MaskFunction = ({ data }) => redactValue(data, 0);
