import {
  ContentPlanSchema,
  type AgentStep,
  type ContentVersion,
  type ExecutionAttempt,
} from '@multi-agent-ops/shared';
import { executionAttempts, executionSteps, taskContents } from './schema.js';

export const mockStages = [
  { role: 'supervisor', label: '检查原始要求' },
  { role: 'research', label: '模拟研究资料' },
  { role: 'content', label: '模拟生成文案' },
  { role: 'review', label: '模拟检查产出' },
] as const;
export const activeAttempt = (status: string) =>
  [
    'queued',
    'running',
    'awaiting_clarification',
    'awaiting_selection',
    'awaiting_materials',
    'awaiting_analysis',
    'awaiting_research_retry',
    'awaiting_content',
  ].includes(status);

const responsePlanSchema = ContentPlanSchema.strip();

export function attemptModel(row: typeof executionAttempts.$inferSelect): ExecutionAttempt {
  return {
    id: row.id,
    taskId: row.taskId,
    attemptNo: row.attemptNo,
    status: row.status,
    currentStep: row.currentStep,
    autoRevisionCount: row.autoRevisionCount,
    configVersion: row.configVersion,
    executorMode: row.executorMode,
    simulationScenario: row.simulationScenario,
    requestedBy: row.requestedBy,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    cancelScope: row.cancelScope,
    cancelRequestedAt: row.cancelRequestedAt?.toISOString() ?? null,
    cancelRequestedBy: row.cancelRequestedBy,
    cancelReason: row.cancelReason,
    stoppedAt: row.stoppedAt?.toISOString() ?? null,
    error: row.error,
    traceUrl: row.langfuseTraceUrl,
    control: {
      limits: row.executionLimits,
      activeElapsedMs: row.activeElapsedMs,
      activeSince: row.activeSince?.toISOString() ?? null,
    },
  };
}

export function contentModel(row: typeof taskContents.$inferSelect): ContentVersion {
  return {
    id: row.id,
    taskId: row.taskId,
    originAttemptId: row.originAttemptId,
    parentVersionId: row.parentVersionId,
    versionNo: row.versionNo,
    body: row.body,
    plan: row.plan ? responsePlanSchema.parse(row.plan) : null,
    planHash: row.planHash,
    revisionRound: row.revisionRound,
    contentHash: row.contentHash,
    sourceKind: row.sourceKind,
    revisionRoundId: null,
    sourceRefs: row.plan
      ? [{ id: row.selectionId!, label: row.plan.projectName, url: row.plan.projectLink }]
      : [],
    usedMemoryRefs: row.usedMemoryRefs,
    memoryInvalidatedAt: row.memoryInvalidatedAt?.toISOString() ?? null,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

export function stepModel(row: typeof executionSteps.$inferSelect, outputId?: string): AgentStep {
  const output = row.validatedOutput;
  const editorialOutput = output && 'result' in output ? output : null;
  return {
    id: row.id,
    attemptId: row.attemptId,
    reviewCycleId: row.reviewCycleId,
    role: row.role,
    status: row.status,
    inputVersionRefs: row.inputSnapshotId ? [row.inputSnapshotId] : [],
    outputVersionRefs:
      row.role === 'content' && row.status === 'completed' && outputId ? [outputId] : [],
    sourceRefs: [],
    usedMemoryRefs: row.usedMemoryRefs,
    durationMs: row.durationMs,
    execution: {
      startedAt: row.startedAt?.toISOString() ?? null,
      finishedAt: row.finishedAt?.toISOString() ?? null,
      retryCount: row.retryCount,
      nextRetryAt: row.nextCallAt?.toISOString() ?? null,
    },
    error: row.error,
    traceUrl: row.langfuseTraceUrl,
    revisionRound: row.revisionRound,
    editorialOutput:
      editorialOutput &&
      'researchResultId' in editorialOutput &&
      editorialOutput.result.outcome === 'generated'
        ? {
            ...editorialOutput,
            result: {
              ...editorialOutput.result,
              plan: responsePlanSchema.parse(editorialOutput.result.plan),
            },
          }
        : editorialOutput,
    supervisorOutput:
      row.validatedOutput && 'decision' in row.validatedOutput ? row.validatedOutput : null,
  };
}
