import { validateResearchExtractionResult } from '@multi-agent-ops/shared';
import { Agent } from 'undici';
import {
  EditorialRunRequestSchema,
  EditorialRunResponseSchema,
  type EditorialRunRequest,
  AgentRunRequestSchema,
  AgentRunResponseSchema,
  AgentRunCheckSchema,
  GithubHotAcquisitionSchema,
  validateResearchResult,
  validateSupervisorDecision,
  ResearchContractError,
  RepositoryContractError,
  SupervisorDecisionError,
  StructuredOutputDiagnosticSchema,
  type StructuredOutputDiagnostic,
  type AgentRunRequest,
  type AgentRunCheck,
  MemorySyncRequestSchema,
  MemorySyncResultSchema,
  MemoryIndexInspectionRequestSchema,
  MemoryIndexInspectionResultSchema,
  PreferenceExtractionInputSchema,
  PreferenceExtractionOutputSchema,
  type MemorySyncRequest,
  type MemorySyncResult,
  MemoryQueryRequestSchema,
  MemoryIndexSearchResultSchema,
  type MemoryQueryRequest,
  MemoryManagementQuerySchema,
  type MemoryManagementQuery,
} from '@multi-agent-ops/shared';

// Only service-to-service requests use this dispatcher. Their caller already owns
// the execution deadline through AbortSignal; an additional five-minute HTTP
// headers/body timeout must not terminate a valid fifteen-minute Agent run.
const agentDispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 });
const transportTimeouts = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ETIMEDOUT',
]);
function isTimeout(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const detail = current as { name?: unknown; code?: unknown; cause?: unknown };
    if (
      detail.name === 'TimeoutError' ||
      (typeof detail.code === 'string' && transportTimeouts.has(detail.code))
    )
      return true;
    current = detail.cause;
  }
  return false;
}

type AgentFailureContext = ErrorOptions & {
  stage: 'transport' | 'response_schema' | 'scope' | 'research_validation' | 'decision_validation';
  originalCode?: string;
};

export class AgentServiceError extends Error {
  constructor(
    readonly code: string,
    readonly httpStatus: number | null = null,
    readonly diagnostic?: StructuredOutputDiagnostic,
    failure?: AgentFailureContext,
  ) {
    super(code, failure);
    if (failure)
      this.failure = { stage: failure.stage, originalCode: failure.originalCode ?? code };
  }

  readonly failure?: { stage: AgentFailureContext['stage']; originalCode: string };
}
export class AgentClient {
  private readonly baseUrl: URL;
  constructor(
    private options: { baseUrl: string; serviceToken: string; fetch?: typeof globalThis.fetch },
  ) {
    this.baseUrl = new URL(options.baseUrl);
    if (
      !/^[a-f0-9]{64}$/.test(options.serviceToken) ||
      this.baseUrl.username ||
      this.baseUrl.password ||
      this.baseUrl.pathname !== '/' ||
      this.baseUrl.search ||
      this.baseUrl.hash ||
      !(
        this.baseUrl.protocol === 'https:' ||
        (this.baseUrl.protocol === 'http:' &&
          ['127.0.0.1', 'localhost', '[::1]'].includes(this.baseUrl.hostname))
      )
    )
      throw new Error('Agent 服务地址或服务间凭据无效。');
  }
  private async post(path: string, body: unknown, signal: AbortSignal): Promise<unknown> {
    try {
      const init: Omit<RequestInit, 'dispatcher'> & { dispatcher: Agent } = {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          Authorization: `Bearer ${this.options.serviceToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        // Node's bundled undici types may lag the installed dispatcher package.
        // Both implement the same dispatch contract used by native fetch.
        dispatcher: agentDispatcher,
      };
      const response = await (this.options.fetch ?? globalThis.fetch)(
        new URL(path, this.baseUrl),
        init as unknown as RequestInit,
      );
      const reader = response.body?.getReader();
      const chunks: Uint8Array[] = [];
      let length = 0;
      if (reader) {
        try {
          for (;;) {
            const part = await reader.read();
            if (part.done) break;
            length += part.value.length;
            if (length > 16 * 1024 * 1024) throw new AgentServiceError('AGENT_RESPONSE_TOO_LARGE');
            chunks.push(part.value);
          }
        } finally {
          await reader.cancel();
        }
      }
      let data: unknown;
      try {
        data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch (cause) {
        throw new AgentServiceError('AGENT_RESPONSE_INVALID', response.status, undefined, {
          stage: 'response_schema',
          cause,
        });
      }
      if (!response.ok) {
        const code =
          data &&
          typeof data === 'object' &&
          'error' in data &&
          data.error &&
          typeof data.error === 'object' &&
          'code' in data.error &&
          typeof data.error.code === 'string' &&
          /^[A-Z][A-Z0-9_]{1,100}$/.test(data.error.code)
            ? data.error.code
            : 'AGENT_EXECUTION_FAILED';
        const details = StructuredOutputDiagnosticSchema.safeParse(
          data &&
            typeof data === 'object' &&
            'error' in data &&
            data.error &&
            typeof data.error === 'object' &&
            'diagnostic' in data.error
            ? data.error.diagnostic
            : undefined,
        );
        throw new AgentServiceError(
          code,
          response.status,
          details.success ? details.data : undefined,
        );
      }
      return data;
    } catch (error) {
      if (error instanceof AgentServiceError) throw error;
      throw new AgentServiceError(
        signal.aborted
          ? isTimeout(signal.reason)
            ? 'AGENT_REQUEST_TIMEOUT'
            : 'AGENT_REQUEST_CANCELLED'
          : isTimeout(error)
            ? 'AGENT_REQUEST_TIMEOUT'
            : 'AGENT_NETWORK_ERROR',
        null,
        undefined,
        { stage: 'transport', cause: error },
      );
    }
  }
  async memorySyncReady(signal: AbortSignal) {
    const data = await this.post('/internal/v1/memory-sync/ready', {}, signal);
    return !!data && typeof data === 'object' && 'ready' in data && data.ready === true;
  }
  async searchMemoryIndex(value: MemoryQueryRequest, signal: AbortSignal) {
    const request = MemoryQueryRequestSchema.parse(value);
    const data = await this.post('/internal/v1/memory-index/search', request, signal);
    const parsed = MemoryIndexSearchResultSchema.safeParse(data);
    if (!parsed.success) throw new AgentServiceError('MEMORY_SEARCH_RESPONSE_INVALID');
    return parsed.data;
  }
  async searchManagementMemoryIndex(value: MemoryManagementQuery, signal: AbortSignal) {
    const request = MemoryManagementQuerySchema.parse(value);
    const data = await this.post('/internal/v1/memory-index/management-search', request, signal);
    const parsed = MemoryIndexSearchResultSchema.safeParse(data);
    if (!parsed.success) throw new AgentServiceError('MEMORY_SEARCH_RESPONSE_INVALID');
    return parsed.data;
  }
  async extractPreferences(value: unknown, signal: AbortSignal) {
    const input = PreferenceExtractionInputSchema.parse(value);
    return PreferenceExtractionOutputSchema.parse(
      await this.post('/internal/v1/memory-preferences/extract', input, signal),
    );
  }
  async runMemorySync(value: MemorySyncRequest, signal: AbortSignal): Promise<MemorySyncResult> {
    const request = MemorySyncRequestSchema.parse(value);
    const data = await this.post('/internal/v1/memory-sync', request, signal);
    const parsed = MemorySyncResultSchema.safeParse(data);
    if (
      !parsed.success ||
      parsed.data.jobId !== request.jobId ||
      parsed.data.action !== request.action ||
      parsed.data.targetVersion !== request.targetVersion ||
      new Set(parsed.data.entries.map((entry) => `${entry.collection}:${entry.providerId}`))
        .size !== parsed.data.entries.length ||
      (request.action === 'upsert'
        ? !parsed.data.entries.length ||
          parsed.data.entries.some((entry) => entry.contentHash !== request.bodyHash)
        : parsed.data.entries.length !== request.providerIds.length ||
          parsed.data.entries.some(
            (entry) =>
              !request.providerIds.some(
                (expected) =>
                  expected.providerId === entry.providerId &&
                  expected.contentHash === entry.contentHash,
              ),
          ))
    )
      throw new AgentServiceError('MEMORY_SYNC_RESPONSE_INVALID');
    return parsed.data;
  }
  async inspectMemoryIndex(value: unknown, signal: AbortSignal) {
    const request = MemoryIndexInspectionRequestSchema.parse(value);
    const result = MemoryIndexInspectionResultSchema.parse(
      await this.post('/internal/v1/memory-sync/inspect', request, signal),
    );
    if (
      result.jobId !== request.jobId ||
      result.memoryId !== request.memoryId ||
      new Set(result.entries.map((entry) => entry.providerId)).size !== result.entries.length
    )
      throw new AgentServiceError('MEMORY_INSPECTION_RESPONSE_INVALID');
    return result;
  }
  async acquireHotList(value: AgentRunCheck, signal: AbortSignal) {
    const data = await this.post(
      '/internal/v1/github-hot',
      AgentRunCheckSchema.parse(value),
      signal,
    );
    const parsed = GithubHotAcquisitionSchema.safeParse(data);
    if (!parsed.success) throw new AgentServiceError('AGENT_HOT_LIST_INVALID');
    return parsed.data;
  }
  async runEditorial(value: EditorialRunRequest, signal: AbortSignal) {
    const request = EditorialRunRequestSchema.parse(value);
    const response = EditorialRunResponseSchema.parse(
      await this.post('/internal/v1/editorial/runs', request, signal),
    );
    if (
      response.runId !== request.runId ||
      response.result.id !== request.resultId ||
      JSON.stringify(response.result.execution) !== JSON.stringify(request.context.execution)
    )
      throw new AgentServiceError('EDITORIAL_RESULT_SCOPE_INVALID');
    return response;
  }
  async runSupervisor(value: AgentRunRequest, signal: AbortSignal) {
    const request = AgentRunRequestSchema.parse(value);
    const data = await this.post('/internal/v1/supervisor/runs', request, signal);
    const parsed = AgentRunResponseSchema.safeParse(data);
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path;
      const code =
        field?.[0] === 'result' && field[1] === 'researchResults'
          ? 'REPORT_SCHEMA_INVALID'
          : field?.[0] === 'result' && field[1] === 'output'
            ? 'SUPERVISOR_OUTPUT_INVALID'
            : 'AGENT_RESPONSE_INVALID';
      throw new AgentServiceError(code, null, undefined, {
        stage: 'response_schema',
        cause: parsed.error,
      });
    }
    const response = parsed.data;
    const { result } = response;
    const scopeFailure = (originalCode: string) =>
      new AgentServiceError('AGENT_RESULT_SCOPE_INVALID', null, undefined, {
        stage: 'scope',
        originalCode,
      });
    if (
      response.runId !== request.runId ||
      result.metadata.inputSnapshotId !== request.context.execution.inputSnapshotId ||
      result.metadata.configVersion !== request.context.runtimePolicy.configVersion ||
      result.metadata.promptVersion !== request.context.runtimePolicy.promptVersion ||
      result.metadata.toolPolicyVersion !== request.context.runtimePolicy.toolPolicyVersion ||
      response.events.some((event) =>
        Object.entries(request.context.execution).some(
          ([key, value]) => event[key as keyof typeof request.context.execution] !== value,
        ),
      )
    )
      throw scopeFailure('RUN_SCOPE_MISMATCH');
    if (
      result.researchResults.length < request.acceptedResearchResults.length ||
      result.researchResults.length > request.acceptedResearchResults.length + 1
    )
      throw scopeFailure('RESEARCH_RESULT_COUNT_MISMATCH');
    for (const [index, old] of request.acceptedResearchResults.entries())
      if (JSON.stringify(result.researchResults[index]) !== JSON.stringify(old))
        throw scopeFailure('RESEARCH_HISTORY_CHANGED');
    for (const report of result.researchResults) {
      if (
        report.execution.taskId !== request.context.execution.taskId ||
        report.execution.attemptId !== request.context.execution.attemptId ||
        JSON.stringify(report.selectedProject) !== JSON.stringify(request.context.selectedProject)
      )
        throw scopeFailure('RESEARCH_RESULT_SCOPE_MISMATCH');
    }
    const fresh = result.researchResults.length > request.acceptedResearchResults.length;
    const latest = result.researchResults.at(-1);
    if (
      fresh &&
      (!request.research ||
        latest!.authorizationId !== request.context.researchContext.authorizationId ||
        latest!.execution.stepId !== request.context.researchContext.inputs?.stepId)
    )
      throw scopeFailure('RESEARCH_AUTHORIZATION_MISMATCH');
    if (
      result.metadata.researchDispatched !==
      (fresh &&
        (request.context.sourceMode
          ? (!!request.research?.scope.sourcePlan?.repositoryAnalysis ||
              request.context.sourceMode === 'provided') &&
            ('extraction' in latest! || latest!.warnings.some((w) => w.code === 'ANALYSIS_FAILED'))
          : true))
    )
      throw scopeFailure('RESEARCH_DISPATCH_MISMATCH');
    for (const report of result.researchResults) {
      try {
        if ('extraction' in report) validateResearchExtractionResult(report);
        else validateResearchResult(report);
      } catch (cause) {
        if (!(cause instanceof ResearchContractError || cause instanceof RepositoryContractError))
          throw cause;
        throw new AgentServiceError(
          cause.code === 'RESULT_INVALID' ? 'REPORT_SCHEMA_INVALID' : 'REPORT_EVIDENCE_INVALID',
          null,
          undefined,
          { stage: 'research_validation', originalCode: cause.code, cause },
        );
      }
    }
    try {
      validateSupervisorDecision(result.output, request.context, result.researchResults);
    } catch (cause) {
      if (!(cause instanceof SupervisorDecisionError)) throw cause;
      throw new AgentServiceError(cause.code, null, undefined, {
        stage: 'decision_validation',
        cause,
      });
    }
    return response;
  }
}
