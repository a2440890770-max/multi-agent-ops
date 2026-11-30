import {
  AnalysisFailureSchema,
  ResearchContractError,
  type AnalysisFailure,
} from '@multi-agent-ops/shared';
import {
  StructuredOutputValidationError,
  StructuredModelExecutionError,
  type ModelRunMetadata,
} from '../../structured-model.js';
import { RepositoryAnalysisError } from './repository-diagnostics.js';
export function analysisFailure(
  error: unknown,
  location: Pick<
    AnalysisFailure,
    'stage' | 'materialId' | 'chunkIndex' | 'completedChunks' | 'totalChunks'
  >,
  metadata?: ModelRunMetadata,
): AnalysisFailure {
  if (error instanceof RepositoryAnalysisError) {
    return AnalysisFailureSchema.parse({
      ...location,
      stage: error.diagnostic.reason === 'scan_failed' ? 'repository_scan' : 'result_validation',
      code:
        error.diagnostic.reason === 'scan_failed'
          ? 'REPOSITORY_SCAN_FAILED'
          : error.diagnostic.reason === 'report_invalid'
            ? 'REPOSITORY_REPORT_INVALID'
            : 'REPOSITORY_ANALYSIS_INCOMPLETE',
      sdkResultSubtype: null,
      apiStatus: null,
      validationCode: null,
      issues: error.diagnostic.issues.map(({ path, code }) => ({ path, code })),
      repository: error.diagnostic,
    });
  }
  const message = error instanceof Error ? error.message : '';
  const status = metadata?.apiErrorStatus;
  const validationCode =
    /^(PROJECT_ANALYSIS_QUOTE_INVALID|PROJECT_ANALYSIS_EMPTY|PROJECT_TRANSCRIPT_QUOTE_INVALID)$/.test(
      message,
    )
      ? message
      : error instanceof ResearchContractError
        ? error.code
        : null;
  const code: AnalysisFailure['code'] =
    status === 402
      ? 'MODEL_BALANCE_INSUFFICIENT'
      : status === 401 || status === 403
        ? 'MODEL_AUTH_FAILED'
        : status === 429
          ? 'MODEL_RATE_LIMITED'
          : /超时|timeout|timed out/i.test(message)
            ? 'MODEL_TIMEOUT'
            : location.stage === 'quote_validation'
              ? 'ANALYSIS_QUOTE_INVALID'
              : location.stage === 'result_validation'
                ? 'ANALYSIS_RESULT_INVALID'
                : error instanceof StructuredOutputValidationError ||
                    (error instanceof Error && error.name === 'ZodError')
                  ? 'MODEL_OUTPUT_INVALID'
                  : 'ANALYSIS_CALL_FAILED';
  const subtype = AnalysisFailureSchema.shape.sdkResultSubtype.safeParse(
    (error instanceof StructuredModelExecutionError
      ? error.resultSubtype
      : metadata?.resultSubtype) ?? null,
  );
  return AnalysisFailureSchema.parse({
    ...location,
    code,
    validationCode,
    sdkResultSubtype: subtype.success ? subtype.data : null,
    apiStatus: typeof status === 'number' && status >= 100 && status <= 599 ? status : null,
    issues: error instanceof StructuredOutputValidationError ? error.diagnostic.issues : [],
  });
}
export const analysisFailureMessages: Record<AnalysisFailure['code'], string> = {
  MODEL_TIMEOUT: '模型分析调用超时',
  MODEL_BALANCE_INSUFFICIENT: '模型余额不足',
  MODEL_AUTH_FAILED: '模型认证或权限失败',
  MODEL_RATE_LIMITED: '模型请求被限流',
  MODEL_OUTPUT_INVALID: '模型结构化输出无效',
  ANALYSIS_QUOTE_INVALID: '分析引用与原文不一致',
  ANALYSIS_RESULT_INVALID: '分析汇总结果校验失败',
  ANALYSIS_CALL_FAILED: '分析调用失败',
  REPOSITORY_REPORT_INVALID: '仓库报告未通过校验',
  REPOSITORY_ANALYSIS_INCOMPLETE: '仓库分析未完成',
  REPOSITORY_SCAN_FAILED: '仓库扫描失败',
};
