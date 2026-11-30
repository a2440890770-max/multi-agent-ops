import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import type { BrowserPublicationService } from './publishing/publication-service.js';
import type { MemorySyncWorker } from './memory/sync-worker.js';
import type { MemoryWriteService } from './memory/write-service.js';
import type { MemorySearchService } from './memory/search-service.js';
import { registerMemorySearchRoutes } from './memory/search-routes.js';
import type { BrowserSessionService } from './publishing/browser-session-service.js';
import type { AgentHealth, DatabaseReadiness, ServiceHealth } from '@multi-agent-ops/shared';
import { registerContractRoutes } from './contract-routes.js';
import { registerAuthRoutes } from './auth-routes.js';
import type { AuthService } from './auth.js';
import type { TaskService } from './task-service.js';
import type { Writable } from 'node:stream';
import { createHash, timingSafeEqual } from 'node:crypto';

type Dependencies = {
  browserPublications?: BrowserPublicationService;
  browserSessions?: Pick<BrowserSessionService, 'get' | 'command'>;
  checkDatabase: () => Promise<DatabaseReadiness>;
  checkAgent: () => Promise<AgentHealth>;
  auth?: AuthService;
  memory?: MemoryWriteService;
  tasks?: Pick<
    TaskService,
    | 'create'
    | 'get'
    | 'list'
    | 'start'
    | 'retry'
    | 'stop'
    | 'terminate'
    | 'history'
    | 'clarify'
    | 'researchCommand'
    | 'acceptResearchGaps'
    | 'listResearchResults'
    | 'getResearchResult'
    | 'getResearchSubmission'
    | 'editorial'
    | 'accountRegistration'
    | 'manualPublicationEntry'
    | 'publish'
    | 'getPublication'
    | 'listPublications'
    | 'publicationResult'
    | 'retryPublication'
  >;
  logging?: boolean;
  logStream?: Writable;
  agentRuns?: {
    serviceToken: string;
    memorySearch?: MemorySearchService;
    checkRun?: (body: unknown) => Promise<boolean>;
    memorySyncCheck?: (body: unknown) => Promise<boolean>;
    memorySyncWorker?: MemorySyncWorker;
    memorySyncState?: () => MemorySyncWorker['readiness'] | 'disabled';
    editorialCallback?: (body: unknown) => Promise<{ accepted: boolean }>;
    researchCallback?: (
      body: unknown,
    ) => Promise<{ accepted: boolean; replayed?: boolean; execute?: boolean }>;
  };
};

export function createApp(dependencies: Dependencies) {
  const app = Fastify({
    logger:
      dependencies.logging === false
        ? false
        : {
            ...(dependencies.logStream ? { stream: dependencies.logStream } : {}),
            redact: [
              'req.headers.authorization',
              'req.headers.cookie',
              'req.headers["x-csrf-token"]',
              'req.body.password',
              'body.password',
              'password',
              'passwordHash',
              'token',
              'csrfToken',
              'res.headers["set-cookie"]',
              'req.body.lease',
              'req.body.execution.claimToken',
            ],
          },
    ajv: { customOptions: { removeAdditional: false, coerceTypes: 'array' } },
    routerOptions: { maxParamLength: 128 },
  });
  registerAuthRoutes(app, dependencies.auth);
  app.register(multipart, {
    limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 1, parts: 2 },
  });
  registerContractRoutes(
    app,
    dependencies.auth,
    dependencies.tasks,
    dependencies.memory,
    dependencies.agentRuns?.memorySearch,
    dependencies.browserSessions,
    dependencies.browserPublications,
  );
  registerMemorySearchRoutes(app, dependencies.agentRuns);
  app.post('/internal/v1/agent-runs/check', { bodyLimit: 16_384 }, async (request, reply) => {
    const service = dependencies.agentRuns;
    if (!service?.checkRun) return reply.code(503).send({ allowed: false });
    const digest = (value: string) => createHash('sha256').update(value).digest();
    if (
      !timingSafeEqual(
        digest(request.headers.authorization ?? ''),
        digest(`Bearer ${service.serviceToken}`),
      )
    )
      return reply.code(401).send({ allowed: false });
    const allowed = await service.checkRun(request.body);
    return reply.code(allowed ? 200 : 409).send({ allowed });
  });
  app.post(
    '/internal/v1/editorial/results',
    { bodyLimit: 16 * 1024 * 1024 },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const service = dependencies.agentRuns;
      if (!service?.editorialCallback) return reply.code(503).send({ accepted: false });
      const digest = (value: string) => createHash('sha256').update(value).digest();
      if (
        !timingSafeEqual(
          digest(request.headers.authorization ?? ''),
          digest(`Bearer ${service.serviceToken}`),
        )
      )
        return reply.code(401).send({ accepted: false });
      const result = await service.editorialCallback(request.body);
      return reply.code(result.accepted ? 200 : 409).send(result);
    },
  );
  app.post('/internal/v1/memory-sync/check', { bodyLimit: 16_384 }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const service = dependencies.agentRuns;
    if (!service?.memorySyncWorker) return reply.code(503).send({ allowed: false });
    const digest = (value: string) => createHash('sha256').update(value).digest();
    if (
      !timingSafeEqual(
        digest(request.headers.authorization ?? ''),
        digest(`Bearer ${service.serviceToken}`),
      )
    )
      return reply.code(401).send({ allowed: false });
    const allowed = await service.memorySyncWorker.authorize(request.body);
    return reply.code(allowed ? 200 : 409).send({ allowed });
  });
  app.post(
    '/internal/v1/research/events',
    { bodyLimit: 16 * 1024 * 1024 },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const service = dependencies.agentRuns;
      if (!service?.researchCallback) return reply.code(503).send({ accepted: false });
      const digest = (value: string) => createHash('sha256').update(value).digest();
      if (
        !timingSafeEqual(
          digest(request.headers.authorization ?? ''),
          digest(`Bearer ${service.serviceToken}`),
        )
      )
        return reply.code(401).send({ accepted: false });
      const result = await service.researchCallback(request.body);
      return reply.code(result.accepted ? 200 : 409).send(result);
    },
  );
  app.get('/api/health', async (): Promise<ServiceHealth> => ({
    service: 'backend',
    status: 'ok',
    stage: 'D1',
  }));
  app.get('/api/ready', async (_request, reply) => {
    const result = await dependencies.checkDatabase();
    const memorySync = dependencies.agentRuns?.memorySyncState?.() ?? 'disabled';
    const status = result.status;
    return reply.code(status === 'ready' ? 200 : 503).send({ ...result, status, memorySync });
  });
  app.get('/api/agent-health', async (_request, reply) => {
    try {
      return await dependencies.checkAgent();
    } catch {
      return reply.code(503).send({ status: 'unavailable', service: 'agent' });
    }
  });
  return app;
}
