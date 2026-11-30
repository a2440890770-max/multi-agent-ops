/**
 * 一次运行的根 span。
 *
 * 每次 Supervisor 运行创建一个独立 Trace：
 * - `sessionId` 固定为业务任务 ID，这样同一任务的多次运行在 Cloud 里按会话聚合，
 *   而每次运行仍是一条可单独下钻的 Trace；
 * - 根 span 只写标识、版本和计数，任务正文、研究资料、记忆都不进这里，
 *   内容分级见 docs/design/observability-langfuse.md §16.2；
 * - 子 span 依赖 AsyncLocalStorage 上下文：`traceAgentRun` 在注册 provider 之后调用，
 *   否则父子关系会断成多条 Trace。
 */
import { context, trace } from '@opentelemetry/api';
import { propagateAttributes, startObservation } from '@langfuse/tracing';
import { buildTraceUrl, type ObservabilityConfig } from './config.js';

/** 根 span 允许写入的字段；刻意不含 input——正文不登记在 Trace 上。 */
export type RunSpanUpdate = {
  output?: unknown;
  metadata?: Record<string, unknown>;
  level?: 'DEBUG' | 'DEFAULT' | 'WARNING' | 'ERROR';
  statusMessage?: string;
};

export type RunSpanHandle = {
  /** 32 位小写十六进制，与 Cloud 链接里的 traceId 一致。 */
  readonly traceId: string;
  /** 配置了 LANGFUSE_PROJECT_ID 时生成链接，否则为 null（调用方展示为"待配置"）。 */
  readonly traceUrl: string | null;
  update(attributes: RunSpanUpdate): void;
};

export type TraceRunAttributes = {
  /** Trace 名称，也是根 span 名称，例如 agent.run / editorial.run。 */
  traceName: string;
  /** 会话聚合键，使用业务任务 ID。 */
  sessionId: string;
  tags: string[];
  version: string;
  /** 只放体积小、可枚举的标识与计数；值必须能 JSON 化。 */
  metadata: Record<string, unknown>;
};

export async function traceAgentRun<T>(
  config: ObservabilityConfig,
  attributes: TraceRunAttributes,
  fn: (run: RunSpanHandle) => Promise<T>,
): Promise<T> {
  return propagateAttributes(
    {
      traceName: attributes.traceName,
      sessionId: attributes.sessionId,
      tags: attributes.tags,
      version: attributes.version,
      environment: config.environment,
      metadata: attributes.metadata,
    },
    async () => {
      let span: ReturnType<typeof startObservation>;
      try {
        span = startObservation(
          attributes.traceName,
          { version: attributes.version, metadata: attributes.metadata },
          { asType: 'agent' },
        );
      } catch {
        // 观测层不得影响业务：建 Span 失败时退化为无 Trace 执行，metadata.trace 留空。
        return fn({ traceId: '', traceUrl: null, update: () => {} });
      }
      const traceId = span.traceId;
      const handle: RunSpanHandle = {
        traceId,
        traceUrl: config.projectId
          ? buildTraceUrl(config.baseUrl, config.projectId, traceId)
          : null,
        update: (update) => {
          span.update(update);
        },
      };
      try {
        return await context.with(trace.setSpan(context.active(), span.otelSpan), () => fn(handle));
      } finally {
        span.end();
      }
    },
  );
}
