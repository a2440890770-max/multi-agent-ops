import assert from 'node:assert/strict';
import { test } from 'node:test';
import { executionAttempts, executionSteps, taskContents } from './schema.js';
import { attemptModel, contentModel, stepModel } from './execution-model.js';

const TRACE_URL = 'https://us.cloud.langfuse.com/project/cmwkdhxms07hrad0d87abqjwk/traces/abc';

function attemptRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'attempt-1',
    taskId: 'task-1',
    attemptNo: 1,
    generation: 1,
    status: 'running',
    currentStep: null,
    autoRevisionCount: 0,
    configVersion: 1,
    executorMode: 'agent',
    simulationScenario: null,
    requestedBy: 'user-1',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    startedAt: null,
    finishedAt: null,
    cancelScope: null,
    cancelRequestedAt: null,
    cancelRequestedBy: null,
    cancelReason: null,
    stoppedAt: null,
    error: null,
    executionLimits: null,
    activeElapsedMs: 0,
    activeSince: null,
    langfuseTraceId: null,
    langfuseTraceUrl: null,
    observabilityState: 'disabled',
    observabilityError: null,
    observabilityAttemptedAt: null,
    ...overrides,
  } as unknown as typeof executionAttempts.$inferSelect;
}

function stepRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'step-1',
    attemptId: 'attempt-1',
    role: 'supervisor',
    status: 'completed',
    inputSnapshotId: null,
    usedMemoryRefs: [],
    durationMs: 1200,
    startedAt: null,
    finishedAt: null,
    retryCount: 0,
    nextCallAt: null,
    error: null,
    revisionRound: null,
    validatedOutput: null,
    langfuseTraceId: null,
    langfuseTraceUrl: null,
    ...overrides,
  } as unknown as typeof executionSteps.$inferSelect;
}

test('attemptModel 返回已落库的 Langfuse 链接', () => {
  const model = attemptModel(
    attemptRow({
      langfuseTraceId: 'abc',
      langfuseTraceUrl: TRACE_URL,
      observabilityState: 'exported',
    }),
  );
  assert.equal(model.traceUrl, TRACE_URL);
});

test('attemptModel 未上报时 traceUrl 为 null', () => {
  assert.equal(attemptModel(attemptRow()).traceUrl, null);
});

test('stepModel 使用步骤自己的链接而非执行级链接', () => {
  const model = stepModel(
    stepRow({
      langfuseTraceId: 'step-trace',
      langfuseTraceUrl: `${TRACE_URL}-step`,
    }),
  );
  assert.equal(model.traceUrl, `${TRACE_URL}-step`);
  assert.equal(stepModel(stepRow()).traceUrl, null);
});

test('策划版本和执行历史接口只返回当前契约定义的策划字段', () => {
  const plan = {
    schemaVersion: '1.0' as const,
    projectName: 'owner/project',
    title: '项目介绍',
    body: '策划正文',
    projectLink: 'https://github.com/owner/project',
    claimRefs: [],
  };
  const storedPlan = { ...plan, pages: [{ copy: '逐页内容' }] };
  const row = {
    plan: storedPlan,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
  } as typeof taskContents.$inferSelect;
  assert.deepEqual(contentModel(row).plan, plan);

  const step = stepRow({
    role: 'content',
    validatedOutput: {
      researchResultId: 'research-1',
      result: { outcome: 'generated', plan: storedPlan },
    },
  });
  const output = stepModel(step).editorialOutput;
  assert.ok(output && 'researchResultId' in output && output.result.outcome === 'generated');
  assert.deepEqual(output.result.plan, plan);
});
