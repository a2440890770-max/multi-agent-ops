import { isDeepStrictEqual } from 'node:util';
import {
  runEditorialWorkflow,
  type EditorialWorkflowOptions,
} from '../shared/editorial-workflow.js';
import {
  validateContentAcceptedResult,
  validateContentContext,
  validateContentResult,
  type ContentAcceptedResult,
  type ContentContext,
  type ContentResult,
} from '@multi-agent-ops/shared';
import {
  CONTENT_DEFINITION_VERSION,
  ContentConfigurationError,
  prepareContentAgentDefinition,
} from './definition.js';
import { CONTENT_PROMPT_VERSION } from './prompt.js';
import { createContentWritingSkillLibrary } from './skills.js';
import { createContentToolRegistration, type ContentToolOptions } from './tools.js';

export interface ContentIntegrationOptions {
  context: ContentContext;
  maxTurns: number;
  authorizeTool: ContentToolOptions['authorizeTool'];
  memory?: ContentToolOptions['memory'];
  /** No writes; only add host identity. Do not change model content or tool records. */
  assembleResult(request: {
    context: ContentContext;
    result: ContentResult;
    metadata: ContentAcceptedResult['metadata'];
    signal: AbortSignal;
  }): Promise<ContentAcceptedResult>;
  /** The host owns execution-right, immutable-version and idempotency transactions. */
  commitResult(result: ContentAcceptedResult, signal: AbortSignal): Promise<void>;
}

/** Per-step integration; no SDK query, scheduling, model calls or database defaults. */
export function createContentIntegration(options: ContentIntegrationOptions) {
  const context = validateContentContext(options.context);
  if (typeof options.assembleResult !== 'function' || typeof options.commitResult !== 'function')
    throw new ContentConfigurationError(
      'CONTENT_ADAPTER_REQUIRED',
      'Content 需要独立的结果装配及提交适配器。',
    );
  const library = createContentWritingSkillLibrary();
  const prepared = prepareContentAgentDefinition(
    { maxTurns: options.maxTurns, memoryEnabled: Boolean(options.memory) },
    library,
  );
  const tools = createContentToolRegistration({
    context,
    library,
    authorizeTool: options.authorizeTool,
    ...(options.memory ? { memory: options.memory } : {}),
  });
  let commitStarted = false;
  let accepting = false;
  return {
    version: CONTENT_DEFINITION_VERSION,
    definition: prepared.definition,
    tools,
    async acceptResult(request: {
      rawResult: unknown;
      signal: AbortSignal;
    }): Promise<ContentAcceptedResult> {
      request.signal.throwIfAborted();
      if (accepting || commitStarted)
        throw new ContentConfigurationError(
          'CONTENT_RESULT_ALREADY_SUBMITTED',
          '本步骤已在接收或提交结果，不能重复提交。',
        );
      accepting = true;
      try {
        let raw = request.rawResult;
        if (typeof raw === 'string') {
          try {
            raw = JSON.parse(raw);
          } catch {
            throw new ContentConfigurationError(
              'CONTENT_RESULT_INVALID',
              'Content 结果不是完整 JSON。',
            );
          }
        }
        const result = validateContentResult(raw, context);
        if (
          result.outcome === 'generated' &&
          !tools
            .getLoadedSkills()
            .some(
              (skill) =>
                skill.name === 'github-project-writer' &&
                skill.resources.some(
                  (resource) => resource.path === 'references/writing-examples.md',
                ),
            )
        )
          throw new ContentConfigurationError(
            'CONTENT_SKILL_NOT_LOADED',
            '生成 GitHub 项目初稿前必须加载 github-project-writer 并实际读取成功案例。',
          );
        tools.seal();
        const metadata: ContentAcceptedResult['metadata'] = {
          promptVersion: CONTENT_PROMPT_VERSION,
          configVersion: context.runtimeContext.configVersion,
          skills: tools.getLoadedSkills(),
          sharedStandard: prepared.sharedStandard,
          standardsStatus: prepared.sharedStandard ? 'provided' : 'pending',
        };
        const assembled = await options.assembleResult({
          context: structuredClone(context),
          result: structuredClone(result),
          metadata: structuredClone(metadata),
          signal: request.signal,
        });
        request.signal.throwIfAborted();
        const accepted = validateContentAcceptedResult(assembled, context);
        if (
          !isDeepStrictEqual(accepted.result, result) ||
          !isDeepStrictEqual(accepted.metadata, metadata)
        )
          throw new ContentConfigurationError(
            'CONTENT_RESULT_CHANGED',
            '装配器不能改写文案、实际 Skill 加载记录或共享规范状态。',
          );
        request.signal.throwIfAborted();
        commitStarted = true;
        await options.commitResult(structuredClone(accepted), request.signal);
        return accepted;
      } finally {
        accepting = false;
      }
    },
  };
}

/** Content owns result acceptance; the native SDK session engine is shared with Review. */
export function runContentWorkflow(value: unknown, options: EditorialWorkflowOptions) {
  return runEditorialWorkflow(value, options, { content: createContentIntegration });
}
