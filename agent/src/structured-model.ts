import { query } from '@anthropic-ai/claude-agent-sdk';
import type { SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { createModelOptions, readAgentModelConfig } from './model-config.js';
import type { ModelRole } from './model-config.js';
import type { StructuredOutputDiagnostic } from '@multi-agent-ops/shared';

/** Execution failed before a deliverable was accepted; this is not a schema error. */
export class StructuredModelExecutionError extends Error {
  constructor(readonly resultSubtype: SDKResultMessage['subtype'] | null) {
    super(`SDK 调用失败；模型执行未完成（${resultSubtype ?? 'missing_result'}），未采用模型输出。`);
    this.name = 'StructuredModelExecutionError';
  }
}

export class StructuredOutputValidationError extends Error {
  constructor(
    message: string,
    readonly diagnostic: StructuredOutputDiagnostic,
  ) {
    super(message);
    this.name = 'StructuredOutputValidationError';
  }
}

export function validateStructuredResult<T extends z.ZodType>(
  result: Pick<SDKResultMessage, 'subtype' | 'is_error'> & { structured_output?: unknown },
  schema: T,
): z.output<T> {
  const value = result.structured_output;
  const outputType = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  const diagnostic = (
    errorType: StructuredOutputDiagnostic['errorType'],
    issues: StructuredOutputDiagnostic['issues'] = [],
  ): StructuredOutputDiagnostic => ({
    hasStructuredOutput: value !== undefined,
    outputType: ['undefined', 'null', 'array', 'object', 'string', 'number', 'boolean'].includes(
      outputType,
    )
      ? (outputType as StructuredOutputDiagnostic['outputType'])
      : 'undefined',
    errorType,
    issues,
  });
  if (result.subtype !== 'success' || result.is_error) {
    throw new StructuredModelExecutionError(result.subtype);
  }
  if (result.structured_output === undefined) {
    throw new StructuredOutputValidationError(
      'SDK 没有返回 structured_output；普通文本或 JSON 文本不能替代结构化结果。',
      diagnostic('missing_structured_output'),
    );
  }
  const parsed = schema.safeParse(result.structured_output);
  if (!parsed.success) {
    // Report paths and issue codes only, never the rejected content.
    const properties = new Set<string>();
    const visit = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        node.forEach(visit);
        return;
      }
      for (const [key, child] of Object.entries(node)) {
        if (key === 'properties' && child && typeof child === 'object')
          Object.keys(child).forEach((name) => properties.add(name));
        visit(child);
      }
    };
    visit(z.toJSONSchema(schema, { target: 'draft-7' }));
    const issues = parsed.error.issues.slice(0, 20).map((issue) => ({
      path:
        issue.path
          .slice(0, 12)
          .map((part) =>
            typeof part === 'number'
              ? String(part)
              : properties.has(String(part))
                ? String(part)
                : '[unknown-field]',
          )
          .join('.')
          .slice(0, 512) || '$',
      code: issue.code,
    }));
    throw new StructuredOutputValidationError(
      `结构化输出校验失败：${issues.map((i) => `${i.path}:${i.code}`).join(', ')}。`,
      diagnostic('schema_validation_failed', issues),
    );
  }
  return parsed.data;
}

export type ModelRunMetadata = {
  model: string;
  sessionId: string | null;
  initializedModel: string | null;
  resultSubtype: string | null;
  resultIsError: boolean | null;
  apiErrorStatus: number | null;
  turns: number | null;
  structuredToolCalls: number;
  sdkReportedModelNames: string[];
  modelUsage?: { model: string; inputTokens: number; outputTokens: number }[];
  /** Safe protocol diagnostics only: never response text, arguments or raw SDK errors. */
  stopReasons?: string[];
  assistantErrors?: string[];
  assistantMessages?: number;
  toolResultErrors?: number;
  maxOutputTokens?: number;
  maxTurns?: number;
  thinkingTokens?: number;
  structuredOutputDiagnostics?: { call: number; diagnostic: StructuredOutputDiagnostic }[];
};

export async function queryStructured<T extends z.ZodType>(
  prompt: string,
  schema: T,
  options: {
    role?: ModelRole;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    signal?: AbortSignal;
    maxOutputTokens?: number;
    onMetadata?: (metadata: ModelRunMetadata) => void;
    /** Trusted SDK adapter for protocol tests; not exposed to requests. */
    query?: typeof query;
  } = {},
): Promise<{ data: z.output<T>; metadata: ModelRunMetadata }> {
  const runtimeEnv = options.env ?? process.env;
  const config = readAgentModelConfig(runtimeEnv);
  const sdkOptions = createModelOptions(config, options.role, runtimeEnv);
  const timeoutMs = options.timeoutMs ?? 50000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 900000) {
    throw new Error('模型超时必须为 1000—900000 毫秒。');
  }
  const jsonSchema = z.toJSONSchema(schema, { target: 'draft-7' });
  const directory = await mkdtemp(join(tmpdir(), 'multi-agent-ops-model-'));
  const abortController = new AbortController();
  const abort = () => abortController.abort();
  options.signal?.addEventListener('abort', abort, { once: true });
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    abortController.abort();
  }, timeoutMs);
  const metadata: ModelRunMetadata = {
    model: sdkOptions.model!,
    sessionId: null,
    initializedModel: null,
    resultSubtype: null,
    resultIsError: null,
    apiErrorStatus: null,
    turns: null,
    structuredToolCalls: 0,
    sdkReportedModelNames: [],
    stopReasons: [],
    assistantErrors: [],
    assistantMessages: 0,
    toolResultErrors: 0,
    structuredOutputDiagnostics: [],
    maxOutputTokens: options.maxOutputTokens ?? 1024,
    maxTurns: 4,
  };
  let session: ReturnType<typeof query> | undefined;
  let data: z.output<T> | undefined;
  let received = false;
  // Streaming assistant frames often have stop_reason=null; message_delta carries it.
  const recordStop = (reason: string | null | undefined) => {
    const safe = [
      'end_turn',
      'max_tokens',
      'stop_sequence',
      'tool_use',
      'pause_turn',
      'refusal',
      'model_context_window_exceeded',
    ];
    if (reason && metadata.stopReasons!.length < 32)
      metadata.stopReasons!.push(safe.includes(reason) ? reason : 'other');
  };
  try {
    options.signal?.throwIfAborted();
    session = (options.query ?? query)({
      prompt,
      options: {
        ...sdkOptions,
        cwd: directory,
        env: {
          ...sdkOptions.env,
          CLAUDE_CONFIG_DIR: join(directory, 'config'),
          ...(options.maxOutputTokens
            ? { CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(options.maxOutputTokens) }
            : {}),
        },
        systemPrompt: 'Follow the requested schema and return your answer using StructuredOutput.',
        outputFormat: { type: 'json_schema', schema: jsonSchema },
        tools: [],
        allowedTools: ['StructuredOutput'],
        canUseTool: async (name, input) =>
          name === 'StructuredOutput'
            ? { behavior: 'allow', updatedInput: input }
            : { behavior: 'deny', message: '本次仅允许分析提供的文本。' },
        maxTurns: 4,
        includePartialMessages: true,
        abortController,
        // The CLI can log provider responses. Do not forward raw stderr into logs.
        stderr: () => {},
      },
    });
    for await (const message of session) {
      if (message.type === 'system' && message.subtype === 'init') {
        metadata.sessionId = message.session_id;
        metadata.initializedModel = message.model;
      }
      if (message.type === 'stream_event' && message.event.type === 'message_delta')
        recordStop(message.event.delta.stop_reason);
      if (message.type === 'user' && Array.isArray(message.message.content))
        for (const block of message.message.content)
          if (block.type === 'tool_result' && block.is_error) metadata.toolResultErrors!++;
      if (message.type === 'assistant') {
        metadata.assistantMessages!++;
        recordStop(message.message.stop_reason);
        if (message.error && metadata.assistantErrors!.length < 32) {
          const safe = [
            'authentication_failed',
            'billing_error',
            'rate_limit',
            'overloaded',
            'invalid_request',
            'model_not_found',
            'server_error',
            'max_output_tokens',
          ];
          metadata.assistantErrors!.push(safe.includes(message.error) ? message.error : 'unknown');
        }
        for (const block of message.message.content) {
          if (block.type !== 'tool_use') continue;
          if (block.name !== 'StructuredOutput') throw new Error('模型请求了本次未开放的工具。');
          metadata.structuredToolCalls += 1;
          // Observe rejected tool arguments before the SDK hides them in its retry loop.
          // Never accept them as a result or retain their business values.
          try {
            validateStructuredResult(
              { subtype: 'success', is_error: false, structured_output: block.input },
              schema,
            );
          } catch (error) {
            if (!(error instanceof StructuredOutputValidationError)) throw error;
            if (metadata.structuredOutputDiagnostics!.length < 4)
              metadata.structuredOutputDiagnostics!.push({
                call: metadata.structuredToolCalls,
                diagnostic: error.diagnostic,
              });
          }
        }
      }
      if (message.type !== 'result') continue;
      recordStop(message.stop_reason);
      metadata.resultSubtype = message.subtype;
      metadata.resultIsError = message.is_error;
      metadata.apiErrorStatus =
        'api_error_status' in message ? (message.api_error_status ?? null) : null;
      metadata.turns = message.num_turns;
      metadata.sdkReportedModelNames = Object.keys(message.modelUsage ?? {});
      metadata.thinkingTokens = Object.values(message.modelUsage ?? {}).reduce(
        (total, usage) => total + (usage.thinkingTokens ?? 0),
        0,
      );
      metadata.modelUsage = Object.entries(message.modelUsage ?? {}).map(([model, usage]) => ({
        model,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
      }));
      data = validateStructuredResult(message, schema);
      received = true;
    }
    if (!received) throw new StructuredModelExecutionError(null);
    return { data: data as z.output<T>, metadata };
  } catch (error) {
    options.signal?.throwIfAborted();
    if (timedOut) {
      throw new Error('SDK 结构化调用超时；未验收通过。', { cause: error });
    }
    throw error;
  } finally {
    options.signal?.removeEventListener('abort', abort);
    clearTimeout(timeout);
    session?.close();
    await rm(directory, { recursive: true, force: true });
    options.onMetadata?.({ ...metadata });
  }
}
