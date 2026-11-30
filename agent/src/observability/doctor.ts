import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { propagateAttributes, startObservation } from '@langfuse/tracing';
import { buildTraceUrl, readObservabilityConfig, type ObservabilityConfig } from './config.js';
import { createObservability } from './provider.js';

/**
 * `npm run observability:doctor --workspace=agent`
 *
 * 发一条不含业务数据的 canary span，验证：baseUrl/region、pk/sk、ingestion version、
 * 出网与 Cloud 可读性。任何一步失败都只影响本命令，不影响任务执行。
 *
 * 注意：不要在这里打印密钥。Cloud 的 GET /api/public/traces/{id} 已于 2026-11-16 下线，
 * 校验必须走 GET /api/public/v2/observations?fields=core,basic,usage&traceId=…
 */

export type DoctorStage = 'config' | 'project' | 'export' | 'verify';

export type DoctorResult =
  | { ok: true; traceId: string; traceUrl: string; observationCount: number; flushed: boolean }
  | { ok: false; stage: DoctorStage; message: string; traceId?: string; traceUrl?: string };

const DEFAULT_VERIFY_ATTEMPTS = 15;
const DEFAULT_VERIFY_INTERVAL_MS = 1_000;

export type DoctorOptions = {
  verifyAttempts?: number;
  verifyIntervalMs?: number;
};

function authorization(config: ObservabilityConfig): string {
  return `Basic ${Buffer.from(`${config.publicKey}:${config.secretKey}`).toString('base64')}`;
}

async function fetchProjectId(config: ObservabilityConfig): Promise<string> {
  const response = await fetch(`${config.baseUrl}/api/public/projects`, {
    headers: { authorization: authorization(config) },
  });
  if (!response.ok) {
    throw new Error(`读取项目列表失败：GET /api/public/projects 返回 ${response.status}`);
  }
  const body = (await response.json()) as { data?: Array<{ id?: string }> };
  const projectId = body.data?.[0]?.id;
  if (!projectId) throw new Error('项目列表为空，请确认这对 key 属于已经创建的项目');
  return projectId;
}

async function countObservations(
  config: ObservabilityConfig,
  traceId: string,
): Promise<number | null> {
  const url = new URL(`${config.baseUrl}/api/public/v2/observations`);
  url.searchParams.set('fields', 'core,basic,usage');
  url.searchParams.set('traceId', traceId);
  url.searchParams.set('limit', '50');
  const response = await fetch(url, { headers: { authorization: authorization(config) } });
  if (!response.ok) return null;
  const body = (await response.json()) as { data?: unknown[] };
  return Array.isArray(body.data) ? body.data.length : 0;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runObservabilityDoctor(
  env: NodeJS.ProcessEnv = process.env,
  options: DoctorOptions = {},
): Promise<DoctorResult> {
  const verifyAttempts = options.verifyAttempts ?? DEFAULT_VERIFY_ATTEMPTS;
  const verifyIntervalMs = options.verifyIntervalMs ?? DEFAULT_VERIFY_INTERVAL_MS;
  let config: ObservabilityConfig;
  try {
    // doctor 本身就是"显式开启"的动作，不要求调用方先打开生产开关。
    config = readObservabilityConfig({ ...env, LANGFUSE_TRACING_ENABLED: 'true' });
  } catch (error) {
    return { ok: false, stage: 'config', message: (error as Error).message };
  }

  if (!config.projectId) {
    try {
      config = { ...config, projectId: await fetchProjectId(config) };
    } catch (error) {
      return { ok: false, stage: 'project', message: (error as Error).message };
    }
  }

  const handle = createObservability(config, { exportMode: 'immediate' });
  if (!handle) return { ok: false, stage: 'config', message: '观测 provider 未能创建' };

  let traceId: string;
  try {
    traceId = await propagateAttributes(
      {
        traceName: 'observability.doctor',
        sessionId: 'observability-doctor',
        tags: ['doctor'],
        metadata: { source: 'observability:doctor' },
      },
      async () => {
        const span = startObservation('observability.doctor', {
          metadata: { region: new URL(config.baseUrl).host, probe: 'connectivity' },
          version: 'doctor',
        });
        const id = span.traceId;
        span.end();
        return id;
      },
    );
  } catch (error) {
    await handle.shutdown().catch(() => undefined);
    return { ok: false, stage: 'export', message: (error as Error).message };
  }

  const traceUrl = buildTraceUrl(config.baseUrl, config.projectId, traceId);
  const flushed = await handle.forceFlush().catch(() => false);
  await handle.shutdown().catch(() => undefined);

  for (let attempt = 1; attempt <= verifyAttempts; attempt += 1) {
    const count = await countObservations(config, traceId).catch(() => null);
    if (count && count > 0) {
      return { ok: true, traceId, traceUrl, observationCount: count, flushed };
    }
    if (attempt < verifyAttempts) await sleep(verifyIntervalMs);
  }

  return {
    ok: false,
    stage: 'verify',
    message: `Cloud 在 ${verifyAttempts} 次轮询内没有返回该 trace 的 observation；检查 LANGFUSE_BASE_URL 与 key 是否同一区域/项目，事件可能仍在链路中`,
    traceId,
    traceUrl,
  };
}

function printResult(result: DoctorResult): void {
  if (result.ok) {
    console.log('[observability:doctor] 通过');
    console.log(`  traceId      ${result.traceId}`);
    console.log(`  traceUrl     ${result.traceUrl}`);
    console.log(`  observations ${result.observationCount}`);
    console.log(`  flushed      ${result.flushed ? 'yes' : 'timeout'}`);
    return;
  }
  console.error(`[observability:doctor] 失败（${result.stage}）：${result.message}`);
  if (result.traceId) console.error(`  traceId      ${result.traceId}`);
  if (result.traceUrl) console.error(`  traceUrl     ${result.traceUrl}`);
}

async function main(): Promise<void> {
  // 与 agent/src/verify-model.ts 一致：CLI 读仓库根目录的 .env，而不是 agent/.env。
  const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
  if (existsSync(envPath)) process.loadEnvFile(envPath);
  const result = await runObservabilityDoctor();
  printResult(result);
  process.exitCode = result.ok ? 0 : 1;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  await main();
}
