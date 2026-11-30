import { LangfuseSpanProcessor } from '@langfuse/otel';
import { setLangfuseTracerProvider } from '@langfuse/tracing';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { TraceIdRatioBasedSampler } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import type { ObservabilityConfig } from './config.js';
import { maskSensitiveData } from './redaction.js';

/**
 * 观测运行态：一个进程内只应该创建一次。
 *
 * - Langfuse SDK 的 span 通过 setLangfuseTracerProvider 绑定到这里的 provider，
 *   否则它们会落到 OTel 全局 noop provider，现场表现为「一条都收不到」；
 * - provider.register() 还会注册 AsyncLocalStorage 上下文管理器，
 *   startActiveObservation / propagateAttributes 的父子关系依赖它；
 * - 媒体上传必须关闭：默认值 true 会把截图/音视频传到 Cloud。
 */
export type ObservabilityHandle = {
  readonly config: ObservabilityConfig;
  readonly processor: LangfuseSpanProcessor;
  readonly provider: NodeTracerProvider;
  /** 等待队列中的 span 发完；返回 false 表示在 exportWaitMs 内没有完成。 */
  forceFlush(): Promise<boolean>;
  shutdown(): Promise<void>;
};

export type CreateObservabilityOptions = {
  /**
   * 进程常驻用 batched（默认，省请求、按 flushAt/flushInterval 批量发）；
   * 一次性脚本（doctor、回填）用 immediate，span 结束即发。
   */
  exportMode?: 'batched' | 'immediate';
};

function withTimeout(promise: Promise<void>, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    timer.unref();
    promise.then(
      () => {
        clearTimeout(timer);
        resolve(true);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * 创建并注册观测 provider。配置关闭时返回 null —— 调用方不需要写 if 分支去判空，
 * 但一旦返回非 null，就说明 provider 已全局注册。
 */
export function createObservability(
  config: ObservabilityConfig,
  options: CreateObservabilityOptions = {},
): ObservabilityHandle | null {
  if (!config.enabled) return null;

  const processor = new LangfuseSpanProcessor({
    publicKey: config.publicKey,
    secretKey: config.secretKey,
    baseUrl: config.baseUrl,
    environment: config.environment,
    ...(config.release ? { release: config.release } : {}),
    flushAt: config.flushAt,
    flushInterval: config.flushIntervalSeconds,
    // 单位是秒；至少 1 秒，否则 500ms 的等待会被压成 0。
    timeout: Math.max(1, Math.ceil(config.exportWaitMs / 1000)),
    exportMode: options.exportMode ?? 'batched',
    // 媒体会绕过 mask 直达 Cloud，且本期不需要。
    mediaUploadEnabled: false,
    mask: maskSensitiveData,
  });

  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({
      'service.name': 'multi-agent-ops-agent',
      'service.version': config.release || 'unknown',
      'deployment.environment': config.environment,
    }),
    spanProcessors: [processor],
    ...(config.samplingRate < 1
      ? { sampler: new TraceIdRatioBasedSampler(config.samplingRate) }
      : {}),
  });

  provider.register();
  setLangfuseTracerProvider(provider);

  return {
    config,
    processor,
    provider,
    async forceFlush(): Promise<boolean> {
      // 处理器在 onEnd 里异步脱敏，紧随其后的 flush 可能看不到刚结束的 span。
      // 先 flush 一次，等一轮事件循环后再补一次，避免最后一条 Trace 丢在队列里。
      const first = await withTimeout(processor.forceFlush(), config.exportWaitMs);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const second = await withTimeout(processor.forceFlush(), config.exportWaitMs);
      return first && second;
    },
    async shutdown(): Promise<void> {
      await provider.shutdown();
    },
  };
}
