import { createHash, randomUUID } from 'node:crypto';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import {
  ContentContextSchema,
  ContentContractError,
  ReviewContextSchema,
  ReviewContractError,
  validateContentContext,
  validateContentAcceptedResult,
  validateReviewResult,
  validateReviewContext,
  validateResearchExtractionResult,
  buildContentHandoff,
  buildContentRevision,
  RESEARCH_GAP_GENERATION_INSTRUCTION,
  type ContentContext,
  type ReviewContext,
  type EditorialRunResponse,
  type ReviewCycle,
  type SupervisorOutput,
  type Failure,
} from '@multi-agent-ops/shared';
import {
  executionAttempts,
  executionSteps,
  taskContents,
  taskReviews,
  tasks,
  configVersions,
  auditEvents,
} from './schema.js';
import { executionNow, type ExecutionTransaction } from './execution-ownership.js';
import { readAcceptedGapIds } from './execution-metadata.js';
import { writeTraceColumns } from './observability-traces.js';
import type { createBusinessDatabase } from './database.js';
import { invalidateApproval, lockEditorialTeam } from './editorial-state.js';
import { assertAttemptMemoryUsable, mergeMemoryRefs } from './memory/context-service.js';
import { pauseActiveTime } from './execution-control.js';
import { AuthError } from './auth.js';

type State = {
  task: typeof tasks.$inferSelect;
  attempt: typeof executionAttempts.$inferSelect;
  now: Date;
};
type Step = typeof executionSteps.$inferSelect;
type Connection = ReturnType<typeof createBusinessDatabase>['db'] | ExecutionTransaction;
const release = {
  executorId: null,
  claimToken: null,
  claimedAt: null,
  heartbeatAt: null,
  leaseExpiresAt: null,
  nextRunAt: null,
  activeSince: null,
};
export function parseEditorialContext(step: Step) {
  return step.role === 'content'
    ? validateContentContext(step.frozenInput)
    : validateReviewContext(step.frozenInput);
}
export function validateEditorialAccepted(step: Step, result: EditorialRunResponse['result']) {
  if (result.id !== step.runtimeMetadata?.editorialResultId)
    throw new Error('EDITORIAL_RESULT_ID_INVALID');
  const accepted =
    step.role === 'content'
      ? validateContentAcceptedResult(result, ContentContextSchema.parse(step.frozenInput))
      : validateReviewResult(result, ReviewContextSchema.parse(step.frozenInput));
  if (
    'contentResultId' in accepted &&
    accepted.result.outcome === 'changes_required' &&
    accepted.result.blockingIssues.some((i) => !i.targets?.length)
  )
    throw new Error('REVIEW_TARGETS_REQUIRED');
  return accepted;
}
async function nextOrdinal(tx: ExecutionTransaction, attemptId: string) {
  const [row] = await tx
    .select({ ordinal: sql<number>`coalesce(max(${executionSteps.ordinal}), -1)::integer + 1` })
    .from(executionSteps)
    .where(eq(executionSteps.attemptId, attemptId));
  return row!.ordinal;
}
async function queue(
  tx: ExecutionTransaction,
  state: State,
  role: 'content' | 'review',
  context: ContentContext | ReviewContext,
  round: number,
  parentStepId: string,
  resume = false,
) {
  const cycleId = state.attempt.reviewCycleId!;
  await tx.insert(executionSteps).values({
    id: context.execution.stepId,
    attemptId: state.attempt.id,
    ordinal: await nextOrdinal(tx, state.attempt.id),
    role,
    status: 'queued',
    parentStepId,
    inputSnapshotId: context.execution.inputSnapshotId,
    frozenInput: context,
    reviewCycleId: cycleId,
    revisionRound: round,
    contentVersionId: role === 'review' ? (context as ReviewContext).content.id : null,
    runtimeMetadata: {
      kind: role,
      editorialResultId: randomUUID(),
      ...(resume ? { resumedFromStepId: parentStepId } : {}),
    },
  });
  const label =
    role === 'content'
      ? round
        ? `Content 修改第 ${round} 次（最多三次）`
        : 'Content 生成图文策划'
      : `Review 审核${round ? `第 ${round} 次修改` : '初稿'}`;
  await tx
    .update(executionAttempts)
    .set({ currentStep: label })
    .where(eq(executionAttempts.id, state.attempt.id));
  await tx
    .update(tasks)
    .set({ currentStep: label, revision: state.task.revision + 1, updatedAt: state.now })
    .where(eq(tasks.id, state.task.id));
}
const execution = (state: State) => ({
  taskId: state.task.id,
  attemptId: state.attempt.id,
  stepId: randomUUID(),
  inputSnapshotId: randomUUID(),
});

export async function findEditorialResumeStep(
  db: Connection,
  task: State['task'],
  attempt: State['attempt'],
) {
  if (
    attempt.executorMode !== 'agent' ||
    !attempt.reviewCycleId ||
    !['failed', 'cancelled'].includes(attempt.status) ||
    task.executionStatus !== attempt.status
  )
    return;
  const [step] = await db
    .select()
    .from(executionSteps)
    .where(eq(executionSteps.attemptId, attempt.id))
    .orderBy(desc(executionSteps.ordinal))
    .limit(1);
  if (
    !step ||
    (step.role !== 'content' && step.role !== 'review') ||
    step.reviewCycleId !== attempt.reviewCycleId ||
    !['failed', 'cancelled'].includes(step.status) ||
    step.revisionRound === null ||
    step.memoryInvalidatedAt ||
    step.validatedOutput ||
    (step.role === 'review' && step.contentVersionId !== task.currentContentVersionId)
  )
    return;
  try {
    await assertAttemptMemoryUsable(db, attempt.id);
    const context = parseEditorialContext(step);
    if (
      'requirements' in context &&
      (context.requirements !== task.originalRequest ||
        (context.revision &&
          context.revision.reviewContext.content.id !== task.currentContentVersionId))
    )
      return;
    return { step, context, role: step.role, round: step.revisionRound };
  } catch (error) {
    if (
      (error instanceof AuthError && error.code === 'INVALID_STATE') ||
      error instanceof ContentContractError ||
      error instanceof ReviewContractError
    )
      return;
    throw error;
  }
}

export async function resumeEditorial(
  tx: ExecutionTransaction,
  state: State,
  retry: NonNullable<Awaited<ReturnType<typeof findEditorialResumeStep>>>,
) {
  const { attempt, task, now } = state;
  // Preserve any failed review summary before reserving a cycle for the resumed work.
  const previousCycle = await finalizeEditorialCycle(
    tx,
    state,
    attempt.status === 'cancelled' ? 'cancelled' : 'failed',
    attempt.error,
  );
  const generation = task.workGeneration + 1;
  const [resumed] = await tx
    .update(executionAttempts)
    .set({
      ...release,
      status: 'queued',
      generation,
      reviewCycleId: previousCycle ? randomUUID() : attempt.reviewCycleId,
      nextRunAt: now,
      finishedAt: null,
      error: null,
      cancelScope: null,
      cancelRequestedAt: null,
      cancelRequestedBy: null,
      cancelReason: null,
      stoppedAt: null,
      retryActiveBaselineMs: attempt.activeElapsedMs,
    })
    .where(eq(executionAttempts.id, attempt.id))
    .returning();
  await invalidateApproval(tx, task, now, '已从失败步骤继续执行，需要重新审核和批准。');
  await tx
    .update(tasks)
    .set({
      workGeneration: generation,
      executionStatus: 'queued',
      errorMessage: null,
      currentReviewCycleId: null,
      approvalStatus: task.currentApprovalId ? 'invalidated' : 'pending',
    })
    .where(eq(tasks.id, task.id));
  const context = structuredClone(retry.context);
  context.execution = execution(state);
  context.runtimeContext.now = now.toISOString();
  await queue(
    tx,
    { ...state, attempt: resumed! },
    retry.role,
    context,
    retry.round,
    retry.step.id,
    true,
  );
}

/** Runs in the same transaction as the accepted ready_for_content decision. */
export async function beginEditorial(
  tx: ExecutionTransaction,
  state: State,
  decision: SupervisorOutput,
  supervisorStep: Step,
  autoAcceptedGapIds: readonly string[],
) {
  if (decision.decision !== 'ready_for_content' || state.attempt.configSnapshot.mode !== 'agent')
    throw new Error('EDITORIAL_BRIEF_INVALID');
  const [research] = await tx
    .select()
    .from(executionSteps)
    .where(
      and(
        eq(executionSteps.attemptId, state.attempt.id),
        eq(executionSteps.resultId, decision.researchResultId),
      ),
    );
  const report = validateResearchExtractionResult(research?.validatedOutput);
  const [config] = state.task.accountId
    ? await tx
        .select()
        .from(configVersions)
        .where(
          and(
            eq(configVersions.accountId, state.task.accountId),
            eq(configVersions.version, state.attempt.configVersion),
          ),
        )
    : [];
  // The legacy manual text checker is not a rule for an image/text planning package.
  const rules = [
    ...(config?.rules.filter((r) => r.id !== 'plain-text-280') ?? []),
    {
      id: 'task-original-requirements',
      description: state.task.originalRequest,
      deterministic: false,
    },
    ...state.attempt.clarifications
      .filter((c) => c.answer)
      .map((c) => ({
        id: `task-clarification-${c.questionId}`,
        description: `${c.question}\n${c.answer}`,
        deterministic: false,
      })),
    ...decision.contentBrief.constraints.map((description, index) => ({
      id: `content-brief-constraint-${index}`,
      description,
      deterministic: false,
    })),
  ];
  const contentHandoff = buildContentHandoff(report, decision.contentBrief);
  const accepted = new Set([
    ...readAcceptedGapIds(supervisorStep.runtimeMetadata),
    ...autoAcceptedGapIds,
  ]);
  const unverifiedGaps = contentHandoff.gaps.filter(
    (gap) => accepted.has(gap.id) || gap.availability === 'not_in_repository',
  );
  const context = validateContentContext({
    schemaVersion: '2.0',
    execution: execution(state),
    selectedProject: report.selectedProject,
    requirements: state.task.originalRequest,
    clarifications: state.attempt.clarifications
      .filter((c) => c.answer)
      .map((c) => `${c.question}\n${c.answer}`),
    contentBrief: decision.contentBrief,
    contentHandoff,
    ...(unverifiedGaps.length
      ? {
          unverified_gaps: unverifiedGaps,
          generation_instruction: RESEARCH_GAP_GENERATION_INSTRUCTION,
        }
      : {}),
    accountContext: state.attempt.configSnapshot.configuration.accountContext,
    rules,
    runtimeContext: {
      now: state.now.toISOString(),
      timezone: 'Asia/Shanghai',
      configVersion: state.attempt.configVersion,
    },
    revision: null,
  });
  const cycleId = randomUUID();
  await tx
    .update(executionAttempts)
    .set({ reviewCycleId: cycleId })
    .where(eq(executionAttempts.id, state.attempt.id));
  state = { ...state, attempt: { ...state.attempt, reviewCycleId: cycleId } };
  await queue(tx, state, 'content', context, 0, supervisorStep.id);
}

export async function finalizeEditorialCycle(
  tx: ExecutionTransaction,
  state: State,
  status: 'completed' | 'failed' | 'cancelled',
  error: Failure | null = null,
) {
  const [attempt] = await tx
    .select()
    .from(executionAttempts)
    .where(eq(executionAttempts.id, state.attempt.id));
  if (!attempt?.reviewCycleId) return;
  const [existing] = await tx
    .select()
    .from(taskReviews)
    .where(eq(taskReviews.id, attempt.reviewCycleId));
  if (existing) return existing.data;
  const contents = await tx
    .select()
    .from(taskContents)
    .where(and(eq(taskContents.originAttemptId, attempt.id), sql`${taskContents.plan} IS NOT NULL`))
    .orderBy(taskContents.revisionRound);
  if (!contents.length) return;
  const steps = await tx
    .select()
    .from(executionSteps)
    .where(
      and(
        eq(executionSteps.attemptId, attempt.id),
        sql`(${executionSteps.reviewCycleId} = ${attempt.reviewCycleId} OR (${executionSteps.role} = 'review' AND ${executionSteps.status} = 'completed'))`,
      ),
    )
    .orderBy(asc(executionSteps.ordinal));
  const last = steps.at(-1)!;
  if (!last.finishedAt || steps.some((s) => ['queued', 'running'].includes(s.status))) return;
  const cycle: ReviewCycle = {
    id: attempt.reviewCycleId,
    taskId: state.task.id,
    attemptId: attempt.id,
    trigger: 'initial_generation',
    inputVersionId: contents[0]!.id,
    currentVersionId: contents.at(-1)!.id,
    status,
    requestedBy: attempt.requestedBy,
    configVersion: attempt.configVersion,
    createdAt: contents[0]!.createdAt.toISOString(),
    finishedAt: last.finishedAt.toISOString(),
    error,
    records: steps
      .filter((s) => s.role === 'review' && s.status === 'completed')
      .map((s) => {
        const r = validateReviewResult(s.validatedOutput, ReviewContextSchema.parse(s.frozenInput));
        return {
          id: r.id,
          details: r.result,
          cycleId: attempt.reviewCycleId!,
          contentVersionId: s.contentVersionId!,
          outcome: r.result.outcome,
          checks: r.result.checks.map((c) => `${c.label}：${c.detail}`),
          blockingIssues: r.result.blockingIssues.map(({ id, kind, message }) => ({
            id,
            kind,
            message,
            resolved: false,
          })),
          scores: r.result.scores.map(({ name, value }) => ({
            name,
            value,
            source: 'model' as const,
          })),
          sourceRefs: [],
          createdAt: s.finishedAt!.toISOString(),
        };
      }),
  };
  await tx.insert(taskReviews).values({
    id: cycle.id,
    taskId: cycle.taskId,
    contentVersionId: cycle.currentVersionId,
    configVersion: cycle.configVersion,
    attemptId: attempt.id,
    initialContentVersionId: cycle.inputVersionId,
    finalStepId: last.id,
    data: cycle,
  });
  return cycle;
}

/** Final adoption is fenced by backend execution authority and the persisted staged payload. */
export async function adoptEditorial(
  tx: ExecutionTransaction,
  state: State,
  step: Step,
  response: EditorialRunResponse,
) {
  await assertAttemptMemoryUsable(tx, state.attempt.id);
  const result = validateEditorialAccepted(step, response.result);
  const [latestStep] = await tx
    .select()
    .from(executionSteps)
    .where(eq(executionSteps.id, step.id))
    .for('update');
  if (
    !latestStep ||
    JSON.stringify(latestStep.runtimeMetadata?.editorialStagedResult) !==
      JSON.stringify(response.result)
  ) {
    // JSONB key order differs from model JSON; compare using the database's own canonical value.
    const [match] = await tx
      .select({
        ok: sql<boolean>`${executionSteps.runtimeMetadata}->'editorialStagedResult' = ${JSON.stringify(response.result)}::jsonb`,
      })
      .from(executionSteps)
      .where(eq(executionSteps.id, step.id));
    if (!match?.ok) throw new Error('EDITORIAL_UNCOMMITTED_RESULT');
  }
  const missing = 'researchResultId' in result && result.result.outcome === 'needs_materials';
  // 先写观测列：0030 的 research_step_guard_v16 禁止改终态步骤的任何列。
  await writeTraceColumns(tx, {
    attemptId: state.attempt.id,
    stepId: step.id,
    trace: response.metadata.trace,
    now: state.now,
  });
  await tx
    .update(executionSteps)
    .set({
      status: missing ? 'failed' : 'completed',
      finishedAt: state.now,
      durationMs: response.metadata.durationMs,
      validatedOutput: missing ? null : result,
      error: missing
        ? {
            code: 'CONTENT_NEEDS_MATERIALS',
            message: 'Content 需要补充资料或人工处理。',
            retryable: false,
          }
        : null,
      runtimeMetadata: { ...latestStep!.runtimeMetadata, ...response.metadata },
    })
    .where(eq(executionSteps.id, step.id));
  await tx.insert(auditEvents).values({
    teamId: state.task.teamId,
    taskId: state.task.id,
    actorType: 'worker',
    actorId: state.attempt.executorId,
    action: `${step.role}.result_accepted`,
    targetType: 'execution_step',
    targetId: step.id,
    outcome: 'succeeded',
    requestId: `editorial-result:${step.id}`,
    createdAt: state.now,
  });
  if ('researchResultId' in result) {
    const c = ContentContextSchema.parse(step.frozenInput);
    if (result.result.outcome === 'needs_materials') {
      const message = result.result.problems.map((p) => p.description).join('；');
      const error = { code: 'CONTENT_NEEDS_MATERIALS', message, retryable: false };
      const cycle = await finalizeEditorialCycle(tx, state, 'failed', error);
      await pauseActiveTime(tx, state.attempt, state.now);
      await tx
        .update(executionAttempts)
        .set({ ...release, status: 'failed', finishedAt: state.now, currentStep: message, error })
        .where(eq(executionAttempts.id, state.attempt.id));
      await tx
        .update(tasks)
        .set({
          executionStatus: 'needs_human',
          currentStep: '需要补充资料或人工处理',
          errorMessage: message,
          currentReviewCycleId: cycle?.id ?? null,
          revision: state.task.revision + 1,
          updatedAt: state.now,
        })
        .where(eq(tasks.id, state.task.id));
      return false;
    }
    const [number] = await tx
      .select({ n: sql<number>`coalesce(max(${taskContents.versionNo}), 0)::integer + 1` })
      .from(taskContents)
      .where(eq(taskContents.taskId, state.task.id));
    const plan = result.result.plan;
    const priorRefs = result.parentContentId
      ? ((
          await tx.select().from(taskContents).where(eq(taskContents.id, result.parentContentId))
        )[0]?.usedMemoryRefs ?? [])
      : [];
    await tx.insert(taskContents).values({
      id: result.id,
      taskId: state.task.id,
      originAttemptId: state.attempt.id,
      parentVersionId: result.parentContentId,
      sourceKind: 'agent',
      versionNo: number!.n,
      body: plan.body,
      contentHash: createHash('sha256').update(plan.body).digest('hex'),
      plan,
      planHash: sql`encode(sha256(convert_to(${JSON.stringify(plan)}::jsonb::text,'UTF8')),'hex')`,
      selectionId: result.selectedProject.selectionId,
      researchResultId: result.researchResultId,
      contentStepId: step.id,
      revisionRound: result.revisionRound,
      usedMemoryRefs: mergeMemoryRefs(priorRefs, latestStep!.usedMemoryRefs),
      createdBy: state.attempt.requestedBy,
      createdAt: state.now,
    });
    await invalidateApproval(tx, state.task, state.now, '新的图文策划版本已生成，需要审核批准。');
    await tx
      .update(tasks)
      .set({
        currentContentVersionId: result.id,
        currentReviewCycleId: null,
        approvalStatus: state.task.currentApprovalId ? 'invalidated' : 'pending',
      })
      .where(eq(tasks.id, state.task.id));
    // Review audits against the saved complete research result; Content never transports it.
    const [researchStep] = await tx
      .select()
      .from(executionSteps)
      .where(
        and(
          eq(executionSteps.attemptId, state.attempt.id),
          eq(executionSteps.resultId, c.contentHandoff.researchResultId),
          eq(executionSteps.role, 'research'),
        ),
      );
    const report = validateResearchExtractionResult(researchStep?.validatedOutput);
    const reviewContext = validateReviewContext({
      schemaVersion: '1.0',
      execution: execution(state),
      selectedProject: c.selectedProject,
      content: { id: result.id, version: number!.n, revisionRound: result.revisionRound, plan },
      researchResult: report,
      writingSkillRefs: result.metadata.skills,
      accountContext: c.accountContext,
      rules: c.rules,
      runtimeContext: {
        ...c.runtimeContext,
        now: state.now.toISOString(),
        maxOutputAttempts: 3,
        maxBudgetUsd: null,
      },
    });
    await queue(tx, state, 'review', reviewContext, result.revisionRound, step.id);
    return true;
  }
  const c = ReviewContextSchema.parse(step.frozenInput);
  if (result.result.outcome === 'changes_required' && c.content.revisionRound < 3) {
    const targets = result.result.blockingIssues.flatMap((issue) => {
      if (!issue.targets?.length) throw new Error('REVIEW_TARGETS_REQUIRED');
      return issue.targets.map((target) => ({ issueId: issue.id, ...target }));
    });
    const [source] = await tx
      .select({ input: executionSteps.frozenInput })
      .from(taskContents)
      .innerJoin(executionSteps, eq(executionSteps.id, taskContents.contentStepId))
      .where(eq(taskContents.id, c.content.id));
    const previous = ContentContextSchema.parse(source?.input);
    const revision = validateContentContext({
      ...previous,
      execution: execution(state),
      runtimeContext: { ...previous.runtimeContext, now: state.now.toISOString() },
      revision: buildContentRevision(c, result, targets),
    });
    await queue(tx, state, 'content', revision, c.content.revisionRound + 1, step.id);
    return true;
  }
  const cycle = await finalizeEditorialCycle(tx, state, 'completed');
  const passed = result.result.outcome === 'pass';
  const label = passed
    ? '审核通过，等待人工批准'
    : result.result.outcome === 'manual_required'
      ? '审核需要人工处理'
      : '三次修改后仍有阻断，转人工处理';
  await pauseActiveTime(tx, state.attempt, state.now);
  await tx
    .update(executionAttempts)
    .set({ ...release, status: 'ready', finishedAt: state.now, currentStep: label })
    .where(eq(executionAttempts.id, state.attempt.id));
  await tx
    .update(tasks)
    .set({
      executionStatus: passed ? 'ready' : 'needs_human',
      currentStep: label,
      currentReviewCycleId: cycle!.id,
      revision: state.task.revision + 1,
      updatedAt: state.now,
    })
    .where(eq(tasks.id, state.task.id));
  return false;
}

/** Close history after cancellation/crash; never redispatches a model or resumes old tasks. */
export async function settleEditorialCycles(db: ReturnType<typeof createBusinessDatabase>['db']) {
  const rows = await db
    .select({ task: tasks, attempt: executionAttempts })
    .from(executionAttempts)
    .innerJoin(tasks, eq(tasks.id, executionAttempts.taskId))
    .where(
      sql`${executionAttempts.reviewCycleId} IS NOT NULL AND ${executionAttempts.status} IN ('failed','cancelled')
      AND NOT EXISTS (SELECT 1 FROM task_review_cycles r WHERE r.id=${executionAttempts.reviewCycleId})
      AND EXISTS (SELECT 1 FROM task_contents c WHERE c.origin_attempt_id=${executionAttempts.id} AND c.plan IS NOT NULL)`,
    )
    .limit(20);
  for (const row of rows)
    await db.transaction(async (tx) => {
      if (row.task.teamId) await lockEditorialTeam(tx, row.task.teamId);
      const [task] = await tx.select().from(tasks).where(eq(tasks.id, row.task.id)).for('update');
      const [attempt] = await tx
        .select()
        .from(executionAttempts)
        .where(eq(executionAttempts.id, row.attempt.id))
        .for('update');
      if (!task || !attempt || !['failed', 'cancelled'].includes(attempt.status)) return;
      const [last] = await tx
        .select()
        .from(executionSteps)
        .where(
          and(
            eq(executionSteps.attemptId, attempt.id),
            eq(executionSteps.reviewCycleId, attempt.reviewCycleId!),
          ),
        )
        .orderBy(desc(executionSteps.ordinal))
        .limit(1);
      if (!last || (last.status !== 'failed' && last.status !== 'cancelled')) return;
      const now = await executionNow(tx);
      const cycle = await finalizeEditorialCycle(
        tx,
        { task, attempt, now },
        last.status,
        attempt.error,
      );
      if (
        cycle &&
        task.currentAttemptId === attempt.id &&
        task.currentContentVersionId === cycle.currentVersionId &&
        task.currentReviewCycleId !== cycle.id
      )
        await tx
          .update(tasks)
          .set({ currentReviewCycleId: cycle.id, revision: task.revision + 1, updatedAt: now })
          .where(eq(tasks.id, task.id));
    });
}
