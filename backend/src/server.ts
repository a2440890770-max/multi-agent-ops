import pg from 'pg';
import type { AgentHealth } from '@multi-agent-ops/shared';
import { createApp } from './app.js';
import { config } from './config.js';
import { createBusinessDatabase } from './database.js';
import { AuthService } from './auth.js';
import { TaskService } from './task-service.js';
import { MockTaskExecutor } from './mock-task-executor.js';
import { AgentClient } from './agent-client.js';
import { AgentTaskExecutor } from './agent-task-executor.js';
import { ResearchExecutionService } from './research-execution-service.js';
import { assertResearchPersistence } from './research-readiness.js';
import { MemorySyncWorker } from './memory/sync-worker.js';
import { MemoryWriteService } from './memory/write-service.js';
import { PreferenceExtractionWorker } from './memory/preference-extraction.js';
import { MemoryQueryService } from './memory/query-service.js';
import { MemorySearchService } from './memory/search-service.js';
import { BrowserSessionService } from './publishing/browser-session-service.js';
import { DatabaseBrowserSessionStore } from './publishing/browser-session-store.js';
import { readPublisherBrowserConfig } from './publishing/browser-config.js';
import { BrowserPublicationService } from './publishing/publication-service.js';
import { BrowserPublicationWorker } from './publishing/publication-worker.js';
import { PublicationAssetStore } from './publishing/asset-store.js';
import {
  readRepositoryTemporalSettings,
  startRepositoryResumeWorker,
} from './repository-resume-worker.js';

const business = config.databaseUrl ? createBusinessDatabase(config.databaseUrl) : undefined;
const browserSessions = business
  ? new BrowserSessionService(
      new DatabaseBrowserSessionStore(business.db),
      readPublisherBrowserConfig(),
    )
  : undefined;
const browserPublications =
  business && browserSessions
    ? new BrowserPublicationService(business.db, new PublicationAssetStore(), browserSessions)
    : undefined;
const publicationWorker = browserPublications
  ? new BrowserPublicationWorker(browserPublications)
  : undefined;
const preferenceWorker =
  business && config.agentServiceToken
    ? new PreferenceExtractionWorker(
        business.db,
        new AgentClient({ baseUrl: config.agentBaseUrl, serviceToken: config.agentServiceToken }),
      )
    : undefined;
const auth = business && config.auth ? new AuthService(business.db, config.auth) : undefined;
const agentExecutor =
  business && config.taskExecutorMode === 'agent'
    ? new AgentTaskExecutor(
        business.db,
        new AgentClient({ baseUrl: config.agentBaseUrl, serviceToken: config.agentServiceToken! }),
        config.taskExecutorPolicy,
      )
    : undefined;
const researchExecution =
  business && agentExecutor
    ? new ResearchExecutionService(
        business.db,
        undefined,
        browserPublications?.prepareRepositoryAuthorAsset.bind(browserPublications),
      )
    : undefined;
const memorySyncWorker =
  business && config.agentServiceToken
    ? new MemorySyncWorker(
        business.db,
        new AgentClient({ baseUrl: config.agentBaseUrl, serviceToken: config.agentServiceToken }),
      )
    : undefined;
const executor =
  agentExecutor ??
  (business
    ? new MockTaskExecutor(business.db, {
        ...config.taskExecutorPolicy,
        enabled: config.taskExecutorMode === 'mock',
      })
    : undefined);
const temporal =
  agentExecutor && config.agentConfiguration?.research
    ? readRepositoryTemporalSettings(process.env)
    : undefined;
let repositoryResumeWorker: Awaited<ReturnType<typeof startRepositoryResumeWorker>> | undefined;

const pool = config.databaseUrl
  ? new pg.Pool({
      connectionString: config.databaseUrl,
      connectionTimeoutMillis: 2000,
      query_timeout: 2000,
    })
  : undefined;
pool?.on('error', () => console.error('数据库空闲连接异常，请检查本地数据库状态。'));
const app = createApp({
  ...(browserPublications ? { browserPublications } : {}),
  ...(browserSessions ? { browserSessions } : {}),
  ...(business ? { memory: new MemoryWriteService(business.db) } : {}),
  ...(agentExecutor || memorySyncWorker
    ? {
        agentRuns: {
          serviceToken: config.agentServiceToken!,
          ...(business
            ? {
                memorySearch: new MemorySearchService(
                  new MemoryQueryService(business.db),
                  new AgentClient({
                    baseUrl: config.agentBaseUrl,
                    serviceToken: config.agentServiceToken!,
                  }),
                ),
              }
            : {}),
          ...(agentExecutor
            ? {
                checkRun: (body: unknown) => agentExecutor.checkRun(body),
                editorialCallback: (body: unknown) => agentExecutor.stageEditorial(body),
              }
            : {}),
          ...(memorySyncWorker
            ? {
                memorySyncWorker,
                memorySyncState: () => memorySyncWorker.readiness,
              }
            : { memorySyncState: () => 'disabled' as const }),
          ...(researchExecution
            ? { researchCallback: (body: unknown) => researchExecution.handle(body) }
            : {}),
        },
      }
    : {}),
  ...(auth ? { auth } : {}),
  ...(business
    ? {
        tasks: new TaskService(business.db, () => new Date(), {
          executorMode: config.taskExecutorMode,
          executionLimits: config.executionLimits,
          ...(temporal ? { repositoryTemporalRecovery: true } : {}),
          ...(config.agentConfiguration ? { agentConfiguration: config.agentConfiguration } : {}),
          ...(config.agentConfiguration?.research
            ? { researchPolicy: config.agentConfiguration.research.policy }
            : {}),
        }),
      }
    : {}),
  async checkDatabase() {
    if (!pool) return { status: 'not_ready', database: 'unconfigured' };
    try {
      await pool.query('SELECT 1');
      return { status: 'ready', database: 'connected' };
    } catch {
      return { status: 'not_ready', database: 'unavailable' };
    }
  },
  async checkAgent() {
    const response = await fetch(new URL('/health', config.agentBaseUrl), {
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) throw new Error('Agent unavailable');
    return (await response.json()) as AgentHealth;
  },
});
if (business && !config.auth)
  app.log.warn('登录服务未启用：缺少 AUTH_SECRET。请运行 npm run env:setup 后重启后端。');
app.addHook('onReady', async () => {
  if (business && config.agentConfiguration?.research) await assertResearchPersistence(business.db);
  if (business && temporal)
    repositoryResumeWorker = await startRepositoryResumeWorker(business.db, temporal, (message) =>
      app.log.warn(message),
    );
  executor?.start();
  memorySyncWorker?.start();
  preferenceWorker?.start();
  publicationWorker?.start();
});
app.addHook('onClose', async () => {
  await repositoryResumeWorker?.stop();
  await publicationWorker?.stop();
  await browserSessions?.shutdown();
  await executor?.stop();
  await researchExecution?.waitForAuthorCaptures();
  await memorySyncWorker?.stop();
  await preferenceWorker?.stop();
  await pool?.end();
  await business?.close();
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close();
  });
}
await app.listen({ port: config.port, host: '127.0.0.1' });
