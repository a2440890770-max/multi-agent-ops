import type { FastifyInstance } from 'fastify';
import {
  endpoints,
  getOpenApiDocument,
  RESEARCH_COMMAND_BODY_LIMIT,
  SelectProjectAndAuthorizeResearchSchema,
  RetryResearchAndAuthorizeSchema,
  SubmitMaterialsAndAuthorizeResearchSchema,
  AcceptResearchGapsSchema,
  CreateMemoryPreferenceSchema,
  SaveMemoryCandidateSchema,
  ConfirmMemoryCandidateSchema,
  SetMemoryAvailabilitySchema,
  DeleteMemorySchema,
  MemoryManagementSearchSchema,
  MemoryManagementQuerySchema,
} from '@multi-agent-ops/shared';
import type {
  ApiError,
  OperationBodies,
  OperationParams,
  OperationQueries,
} from '@multi-agent-ops/shared';
import { authOperations } from './auth-routes.js';
import { registerBusinessAuthorization } from './authorization.js';
import { AuthError } from './auth.js';
import type { AuthService } from './auth.js';
import type { TaskService } from './task-service.js';
import { editorialOperations } from './editorial-service.js';
import type { MemoryWriteService, MemoryWriteOperation } from './memory/write-service.js';
import type { MemorySearchService } from './memory/search-service.js';
import { browserSessionOperations } from './publishing/browser-session-service.js';
import type { BrowserSessionService } from './publishing/browser-session-service.js';
import type { BrowserSessionAction } from '@multi-agent-ops/shared';
import {
  BrowserPublishSchema,
  BrowserPublicationCommandSchema,
  PublicationOrderSchema,
  PublicationPreviewSchema,
} from '@multi-agent-ops/shared';
import {
  browserPublicationOperations,
  type BrowserPublicationService,
} from './publishing/publication-service.js';

const researchRequests = {
  orderPublicationAssets: PublicationOrderSchema,
  confirmPublicationPreview: PublicationPreviewSchema,
  createBrowserPublication: BrowserPublishSchema,
  commandBrowserPublication: BrowserPublicationCommandSchema,
  searchMemories: MemoryManagementSearchSchema,
  createMemoryPreference: CreateMemoryPreferenceSchema,
  saveMemoryCandidate: SaveMemoryCandidateSchema,
  confirmMemory: ConfirmMemoryCandidateSchema,
  setMemoryAvailability: SetMemoryAvailabilitySchema,
  deleteMemory: DeleteMemorySchema,
  selectProjectAndAuthorizeResearch: SelectProjectAndAuthorizeResearchSchema,
  retryResearchAndAuthorize: RetryResearchAndAuthorizeSchema,
  submitMaterialsAndAuthorizeResearch: SubmitMaterialsAndAuthorizeResearchSchema,
  acceptResearchGapsAndContinue: AcceptResearchGapsSchema,
};

export function registerContractRoutes(
  app: FastifyInstance,
  auth: AuthService | undefined,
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
  >,
  memory?: MemoryWriteService,
  memorySearch?: MemorySearchService,
  browserSessions?: Pick<BrowserSessionService, 'get' | 'command'>,
  browserPublications?: BrowserPublicationService,
) {
  app.get('/api/v1/openapi.json', async () => getOpenApiDocument());
  app.register(async (business) => {
    registerBusinessAuthorization(business, auth);
    business.get(
      '/api/v1/tasks/:taskId/publication-assets/:assetId/file',
      { config: { requiredRoles: ['admin', 'operator'] } },
      async (request, reply) => {
        if (!browserPublications || !request.authSession)
          throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '发布素材服务尚未配置。');
        const { taskId, assetId } = request.params as { taskId: string; assetId: string };
        if (!/^[a-f0-9-]{36}$/.test(taskId) || !/^[a-f0-9-]{36}$/.test(assetId))
          throw new AuthError(404, 'NOT_FOUND', '图片不存在。');
        const file = await browserPublications.file(request.authSession.member, taskId, assetId);
        return reply
          .type(file.metadata.mimeType)
          .header('content-disposition', 'inline')
          .header('x-content-type-options', 'nosniff')
          .send(file.bytes);
      },
    );
    for (const endpoint of endpoints) {
      if (authOperations.has(endpoint.operationId)) continue;
      business.route({
        method: endpoint.method,
        url: `/api/v1${endpoint.path}`,
        config: { requiredRoles: endpoint.roles },
        ...(endpoint.operationId === 'uploadPublicationAsset'
          ? { bodyLimit: 22 * 1024 * 1024 }
          : {}),
        ...(endpoint.operationId in researchRequests
          ? {
              bodyLimit: RESEARCH_COMMAND_BODY_LIMIT,
              // Validate before AJV's general coercion: authorization must be JSON true.
              preValidation: async (request) => {
                const result = researchRequests[
                  endpoint.operationId as keyof typeof researchRequests
                ].safeParse(request.body);
                if (!result.success)
                  throw new AuthError(
                    400,
                    'VALIDATION_ERROR',
                    '请求字段或授权范围无效。',
                    undefined,
                    {
                      conflict: null,
                      fieldErrors: result.error.issues.map((issue) => ({
                        field: `body/${issue.path.join('/')}`,
                        message: issue.message,
                      })),
                    },
                  );
              },
            }
          : {}),
        schema: {
          ...(endpoint.body ? { body: endpoint.body } : {}),
          ...(endpoint.query ? { querystring: endpoint.query } : {}),
          ...(endpoint.method !== 'GET' && endpoint.operationId !== 'searchMemories'
            ? {
                headers: {
                  type: 'object',
                  properties: {
                    'idempotency-key': { type: 'string', minLength: 16, maxLength: 128 },
                  },
                  required: ['idempotency-key'],
                },
              }
            : {}),
          params: {
            type: 'object',
            properties: Object.fromEntries(
              [...endpoint.path.matchAll(/:([A-Za-z]+)/g)].map((m) => [
                m[1],
                { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' },
              ]),
            ),
            additionalProperties: false,
          },
        },
        handler: async (request, reply) => {
          if (browserPublicationOperations.has(endpoint.operationId)) {
            if (!browserPublications || !request.authSession)
              throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '浏览器发布服务尚未配置。');
            const actor = request.authSession.member,
              { taskId } = request.params as { taskId: string };
            if (endpoint.operationId === 'getBrowserPublication')
              return {
                data: await browserPublications.get(actor, taskId),
                meta: { requestId: request.id, replayed: false },
              };
            const key = request.headers['idempotency-key'] as string;
            let data;
            if (endpoint.operationId === 'uploadPublicationAsset') {
              let metadata: unknown,
                bytes: Buffer | undefined,
                name = '';
              for await (const part of request.parts()) {
                if (
                  part.type === 'field' &&
                  part.fieldname === 'metadata' &&
                  typeof part.value === 'string'
                ) {
                  try {
                    metadata = JSON.parse(part.value);
                  } catch {
                    throw new AuthError(400, 'VALIDATION_ERROR', '图片元数据无效。');
                  }
                } else if (part.type === 'file' && part.fieldname === 'file') {
                  bytes = await part.toBuffer();
                  name = part.filename;
                } else
                  throw new AuthError(400, 'VALIDATION_ERROR', '只接受 metadata 和单张 file。');
              }
              if (!bytes || !metadata)
                throw new AuthError(400, 'VALIDATION_ERROR', '需要图片和当前版本元数据。');
              data = await browserPublications.upload(actor, taskId, key, metadata, bytes, name);
            } else
              data = await browserPublications.command(
                actor,
                taskId,
                key,
                endpoint.operationId,
                request.body,
              );
            return reply
              .code(202)
              .send({ data: data.data, meta: { requestId: request.id, replayed: data.replayed } });
          }
          if (browserSessionOperations.has(endpoint.operationId)) {
            if (!browserSessions)
              throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '本机发布浏览器服务尚未配置。');
            if (!request.authSession) throw new AuthError(401, 'UNAUTHENTICATED', '请重新登录。');
            const actor = request.authSession.member;
            const { accountId } = request.params as { accountId: string };
            if (endpoint.operationId === 'getBrowserSession')
              return {
                data: await browserSessions.get({ actor, accountId }),
                meta: { requestId: request.id, replayed: false },
              };
            const result = await browserSessions.command({
              actor,
              accountId,
              operation: endpoint.operationId as BrowserSessionAction,
              body: request.body as {
                expectedRegistrationVersion: number;
                expectedSessionId: string | null;
              },
              key: request.headers['idempotency-key'] as string,
              requestId: request.id,
            });
            return reply.code(202).send({
              data: result.data,
              meta: { requestId: request.id, replayed: result.replayed },
            });
          }
          if (endpoint.operationId === 'getTaskMemoryContext') {
            if (!memory || !request.authSession)
              throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '记忆服务尚未配置。');
            const data = await memory.context({
              actor: request.authSession.member,
              taskId: (request.params as { taskId: string }).taskId,
              query: request.query,
            });
            return { data, meta: { requestId: request.id, replayed: false } };
          }
          if (endpoint.operationId === 'searchMemories') {
            if (!memorySearch || !request.authSession)
              throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '记忆搜索服务尚未配置。');
            const { id, teamId, role, version } = request.authSession.member;
            const value = MemoryManagementQuerySchema.parse({
              actor: { id, teamId, role, version },
              input: request.body,
            });
            const controller = new AbortController();
            const disconnected = () => {
              if (!reply.raw.writableEnded) controller.abort();
            };
            reply.raw.once('close', disconnected);
            const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(55_000)]);
            try {
              const data = await memorySearch.searchManagement(value, signal, request.id);
              return { data, meta: { requestId: request.id, replayed: false } };
            } catch (error) {
              if (signal.aborted)
                throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '记忆搜索超时或已取消。');
              throw error;
            } finally {
              reply.raw.removeListener('close', disconnected);
            }
          }
          if (endpoint.operationId === 'checkMemoryIndexes') {
            if (!memory || !request.authSession)
              throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '记忆服务尚未配置。');
            const result = await memory.checkIndexes({
              actor: request.authSession.member,
              accountId: (request.body as { accountId: string }).accountId,
              key: request.headers['idempotency-key'] as string,
              requestId: request.id,
            });
            return reply.code(202).send({
              data: result.data,
              meta: { requestId: request.id, replayed: result.replayed },
            });
          }
          if (endpoint.operationId === 'listMemories' || endpoint.operationId === 'getMemory') {
            if (!memory || !request.authSession)
              throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '记忆服务尚未配置。');
            const data =
              endpoint.operationId === 'listMemories'
                ? await memory.list({ actor: request.authSession.member, query: request.query })
                : await memory.get({
                    actor: request.authSession.member,
                    memoryId: (request.params as { memoryId: string }).memoryId,
                  });
            return { data, meta: { requestId: request.id, replayed: false } };
          }
          if (endpoint.operationId === 'getPreferenceSuggestions') {
            if (!memory || !request.authSession)
              throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '记忆服务尚未配置。');
            return {
              data: await memory.suggestions({
                taskId: (request.params as { taskId: string }).taskId,
                actor: request.authSession.member,
              }),
              meta: { requestId: request.id, replayed: false },
            };
          }
          if (
            [
              'createMemoryPreference',
              'saveMemoryCandidate',
              'confirmMemory',
              'setMemoryAvailability',
              'deleteMemory',
            ].includes(endpoint.operationId)
          ) {
            if (!memory || !request.authSession)
              throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '记忆服务尚未配置。');
            const params = request.params as { taskId?: string; memoryId?: string };
            const result = await memory.write({
              operation: endpoint.operationId as MemoryWriteOperation,
              body: request.body,
              actor: request.authSession.member,
              key: request.headers['idempotency-key'] as string,
              requestId: request.id,
              ...params,
            });
            return reply
              .code(
                ['setMemoryAvailability', 'deleteMemory'].includes(endpoint.operationId)
                  ? 200
                  : 201,
              )
              .send({
                data: result.data,
                meta: { requestId: request.id, replayed: result.replayed },
              });
          }
          if (
            ['listResearchResults', 'getResearchResult', 'getResearchSubmission'].includes(
              endpoint.operationId,
            )
          ) {
            if (!tasks || !request.authSession)
              throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '研究查询服务尚未配置。');
            const params = request.params as {
              taskId: string;
              resultId: string;
              submissionId: string;
            };
            const context = { taskId: params.taskId, actor: request.authSession.member };
            const data =
              endpoint.operationId === 'listResearchResults'
                ? await tasks.listResearchResults({
                    ...context,
                    query: request.query as OperationQueries['listResearchResults'],
                  })
                : endpoint.operationId === 'getResearchResult'
                  ? await tasks.getResearchResult({ ...context, resultId: params.resultId })
                  : await tasks.getResearchSubmission({
                      ...context,
                      submissionId: params.submissionId,
                    });
            return { data, meta: { requestId: request.id, replayed: false } };
          }
          if (endpoint.operationId === 'acceptResearchGapsAndContinue') {
            if (!tasks) throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '研究服务尚未配置。');
            if (!request.authSession) throw new AuthError(401, 'UNAUTHENTICATED', '请重新登录。');
            const result = await tasks.acceptResearchGaps({
              taskId: (request.params as { taskId: string }).taskId,
              actor: request.authSession.member,
              key: request.headers['idempotency-key'] as string,
              requestId: request.id,
              body: request.body as OperationBodies['acceptResearchGapsAndContinue'],
            });
            return reply.code(202).send({
              data: result.data,
              meta: { requestId: request.id, replayed: result.replayed },
            });
          }
          if (
            [
              'selectProjectAndAuthorizeResearch',
              'retryResearchAndAuthorize',
              'submitMaterialsAndAuthorizeResearch',
            ].includes(endpoint.operationId)
          ) {
            if (!tasks) throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '研究服务尚未配置。');
            if (!request.authSession) throw new AuthError(401, 'UNAUTHENTICATED', '请重新登录。');
            const common = {
              taskId: (request.params as { taskId: string }).taskId,
              actor: request.authSession.member,
              key: request.headers['idempotency-key'] as string,
              requestId: request.id,
            };
            const result = await tasks.researchCommand(
              endpoint.operationId === 'selectProjectAndAuthorizeResearch'
                ? {
                    ...common,
                    operation: 'selectProjectAndAuthorizeResearch',
                    body: request.body as OperationBodies['selectProjectAndAuthorizeResearch'],
                  }
                : endpoint.operationId === 'retryResearchAndAuthorize'
                  ? {
                      ...common,
                      operation: 'retryResearchAndAuthorize',
                      body: request.body as OperationBodies['retryResearchAndAuthorize'],
                    }
                  : {
                      ...common,
                      operation: 'submitMaterialsAndAuthorizeResearch',
                      body: request.body as OperationBodies['submitMaterialsAndAuthorizeResearch'],
                    },
            );
            return reply.code(202).send({
              data: result.data,
              meta: { requestId: request.id, replayed: result.replayed },
            });
          }
          if (
            ['getAccountRegistration', 'registerAccount', 'getManualPublicationEntry'].includes(
              endpoint.operationId,
            )
          ) {
            if (!tasks)
              throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '目标账号服务尚未配置。');
            if (!request.authSession) throw new AuthError(401, 'UNAUTHENTICATED', '请重新登录。');
            const actor = request.authSession.member;
            if (endpoint.operationId === 'getManualPublicationEntry') {
              const data = await tasks.manualPublicationEntry({
                ...(request.params as OperationParams['getManualPublicationEntry']),
                actor,
              });
              return { data, meta: { requestId: request.id, replayed: false } };
            }
            const result = await tasks.accountRegistration({
              operation: endpoint.operationId as 'getAccountRegistration' | 'registerAccount',
              actor,
              body: request.body as OperationBodies['registerAccount'],
              key: request.headers['idempotency-key'] as string,
              requestId: request.id,
            });
            return {
              data: result.data,
              meta: { requestId: request.id, replayed: result.replayed },
            };
          }
          if (
            [
              'publishContent',
              'getPublication',
              'listPublications',
              'backfillPublication',
              'verifyPublication',
              'retryPublication',
            ].includes(endpoint.operationId)
          ) {
            if (!tasks)
              throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '发布交接服务尚未配置。');
            if (!request.authSession) throw new AuthError(401, 'UNAUTHENTICATED', '请重新登录。');
            const actor = request.authSession.member;
            const { taskId, operationId } = request.params as OperationParams['getPublication'];
            if (endpoint.operationId === 'retryPublication') {
              const result = await tasks.retryPublication({
                taskId,
                operationId,
                actor,
                body: request.body as OperationBodies['retryPublication'],
                key: request.headers['idempotency-key'] as string,
                requestId: request.id,
              });
              return reply.code(202).send({
                data: result.data,
                meta: { requestId: request.id, replayed: result.replayed },
              });
            }
            if (['backfillPublication', 'verifyPublication'].includes(endpoint.operationId)) {
              const result = await tasks.publicationResult({
                taskId,
                operationId,
                actor,
                kind: endpoint.operationId === 'backfillPublication' ? 'backfill' : 'verification',
                body: request.body as OperationBodies['backfillPublication'],
                key: request.headers['idempotency-key'] as string,
                requestId: request.id,
              });
              return reply.code(202).send({
                data: result.data,
                meta: { requestId: request.id, replayed: result.replayed },
              });
            }
            if (endpoint.operationId === 'publishContent') {
              const result = await tasks.publish({
                taskId,
                actor,
                body: request.body as OperationBodies['publishContent'],
                key: request.headers['idempotency-key'] as string,
                requestId: request.id,
              });
              return reply.code(202).send({
                data: result.data,
                meta: { requestId: request.id, replayed: result.replayed },
              });
            }
            const data =
              endpoint.operationId === 'getPublication'
                ? await tasks.getPublication({ taskId, operationId, actor })
                : await tasks.listPublications({
                    taskId,
                    actor,
                    query: request.query as OperationQueries['listPublications'],
                  });
            return { data, meta: { requestId: request.id, replayed: false } };
          }
          if (endpoint.operationId === 'terminateTask') {
            if (!tasks)
              throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '任务终止服务尚未配置。');
            if (!request.authSession) throw new AuthError(401, 'UNAUTHENTICATED', '请重新登录。');
            const result = await tasks.terminate({
              taskId: (request.params as OperationParams['terminateTask']).taskId,
              actor: request.authSession.member,
              body: request.body as OperationBodies['terminateTask'],
              key: request.headers['idempotency-key'] as string,
              requestId: request.id,
            });
            return reply.code(202).send({
              data: result.data,
              meta: { requestId: request.id, replayed: result.replayed },
            });
          }
          if (editorialOperations.has(endpoint.operationId)) {
            if (!tasks)
              throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '人工编辑审核服务尚未配置。');
            if (!request.authSession) throw new AuthError(401, 'UNAUTHENTICATED', '请重新登录。');
            const result = await tasks.editorial({
              operation: endpoint.operationId,
              actor: request.authSession.member,
              params: request.params as Record<string, string>,
              query: request.query as Record<string, unknown>,
              body: request.body,
              key: request.headers['idempotency-key'] as string,
              requestId: request.id,
            });
            return reply.code(result.status).send({
              data: result.data,
              meta: { requestId: request.id, replayed: result.replayed },
            });
          }
          if (
            ['startTask', 'retryTask', 'stopAttempt', 'taskHistory', 'clarifyTask'].includes(
              endpoint.operationId,
            )
          ) {
            if (!tasks) throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '执行服务尚未配置。');
            if (!request.authSession)
              throw new AuthError(401, 'UNAUTHENTICATED', '登录已失效，请重新登录。');
            const { taskId } = request.params as { taskId: string };
            const actor = request.authSession.member;
            if (endpoint.operationId === 'taskHistory') {
              const data = await tasks.history({
                taskId,
                actor,
                query: request.query as OperationQueries['taskHistory'],
              });
              return { data, meta: { requestId: request.id, replayed: false } };
            }
            const context = {
              taskId,
              actor,
              key: request.headers['idempotency-key'] as string,
              requestId: request.id,
            };
            const result =
              endpoint.operationId === 'startTask'
                ? await tasks.start({
                    ...context,
                    body: request.body as OperationBodies['startTask'],
                  })
                : endpoint.operationId === 'retryTask'
                  ? await tasks.retry({
                      ...context,
                      body: request.body as OperationBodies['retryTask'],
                    })
                  : endpoint.operationId === 'clarifyTask'
                    ? await tasks.clarify({
                        ...context,
                        body: request.body as OperationBodies['clarifyTask'],
                      })
                    : await tasks.stop({
                        ...context,
                        attemptId: (request.params as OperationParams['stopAttempt']).attemptId,
                        body: request.body as OperationBodies['stopAttempt'],
                      });
            return reply.code(202).send({
              data: result.data,
              meta: { requestId: request.id, replayed: result.replayed },
            });
          }
          if (endpoint.operationId === 'listTasks') {
            if (!tasks)
              throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '任务查询服务尚未配置。');
            if (!request.authSession)
              throw new AuthError(401, 'UNAUTHENTICATED', '登录已失效，请重新登录。');
            const data = await tasks.list({
              query: request.query as OperationQueries['listTasks'],
              actor: request.authSession.member,
            });
            return { data, meta: { requestId: request.id, replayed: false } };
          }
          if (endpoint.operationId === 'getTask') {
            if (!tasks)
              throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '任务查询服务尚未配置。');
            if (!request.authSession)
              throw new AuthError(401, 'UNAUTHENTICATED', '登录已失效，请重新登录。');
            const { taskId } = request.params as OperationParams['getTask'];
            const data = await tasks.get({ taskId, actor: request.authSession.member });
            return { data, meta: { requestId: request.id, replayed: false } };
          }
          if (endpoint.operationId === 'createTask') {
            if (!tasks)
              throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '任务保存服务尚未配置。');
            if (!request.authSession)
              throw new AuthError(401, 'UNAUTHENTICATED', '登录已失效，请重新登录。');
            const result = await tasks.create({
              body: request.body as OperationBodies['createTask'],
              actor: request.authSession.member,
              key: request.headers['idempotency-key'] as string,
              requestId: request.id,
            });
            return reply.code(201).send({
              data: result.data,
              meta: { requestId: request.id, replayed: result.replayed },
            });
          }
          const body: ApiError = {
            error: {
              code: 'NOT_IMPLEMENTED',
              message: `${endpoint.summary}：D1 契约已定义，业务能力尚未实现`,
              retryable: false,
              fieldErrors: [],
              conflict: null,
              operationId: null,
              dispatchId: null,
            },
            meta: { requestId: request.id },
          };
          return reply.code(501).send(body);
        },
      });
    }
  });
}
