import {
  ReviewResultSchema,
  validateReviewContext,
  validateReviewResult,
  type ReviewAcceptedResult,
  type ReviewContext,
  type ReviewResult,
} from '@multi-agent-ops/shared';
import {
  prepareReviewAgentDefinition,
  REVIEW_DEFINITION_VERSION,
  ReviewConfigurationError,
  type ReviewAgentDefinition,
} from './definition.js';
import { REVIEW_PROMPT_VERSION } from './prompt.js';

export interface ReviewIntegrationOptions {
  maxTurns: number;
  memoryEnabled?: boolean;
  /** Assemble a host-owned envelope from real records. Must not persist or mutate records. */
  assembleResult(request: {
    context: ReviewContext;
    result: ReviewResult;
    metadata: Pick<ReviewAcceptedResult['metadata'], 'promptVersion' | 'skills'>;
    signal: AbortSignal;
  }): Promise<ReviewAcceptedResult>;
  /** Only called after all checks. The adapter owns transactional execution-right checks. */
  commitResult(result: ReviewAcceptedResult, signal: AbortSignal): Promise<void>;
}

export interface ReviewIntegration {
  version: string;
  definition: ReviewAgentDefinition;
  skillMetadata: { name: string; version: string };
  acceptResult(request: {
    context: ReviewContext;
    rawResult: unknown;
    signal: AbortSignal;
  }): Promise<ReviewAcceptedResult>;
}

/** Supplies the real definition; validation and persistence stay host-owned. */
export function createReviewIntegration(options: ReviewIntegrationOptions): ReviewIntegration {
  const { definition, skillMetadata } = prepareReviewAgentDefinition({
    maxTurns: options.maxTurns,
    memoryEnabled: options.memoryEnabled ?? false,
  });
  if (typeof options.assembleResult !== 'function' || typeof options.commitResult !== 'function')
    throw new ReviewConfigurationError(
      'REVIEW_ADAPTER_REQUIRED',
      'Review 接入必须分别提供无写入的结果装配适配器和提交适配器。',
    );
  return {
    version: REVIEW_DEFINITION_VERSION,
    definition,
    skillMetadata: { ...skillMetadata },
    acceptResult: async (request) => {
      request.signal.throwIfAborted();
      // Parsing produces an isolated snapshot, unaffected by caller edits during await.
      const context = validateReviewContext(request.context);
      let raw: unknown = request.rawResult;
      if (typeof raw === 'string') {
        try {
          raw = JSON.parse(raw);
        } catch {
          throw new ReviewConfigurationError('REVIEW_RESULT_INVALID', 'Review 结果不是完整 JSON。');
        }
      }
      const parsed = ReviewResultSchema.safeParse(raw);
      if (!parsed.success)
        throw new ReviewConfigurationError('REVIEW_RESULT_INVALID', 'Review 结果结构无效。');
      const assembled = await options.assembleResult({
        context: structuredClone(context),
        result: structuredClone(parsed.data),
        metadata: { promptVersion: REVIEW_PROMPT_VERSION, skills: [{ ...skillMetadata }] },
        signal: request.signal,
      });
      request.signal.throwIfAborted();
      const result = validateReviewResult(assembled, context);
      if (JSON.stringify(result.result) !== JSON.stringify(parsed.data))
        throw new ReviewConfigurationError(
          'REVIEW_RESULT_CHANGED',
          '结果装配只能补充宿主信封，不能改写模型审核结论。',
        );
      if (result.metadata.promptVersion !== REVIEW_PROMPT_VERSION)
        throw new ReviewConfigurationError(
          'REVIEW_PROMPT_VERSION_MISMATCH',
          'Review 结果记录的 Prompt 版本与实际定义不一致。',
        );
      const skill = skillMetadata;
      if (
        result.metadata.skills.length !== 1 ||
        result.metadata.skills[0]?.name !== skill.name ||
        result.metadata.skills[0]?.version !== skill.version
      )
        throw new ReviewConfigurationError(
          'REVIEW_SKILL_VERSION_MISMATCH',
          'Review 结果记录的 Skill 与实际加载配置不一致。',
        );
      request.signal.throwIfAborted();
      // Never retry commits here: an adapter failure may have an ambiguous write outcome.
      await options.commitResult(structuredClone(result), request.signal);
      return result;
    },
  };
}
