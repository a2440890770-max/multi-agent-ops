import {
  MemoryQueryRequestSchema,
  MemoryQueryResultSchema,
  type MemoryQueryRequest,
  type MemoryQueryResult,
  MemoryManagementQuerySchema,
  type MemoryManagementQuery,
  type GovernedMemorySearch,
} from '@multi-agent-ops/shared';
import { AuthError } from '../auth.js';
import { AgentServiceError, type AgentClient } from '../agent-client.js';
import { MemoryQueryService } from './query-service.js';

/** Owns the one retry. Neither the model tool nor the index endpoint retries. */
export class MemorySearchService {
  private managementActive = 0;
  constructor(
    private readonly governance: MemoryQueryService,
    private readonly agent: Pick<AgentClient, 'searchMemoryIndex'> &
      Partial<Pick<AgentClient, 'searchManagementMemoryIndex'>>,
  ) {}

  authorizeManagement(value: unknown) {
    return this.governance.authorizeManagement(MemoryManagementQuerySchema.parse(value));
  }

  async searchManagement(
    value: MemoryManagementQuery,
    signal: AbortSignal,
    requestId: string,
  ): Promise<GovernedMemorySearch> {
    const request = MemoryManagementQuerySchema.parse(value);
    if (this.managementActive >= 32)
      throw new AuthError(503, 'DEPENDENCY_UNAVAILABLE', '记忆搜索繁忙，请稍后再试。');
    this.managementActive++;
    try {
      let candidates: Awaited<ReturnType<AgentClient['searchMemoryIndex']>>['candidates'] = [];
      let status: 'succeeded' | 'unavailable' = 'unavailable';
      for (let attempt = 0; attempt < 2; attempt++) {
        signal.throwIfAborted();
        const permission = await this.governance.authorizeManagement(request);
        if (permission.status !== 'ready') break;
        if (!this.agent.searchManagementMemoryIndex) break;
        try {
          candidates = (await this.agent.searchManagementMemoryIndex(request, signal)).candidates;
          status = 'succeeded';
          break;
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof AgentServiceError && error.code === 'MEMORY_SEARCH_UNAVAILABLE')
            break;
          if (!(
            error instanceof AgentServiceError &&
            [
              'AGENT_NETWORK_ERROR',
              'AGENT_REQUEST_TIMEOUT',
              'MEMORY_SEARCH_TRANSIENT',
              'MEMORY_SEARCH_BUSY',
            ].includes(error.code)
          )) {
            if (error instanceof AgentServiceError)
              throw new AuthError(
                503,
                'DEPENDENCY_UNAVAILABLE',
                '记忆检索未完成，请刷新身份或稍后重试。',
              );
            throw error;
          }
        }
      }
      signal.throwIfAborted();
      const result = await this.governance.resolveManagement(request, { status, candidates });
      await this.governance.auditManagement(request, requestId);
      return result;
    } finally {
      this.managementActive--;
    }
  }

  authorize(value: unknown) {
    const request = MemoryQueryRequestSchema.parse(value);
    return this.governance.authorize(request.execution);
  }

  async search(value: unknown, signal: AbortSignal): Promise<MemoryQueryResult> {
    const request: MemoryQueryRequest = MemoryQueryRequestSchema.parse(value);
    let searchAttempts = 0;
    let candidates: Awaited<ReturnType<AgentClient['searchMemoryIndex']>>['candidates'] = [];
    let status: 'succeeded' | 'unavailable' = 'unavailable';
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted();
      const permission = await this.governance.authorize(request.execution);
      if (permission.status !== 'ready')
        return { items: [], semanticUnavailable: false, reason: permission.status, searchAttempts };
      searchAttempts++;
      try {
        candidates = (await this.agent.searchMemoryIndex(request, signal)).candidates;
        status = 'succeeded';
        break;
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof AgentServiceError && error.code === 'MEMORY_SEARCH_UNAVAILABLE') break;
        // Authorization/schema/configuration failures are never retried or masked as no hits.
        const transient =
          error instanceof AgentServiceError &&
          (error.code === 'AGENT_NETWORK_ERROR' ||
            error.code === 'AGENT_REQUEST_TIMEOUT' ||
            error.code === 'MEMORY_SEARCH_TRANSIENT' ||
            error.code === 'MEMORY_SEARCH_BUSY');
        if (!transient) throw error;
      }
    }
    signal.throwIfAborted();
    const result = await this.governance.resolve({
      ...(request.deliveryId ? { deliveryId: request.deliveryId } : {}),
      execution: request.execution,
      search: { status, candidates },
    });
    return MemoryQueryResultSchema.parse({
      ...result,
      searchAttempts,
      items: result.items.map(({ memory, score }) => ({
        id: memory.id,
        version: memory.version,
        body: memory.body,
        scope: memory.scope,
        applicability: memory.applicability,
        evidenceRefs: memory.evidenceRefs,
        uncertainties: memory.uncertainties,
        confirmation: {
          actorId: memory.confirmedBy,
          at: memory.confirmedAt,
          reason: memory.confirmationReason,
        },
        score,
      })),
    });
  }
}
