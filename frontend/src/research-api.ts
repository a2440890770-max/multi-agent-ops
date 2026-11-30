import {
  ResearchAcceptedResultSchema,
  ResearchExtractionResultSchema,
  SelectedProjectSchema,
  SelectProjectAndAuthorizeResearchSchema,
  RetryResearchAndAuthorizeSchema,
  SubmitMaterialsAndAuthorizeResearchSchema,
  AcceptResearchGapsSchema,
  type OperationBodies,
  type ResearchCommandResult,
  type ResponseModels,
} from '@multi-agent-ops/shared';
import { request, validDetail } from './task-api.js';

export type ResearchAction =
  | { kind: 'selection'; body: OperationBodies['selectProjectAndAuthorizeResearch'] }
  | { kind: 'retry'; body: OperationBodies['retryResearchAndAuthorize'] }
  | { kind: 'supplement'; body: OperationBodies['submitMaterialsAndAuthorizeResearch'] };
const schemas = {
  selection: SelectProjectAndAuthorizeResearchSchema,
  retry: RetryResearchAndAuthorizeSchema,
  supplement: SubmitMaterialsAndAuthorizeResearchSchema,
};
export function validResearchAction(value: ResearchAction) {
  return !!value && value.kind in schemas && schemas[value.kind].safeParse(value.body).success;
}
export function researchCommand(taskId: string, action: ResearchAction, csrf: string, key: string) {
  const path = {
    selection: 'project-selection',
    retry: 'research-attempt-retries',
    supplement: 'research-supplements',
  }[action.kind];
  return request(
    `/api/v1/tasks/${encodeURIComponent(taskId)}/${path}`,
    { body: action.body, csrf, key, successStatus: 202 },
    (data): data is ResearchCommandResult =>
      !!data &&
      typeof data === 'object' &&
      'task' in data &&
      validDetail(data.task) &&
      'authorization' in data &&
      !!data.authorization &&
      typeof data.authorization === 'object' &&
      'id' in data.authorization &&
      typeof data.authorization.id === 'string' &&
      'attemptId' in data.authorization &&
      data.authorization.attemptId === data.task.task.currentAttemptId &&
      'mode' in data.authorization &&
      data.authorization.mode === (action.kind === 'supplement' ? 'supplement' : 'initial') &&
      'baseResultId' in data.authorization &&
      data.authorization.baseResultId ===
        (action.kind === 'supplement' ? action.body.baseResultId : null) &&
      'consumedAt' in data.authorization &&
      data.authorization.consumedAt === null &&
      'selection' in data &&
      SelectedProjectSchema.safeParse(data.selection).success &&
      'submissionId' in data &&
      (data.submissionId === null || typeof data.submissionId === 'string'),
  );
}
/** 接受剩余核心缺口并继续正文交接；返回重新排队后的任务详情。 */
export function acceptResearchGaps(
  taskId: string,
  body: OperationBodies['acceptResearchGapsAndContinue'],
  csrf: string,
  key: string,
) {
  const parsed = AcceptResearchGapsSchema.safeParse(body);
  if (!parsed.success) throw new Error('接受缺口的请求无效。');
  return request(
    `/api/v1/tasks/${encodeURIComponent(taskId)}/research-gap-acceptances`,
    { body: parsed.data, csrf, key, successStatus: 202 },
    (data): data is ResponseModels['TaskDetail'] => validDetail(data),
  );
}
export async function listResearchResults(
  taskId: string,
  attemptId: string,
  signal: AbortSignal,
  cursor?: string,
) {
  const query = new URLSearchParams({ attemptId, limit: '20', ...(cursor ? { cursor } : {}) });
  const response = await request(
    `/api/v1/tasks/${encodeURIComponent(taskId)}/research-results?${query}`,
    { signal },
    (value): value is ResponseModels['ResearchResults'] =>
      !!value &&
      typeof value === 'object' &&
      'items' in value &&
      Array.isArray(value.items) &&
      value.items.every(
        (r: unknown) =>
          !!r &&
          typeof r === 'object' &&
          'id' in r &&
          typeof r.id === 'string' &&
          'attemptId' in r &&
          r.attemptId === attemptId &&
          'version' in r &&
          Number.isSafeInteger(r.version),
      ) &&
      'nextCursor' in value &&
      (value.nextCursor === null || typeof value.nextCursor === 'string'),
  );
  return response.data;
}
export async function getResearchResult(taskId: string, resultId: string, signal: AbortSignal) {
  const response = await request(
    `/api/v1/tasks/${encodeURIComponent(taskId)}/research-results/${encodeURIComponent(resultId)}`,
    { signal },
    (value): value is ResponseModels['ResearchResult'] =>
      ResearchAcceptedResultSchema.safeParse(value).success ||
      ResearchExtractionResultSchema.safeParse(value).success,
  );
  if (response.data.id !== resultId || response.data.execution.taskId !== taskId)
    throw new Error('报告归属不匹配，请重新读取。');
  return response.data;
}
