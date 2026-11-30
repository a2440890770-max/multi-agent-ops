import { loadAgentEnvironment } from './environment.js';
import { readObservabilityConfig } from './observability/config.js';
import { createObservability } from './observability/provider.js';
import { createAgentService } from './service.js';

loadAgentEnvironment();
const rawPort = process.env.AGENT_PORT || '3002';
const port = Number(rawPort);
if (!/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('AGENT_PORT 必须为 1—65535 的整数');
}
// 观测默认关闭：LANGFUSE_TRACING_ENABLED 不打开时不注册 provider、不发任何请求。
const observability = createObservability(readObservabilityConfig(process.env));
const service = createAgentService({
  ...(process.env.AGENT_SERVICE_TOKEN?.trim()
    ? { serviceToken: process.env.AGENT_SERVICE_TOKEN.trim() }
    : {}),
  backendBaseUrl:
    process.env.BACKEND_INTERNAL_BASE_URL?.trim() ||
    `http://127.0.0.1:${process.env.BACKEND_PORT || '3001'}`,
  concurrency: Number(process.env.TASK_EXECUTOR_CONCURRENCY || 1),
  ...(observability ? { observability } : {}),
});
service.server.listen(port, '127.0.0.1', () =>
  console.log(`独立 Agent 服务已启动：http://127.0.0.1:${port}/health。`),
);
async function shutdown() {
  await service.close();
  if (!observability) return;
  // 先等队列里的 span 发完，再关 provider；forceFlush 有时限，失败不影响退出。
  await observability.forceFlush();
  await observability.shutdown();
}
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    void shutdown();
  });
