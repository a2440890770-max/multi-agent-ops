import {
  runResearchWorkflow,
  createProductionResearch,
  type ResearchWorkflowOptions,
} from './agents/research/workflow.js';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { ZodError } from 'zod';
import {
  EditorialRunRequestSchema,
  EditorialRunResponseSchema,
  type EditorialRunRequest,
  AgentRunRequestSchema,
  AgentRunResponseSchema,
  AgentRunCheckSchema,
  type AgentRunCheck,
  type AgentRunRequest,
  type SupervisorEvent,
  type ResearchExecutionCallback,
  MemorySyncAuthorizationSchema,
  MemorySyncResultSchema,
  MemorySyncRequestSchema,
  MemoryIndexInspectionRequestSchema,
  MemoryIndexInspectionResultSchema,
  type MemoryIndexInspectionRequest,
  type MemorySyncRequest,
  MemoryQueryRequestSchema,
  MemoryManagementQuerySchema,
  MemoryQueryAuthorizationSchema,
  MemoryIndexSearchResultSchema,
} from '@multi-agent-ops/shared';
import { runEditorialSupervisor } from './agents/supervisor/editorial-runtime.js';
import type { EditorialWorkflowOptions } from './agents/shared/editorial-workflow.js';
import { ContentConfigurationError } from './agents/content/definition.js';
import { ContentSkillError } from './agents/content/skills.js';
import { ReviewConfigurationError } from './agents/review/definition.js';
import { ReviewSkillError } from './agents/review/skills.js';
import { runSupervisor } from './agents/supervisor/runtime.js';
import { SupervisorError, type SupervisorRunOptions } from './agents/supervisor/types.js';
import { readAgentModelConfig } from './model-config.js';
import { fetchGithubHot, parseGithubHot, GithubHotError } from './integrations/xxapi/github-hot.js';
import { applyMemorySync, memorySyncReady } from './memory/sync-adapter.js';
import { extractPreferences } from './memory/preference-extraction.js';
import { inspectMemoryIndex } from './memory/index-inspection.js';
import type { ResearchWebOptions } from './tools/research-web/controller.js';
import { runMemoryIndexSearch, MemorySearchError } from './memory/search-runtime.js';
import type { ObservabilityHandle } from './observability/provider.js';
import { traceAgentRun } from './observability/run.js';

export const AGENT_SERVICE_BODY_LIMIT = 16 * 1024 * 1024;
export interface AgentServiceOptions {
  serviceToken?: string;
  backendBaseUrl: string;
  env?: NodeJS.ProcessEnv;
  concurrency?: number;
  /** Offline dependency injection only; production invokes the SDK entry point. */
  run?: typeof runSupervisor;
  runEditorial?: typeof runEditorialSupervisor;
  projectAnalysis?: ResearchWorkflowOptions['analyze'];
  repositoryModel?: ResearchWorkflowOptions['repositoryModel'];
  repositoryLocalCheckout?: string;
  projectMediaServices?: ResearchWorkflowOptions['mediaServices'];
  /** 进程级观测运行态；未挂载时执行链路完全不产生 Trace。 */
  observability?: ObservabilityHandle | null;
  checkRun?: (request: AgentRunCheck, signal: AbortSignal) => Promise<void>;
  acquireHotList?: (signal: AbortSignal) => Promise<ReturnType<typeof parseGithubHot>>;
  researchWeb?: Pick<ResearchWebOptions, 'readOriginal' | 'checkPublicAddress'>;
  checkMemorySync?: (value: unknown) => Promise<boolean>;
  isMemorySyncReady?: (env: NodeJS.ProcessEnv) => boolean | Promise<boolean>;
  runMemorySync?: (request: MemorySyncRequest, env: NodeJS.ProcessEnv) => Promise<unknown>;
  inspectMemoryIndex?: (
    request: MemoryIndexInspectionRequest,
    env: NodeJS.ProcessEnv,
  ) => Promise<unknown>;
  extractPreferences?: typeof extractPreferences;
  searchMemoryIndex?: typeof runMemoryIndexSearch;
}

function authorized(header: string | undefined, token: string) {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(header ?? ''), digest(`Bearer ${token}`));
}
async function readBody(request: IncomingMessage) {
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    const data = Buffer.from(chunk);
    length += data.length;
    if (length > AGENT_SERVICE_BODY_LIMIT) throw new ServiceError(413, 'REQUEST_TOO_LARGE');
    chunks.push(data);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new ServiceError(400, 'INVALID_JSON');
  }
}
class ServiceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

/** No database client, task poller or backend imports live in the Agent process. */
export function createAgentService(options: AgentServiceOptions) {
  const env = options.env ?? process.env;
  const token = options.serviceToken;
  if (token !== undefined && !/^[a-f0-9]{64}$/.test(token))
    throw new Error('AGENT_SERVICE_TOKEN 必须为 32 字节随机密钥的十六进制编码。');
  const backendUrl = new URL(options.backendBaseUrl);
  if (
    backendUrl.username ||
    backendUrl.password ||
    backendUrl.search ||
    backendUrl.hash ||
    backendUrl.pathname !== '/' ||
    !(
      backendUrl.protocol === 'https:' ||
      (backendUrl.protocol === 'http:' &&
        ['127.0.0.1', 'localhost', '[::1]'].includes(backendUrl.hostname))
    )
  )
    throw new Error('Agent 后端地址必须为精确服务 origin；非本机地址必须使用 HTTPS。');
  const concurrency = options.concurrency ?? 1;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32)
    throw new Error('Agent 并发配置无效。');
  const inFlight = new Map<string, AbortController>();
  const memorySyncInFlight = new Set<string>();
  const memorySearchControllers = new Set<AbortController>();
  let preferenceExtractionInFlight = false;
  // Dispatched run ids, in insertion order. `completed` entries keep a replay answerable
  // with 409; failed runs release their key so the same run can be retried.
  const used = new Map<string, 'in_flight' | 'completed'>();
  let closing = false;
  let modelConfigured = true;
  try {
    readAgentModelConfig(env);
  } catch {
    modelConfigured = false;
  }
  const check =
    options.checkRun ??
    (async (request: AgentRunCheck, signal: AbortSignal) => {
      const response = await fetch(new URL('/internal/v1/agent-runs/check', backendUrl), {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new ServiceError(409, 'EXECUTION_AUTHORITY_LOST');
      }
      const data: unknown = await response.json();
      if (!data || typeof data !== 'object' || !('allowed' in data) || data.allowed !== true)
        throw new ServiceError(409, 'EXECUTION_AUTHORITY_LOST');
    });
  const syncReady = options.isMemorySyncReady ?? memorySyncReady;
  const syncMemory = options.runMemorySync ?? applyMemorySync;
  const checkMemorySync =
    options.checkMemorySync ??
    (async (value: unknown) => {
      const response = await fetch(new URL('/internal/v1/memory-sync/check', backendUrl), {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(value),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return false;
      }
      const data: unknown = await response.json();
      return !!data && typeof data === 'object' && 'allowed' in data && data.allowed === true;
    });
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    const send = (status: number, data: unknown) => {
      if (!response.destroyed) {
        response.statusCode = status;
        response.end(JSON.stringify(data));
      }
    };
    if (request.method === 'GET' && request.url === '/health') {
      send(200, {
        service: 'agent',
        status: 'ok',
        stage: 'D1',
        mode: token && modelConfigured ? 'supervisor' : 'shell',
        canExecuteTasks: !!token && modelConfigured && !closing,
        inFlight: inFlight.size,
        preferenceExtractionInFlight,
        concurrency,
      });
      return;
    }
    if (!token) {
      send(503, { error: { code: 'AGENT_SERVICE_UNCONFIGURED' } });
      return;
    }
    if (!authorized(request.headers.authorization, token)) {
      send(401, { error: { code: 'UNAUTHENTICATED' } });
      return;
    }
    if (
      request.method === 'POST' &&
      ['/internal/v1/memory-index/search', '/internal/v1/memory-index/management-search'].includes(
        request.url ?? '',
      )
    ) {
      const controller = new AbortController();
      const disconnected = () => {
        if (!response.writableEnded) controller.abort();
      };
      response.once('close', disconnected);
      try {
        if (closing || memorySearchControllers.size >= 32)
          throw new ServiceError(503, 'MEMORY_SEARCH_BUSY');
        memorySearchControllers.add(controller);
        const management = request.url === '/internal/v1/memory-index/management-search';
        const parsed = (
          management ? MemoryManagementQuerySchema : MemoryQueryRequestSchema
        ).safeParse(await readBody(request));
        if (!parsed.success) throw new ServiceError(400, 'MEMORY_QUERY_INVALID');
        const input = parsed.data;
        // Derive scope afresh from Backend; the index endpoint never accepts userId/filters.
        const authorization = await fetch(
          new URL(
            `/internal/v1/memory-queries/${management ? 'management-authorize' : 'authorize'}`,
            backendUrl,
          ),
          {
            method: 'POST',
            redirect: 'error',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(input),
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
          },
        );
        if (!authorization.ok) {
          await authorization.body?.cancel();
          throw new ServiceError(409, 'MEMORY_QUERY_EXECUTION_STALE');
        }
        const permission = MemoryQueryAuthorizationSchema.parse(await authorization.json());
        controller.signal.throwIfAborted();
        if (permission.status !== 'ready') {
          send(200, { candidates: [] });
          return;
        }
        const result = await (options.searchMemoryIndex ?? runMemoryIndexSearch)(
          { query: input.input.query, userId: permission.userId },
          env,
          controller.signal,
        );
        controller.signal.throwIfAborted();
        send(200, MemoryIndexSearchResultSchema.parse(result));
      } catch (error) {
        send(error instanceof ServiceError ? error.status : 502, {
          error: {
            code:
              error instanceof ServiceError || error instanceof MemorySearchError
                ? error.code
                : error instanceof ZodError
                  ? 'MEMORY_SEARCH_RESPONSE_INVALID'
                  : 'MEMORY_SEARCH_TRANSIENT',
          },
        });
      } finally {
        response.removeListener('close', disconnected);
        memorySearchControllers.delete(controller);
      }
      return;
    }
    if (request.method === 'POST' && request.url === '/internal/v1/memory-preferences/extract') {
      if (
        closing ||
        !modelConfigured ||
        preferenceExtractionInFlight ||
        inFlight.size >= concurrency
      ) {
        send(503, { error: { code: 'PREFERENCE_EXTRACTION_UNAVAILABLE' } });
        return;
      }
      preferenceExtractionInFlight = true;
      try {
        send(
          200,
          await (options.extractPreferences ?? extractPreferences)(await readBody(request), env),
        );
      } catch {
        send(502, { error: { code: 'PREFERENCE_EXTRACTION_FAILED' } });
      } finally {
        preferenceExtractionInFlight = false;
      }
      return;
    }
    if (request.method === 'POST' && request.url === '/internal/v1/memory-sync/ready') {
      try {
        send(200, { ready: !closing && (await syncReady(env)) });
      } catch {
        send(200, { ready: false });
      }
      return;
    }
    if (request.method === 'POST' && request.url === '/internal/v1/memory-sync/inspect') {
      try {
        if (closing || !(await syncReady(env)))
          throw new ServiceError(503, 'MEMORY_SYNC_NOT_READY');
        const parsed = MemoryIndexInspectionRequestSchema.safeParse(await readBody(request));
        if (!parsed.success) throw new ServiceError(400, 'MEMORY_INSPECTION_INPUT_INVALID');
        const input = parsed.data;
        const lease = {
          jobId: input.jobId,
          leaseToken: input.leaseToken,
          leaseOwner: input.leaseOwner,
          action: input.action,
          targetVersion: input.targetVersion,
          requestHash: createHash('sha256').update(JSON.stringify(input)).digest('hex'),
          operation: 'inspect' as const,
          phase: 'begin' as const,
        };
        if (!(await checkMemorySync(lease)))
          throw new ServiceError(409, 'MEMORY_SYNC_LEASE_INVALID');
        const output = MemoryIndexInspectionResultSchema.parse(
          await (options.inspectMemoryIndex ?? inspectMemoryIndex)(input, env),
        );
        if (!(await checkMemorySync({ ...lease, phase: 'finish' })))
          throw new ServiceError(409, 'MEMORY_SYNC_LEASE_EXPIRED');
        send(200, output);
      } catch (error) {
        send(error instanceof ServiceError ? error.status : 502, {
          error: { code: error instanceof ServiceError ? error.code : 'MEMORY_INSPECTION_FAILED' },
        });
      }
      return;
    }
    if (request.method === 'POST' && request.url === '/internal/v1/memory-sync') {
      let ready = false;
      try {
        ready = !closing && (await syncReady(env));
      } catch {
        // A failed readiness probe must never allow a write or escape the HTTP handler.
      }
      if (closing || !ready) {
        send(503, { error: { code: 'MEMORY_SYNC_NOT_READY' } });
        return;
      }
      try {
        const parsed = MemorySyncRequestSchema.safeParse(await readBody(request));
        if (!parsed.success) throw new ServiceError(400, 'MEMORY_SYNC_INPUT_INVALID');
        const syncRequest: MemorySyncRequest = parsed.data;
        const requestHash = createHash('sha256').update(JSON.stringify(syncRequest)).digest('hex');
        const lease = {
          jobId: syncRequest.jobId,
          leaseToken: syncRequest.leaseToken,
          leaseOwner: syncRequest.leaseOwner,
          action: syncRequest.action,
          targetVersion: syncRequest.targetVersion,
          requestHash,
          phase: 'begin' as const,
        };
        if (!(await checkMemorySync(lease)))
          throw new ServiceError(409, 'MEMORY_SYNC_LEASE_INVALID');
        const key = `${syncRequest.jobId}:${syncRequest.leaseToken}`;
        if (memorySyncInFlight.has(key)) throw new ServiceError(409, 'MEMORY_SYNC_ALREADY_RUNNING');
        memorySyncInFlight.add(key);
        try {
          const result = await syncMemory(syncRequest, env);
          const finish = MemorySyncAuthorizationSchema.parse({ ...lease, phase: 'finish' });
          if (!(await checkMemorySync(finish)))
            throw new ServiceError(409, 'MEMORY_SYNC_LEASE_EXPIRED');
          send(200, MemorySyncResultSchema.parse(result));
        } finally {
          memorySyncInFlight.delete(key);
        }
      } catch (error) {
        send(error instanceof ServiceError ? error.status : 502, {
          error: { code: error instanceof ServiceError ? error.code : 'MEMORY_SYNC_FAILED' },
        });
      }
      return;
    }
    if (
      request.method !== 'POST' ||
      ![
        '/internal/v1/supervisor/runs',
        '/internal/v1/editorial/runs',
        '/internal/v1/github-hot',
      ].includes(request.url ?? '')
    ) {
      send(404, { error: { code: 'NOT_FOUND' } });
      return;
    }
    // 偏好提取是低优先级的后台模型调用，不能占用任务执行槽位；否则并发为 1 时
    // 一次提取失败就会让所有任务在派发前收到 AGENT_BUSY。提取仍受自己的单飞限制。
    if (closing || inFlight.size >= concurrency) {
      send(503, { error: { code: 'AGENT_BUSY' } });
      return;
    }
    const controller = new AbortController();
    const disconnected = () => {
      if (!response.writableEnded) controller.abort();
    };
    response.once('close', disconnected);
    let key: string | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let checking = false;
    let failed = false;
    try {
      const body = await readBody(request);
      const hotList = request.url === '/internal/v1/github-hot';
      const editorial = request.url === '/internal/v1/editorial/runs';
      const parsed = hotList
        ? AgentRunCheckSchema.safeParse(body)
        : editorial
          ? EditorialRunRequestSchema.safeParse(body)
          : AgentRunRequestSchema.safeParse(body);
      if (!parsed.success) throw new ServiceError(400, 'AGENT_INPUT_INVALID');
      const run = parsed.data;
      if (closing || inFlight.size >= concurrency) throw new ServiceError(503, 'AGENT_BUSY');
      const identity: AgentRunCheck =
        'context' in run
          ? {
              runId: run.runId,
              lease: run.lease,
              execution: run.context.execution,
              contextHash: createHash('sha256').update(JSON.stringify(run.context)).digest('hex'),
              phase: 'check',
            }
          : { ...run, phase: 'check' };
      // Reserve before the first await; concurrent duplicate HTTP requests cannot race.
      key = `${hotList ? 'hot' : editorial ? 'editorial' : 'supervisor'}:${run.runId}`;
      if (used.has(key)) {
        key = undefined;
        throw new ServiceError(409, 'AGENT_RUN_ALREADY_DISPATCHED');
      }
      if (used.size >= 10_000) {
        // Evict the oldest completed run before refusing service: the record only needs
        // to answer replays for a bounded window, it must never exhaust itself.
        for (const [candidate, state] of used) {
          if (state === 'completed') {
            used.delete(candidate);
            break;
          }
        }
      }
      if (used.size >= 10_000) {
        key = undefined;
        throw new ServiceError(503, 'AGENT_RUN_CAPACITY_REACHED');
      }
      used.set(key, 'in_flight');
      inFlight.set(key, controller);
      await check({ ...identity, phase: 'begin' }, controller.signal);
      if (controller.signal.aborted) throw new ServiceError(409, 'AGENT_CANCELLED');
      heartbeat = setInterval(() => {
        if (checking) return;
        checking = true;
        void check(identity, controller.signal)
          .catch(() => controller.abort())
          .finally(() => {
            checking = false;
          });
      }, 5000);
      heartbeat.unref();
      if (hotList) {
        const result = options.acquireHotList
          ? await options.acquireHotList(controller.signal)
          : parseGithubHot(
              await fetchGithubHot({ env, signal: controller.signal, bypassProxy: true }),
            );
        await check(identity, controller.signal);
        send(200, result);
      } else if (editorial) {
        const input = run as EditorialRunRequest;
        if (input.limits.timeoutMs > 900_000 || input.limits.maxOutputAttempts > 3)
          throw new ServiceError(400, 'EDITORIAL_LIMITS_INVALID');
        const editorialOptions: EditorialWorkflowOptions = {
          env,
          signal: controller.signal,
          checkRun: (signal) => check(identity, signal),
          memory: {
            execution: { ...input.context.execution, callId: input.runId, ...input.lease },
            backendBaseUrl: backendUrl.href,
            serviceToken: token,
          },
          commitResult: async (result, signal) => {
            const response = await fetch(new URL('/internal/v1/editorial/results', backendUrl), {
              method: 'POST',
              redirect: 'error',
              headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ identity, result }),
              signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
            });
            if (!response.ok) {
              await response.body?.cancel();
              throw new ServiceError(409, 'EDITORIAL_COMMIT_REJECTED');
            }
            const data: unknown = await response.json();
            if (
              !data ||
              typeof data !== 'object' ||
              !('accepted' in data) ||
              data.accepted !== true
            )
              throw new ServiceError(409, 'EDITORIAL_COMMIT_REJECTED');
          },
        };
        const observability = options.observability;
        const runEditorial = options.runEditorial ?? runEditorialSupervisor;
        const result = observability
          ? await traceAgentRun(
              observability.config,
              {
                traceName: `editorial.${input.kind}`,
                sessionId: input.context.execution.taskId,
                tags: ['editorial', input.kind],
                version: 'editorial',
                metadata: {
                  taskId: identity.execution.taskId,
                  attemptId: identity.execution.attemptId,
                  stepId: identity.execution.stepId,
                  inputSnapshotId: identity.execution.inputSnapshotId,
                  runId: input.runId,
                },
              },
              async (handle) => {
                try {
                  return await runEditorial(input, { ...editorialOptions, trace: handle });
                } catch (error) {
                  handle.update({
                    level: 'ERROR',
                    statusMessage:
                      error instanceof SupervisorError ? error.code : 'EDITORIAL_EXECUTION_FAILED',
                  });
                  throw error;
                }
              },
            )
          : await runEditorial(input, editorialOptions);
        await check(identity, controller.signal);
        send(200, EditorialRunResponseSchema.parse(result));
      } else {
        const supervisor = run as AgentRunRequest;
        if (!modelConfigured && !options.run)
          throw new ServiceError(503, 'SUPERVISOR_MODEL_CONFIGURATION_INVALID');
        const wantsResearch =
          supervisor.context.researchContext.authorizationId !== null &&
          !supervisor.context.researchContext.authorizationUsed;
        if (
          wantsResearch &&
          (!supervisor.research ||
            (!supervisor.context.sourceMode &&
              !supervisor.context.runtimePolicy.allowedSubagents.includes('research')))
        )
          throw new ServiceError(409, 'RESEARCH_NOT_CONFIGURED');
        if (supervisor.limits.timeoutMs > 900_000 || supervisor.limits.maxOutputAttempts > 3)
          throw new ServiceError(400, 'SUPERVISOR_LIMITS_INVALID');
        if (supervisor.research?.scope.sourcePlan) {
          if (supervisor.context.sourceMode !== supervisor.research.scope.sourcePlan.mode)
            throw new ServiceError(409, 'PROJECT_SOURCE_MODE_INVALID');
          const researchOptions: ResearchWorkflowOptions = {
            request: supervisor,
            env,
            signal: controller.signal,
            checkRun: (signal) => check(identity, signal),
            ...(options.researchWeb ? { webOptions: options.researchWeb } : {}),
            ...(options.projectAnalysis ? { analyze: options.projectAnalysis } : {}),
            ...(options.repositoryModel ? { repositoryModel: options.repositoryModel } : {}),
            ...(options.repositoryLocalCheckout
              ? { repositoryLocalCheckout: options.repositoryLocalCheckout }
              : {}),
            ...(options.projectMediaServices
              ? { mediaServices: options.projectMediaServices }
              : {}),
            callback: async (value, signal) => {
              const response = await fetch(new URL('/internal/v1/research/events', backendUrl), {
                method: 'POST',
                redirect: 'error',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(value),
                signal: AbortSignal.any([
                  signal,
                  AbortSignal.timeout(value.operation === 'result' ? 25_000 : 10_000),
                ]),
              });
              if (!response.ok) {
                await response.body?.cancel();
                throw new ServiceError(409, 'RESEARCH_CALLBACK_REJECTED');
              }
              const data = (await response.json()) as { accepted: boolean; execute?: boolean };
              if (data.accepted !== true) throw new ServiceError(409, 'RESEARCH_CALLBACK_REJECTED');
              return data;
            },
          };
          const observability = options.observability;
          const result = observability
            ? await traceAgentRun(
                observability.config,
                {
                  traceName: 'research.run',
                  sessionId: supervisor.context.execution.taskId,
                  tags: ['research'],
                  version: 'research-source-plan',
                  metadata: {
                    taskId: identity.execution.taskId,
                    attemptId: identity.execution.attemptId,
                    stepId: identity.execution.stepId,
                    inputSnapshotId: identity.execution.inputSnapshotId,
                    runId: supervisor.runId,
                  },
                },
                async (handle) => {
                  try {
                    const output = await runResearchWorkflow({ ...researchOptions, trace: handle });
                    const latest = output.researchResults.at(-1);
                    handle.update({
                      output: {
                        researchResultId: latest?.id ?? null,
                        decision: output.output.decision,
                        reasonCode:
                          output.output.decision === 'research_paused'
                            ? output.output.reasonCode
                            : null,
                        durationMs: output.metadata.durationMs,
                        turns: output.metadata.turns,
                        modelUsage: output.metadata.modelUsage,
                      },
                    });
                    return output;
                  } catch (error) {
                    handle.update({
                      level: 'ERROR',
                      statusMessage: 'RESEARCH_EXECUTION_FAILED',
                    });
                    throw error;
                  }
                },
              )
            : await runResearchWorkflow(researchOptions);
          await check(identity, controller.signal);
          send(
            200,
            AgentRunResponseSchema.parse({
              protocolVersion: 1,
              runId: supervisor.runId,
              result,
              events: [],
            }),
          );
          return;
        }
        const events: SupervisorEvent[] = [];
        const runOptions: SupervisorRunOptions = {
          env,
          ...(options.observability !== undefined ? { observability: options.observability } : {}),
          limits: supervisor.limits,
          signal: controller.signal,
          acceptedResearchResults: supervisor.acceptedResearchResults,
          onEvent: (event) => {
            if (events.length < 1000) events.push(event);
          },
        };
        if (wantsResearch)
          runOptions.research = createProductionResearch({
            request: supervisor,
            env,
            ...(options.researchWeb ? { webOptions: options.researchWeb } : {}),
            checkRun: (signal) => check(identity, signal),
            callback: async (value: ResearchExecutionCallback, signal) => {
              const result = await fetch(new URL('/internal/v1/research/events', backendUrl), {
                method: 'POST',
                redirect: 'error',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(value),
                signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
              });
              if (!result.ok) {
                await result.body?.cancel();
                throw new ServiceError(409, 'RESEARCH_CALLBACK_REJECTED');
              }
              const data: unknown = await result.json();
              if (
                !data ||
                typeof data !== 'object' ||
                !('accepted' in data) ||
                data.accepted !== true
              )
                throw new ServiceError(409, 'RESEARCH_CALLBACK_REJECTED');
              return data as { accepted: boolean; replayed?: boolean; execute?: boolean };
            },
          });
        const result = await (options.run ?? runSupervisor)(supervisor.context, runOptions);
        await check(identity, controller.signal);
        send(
          200,
          AgentRunResponseSchema.parse({
            protocolVersion: 1,
            runId: supervisor.runId,
            result,
            events,
          }),
        );
      }
    } catch (error) {
      failed = true;
      const known =
        error instanceof ServiceError ||
        error instanceof SupervisorError ||
        error instanceof ContentConfigurationError ||
        error instanceof ContentSkillError ||
        error instanceof ReviewConfigurationError ||
        error instanceof ReviewSkillError ||
        error instanceof GithubHotError;
      send(error instanceof ServiceError ? error.status : 502, {
        error: {
          code: known ? error.code : 'AGENT_EXECUTION_FAILED',
          retryable: false,
          ...(error instanceof SupervisorError && error.diagnostic
            ? { diagnostic: error.diagnostic }
            : {}),
        },
      });
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      response.removeListener('close', disconnected);
      if (key) {
        inFlight.delete(key);
        // A failed dispatch must not hold its run id forever; a completed one keeps it so
        // a replay still receives 409 instead of re-running the model.
        if (failed) used.delete(key);
        else used.set(key, 'completed');
      }
    }
  });
  server.requestTimeout = 30_000; // Request body only; the SDK owns the execution deadline.
  return {
    server,
    async close() {
      closing = true;
      for (const controller of inFlight.values()) controller.abort();
      for (const controller of memorySearchControllers) controller.abort();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
