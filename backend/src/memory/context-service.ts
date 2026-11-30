import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type {
  MemoryExecutionBinding,
  MemoryRef,
  TaskMemoryContext,
  Session,
} from '@multi-agent-ops/shared';
import type { createBusinessDatabase } from '../database.js';
import { AuthError } from '../auth.js';
import { pauseActiveTime, interruptCalls } from '../execution-control.js';
import {
  auditEvents,
  executionAttempts,
  executionCalls,
  executionSteps,
  memoryContextRefs,
  memoryRecords,
  memoryReexecutionRequests,
  taskApprovals,
  taskContents,
  tasks,
  members,
} from '../schema.js';

type Database = ReturnType<typeof createBusinessDatabase>['db'];
export type MemoryContextTransaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type Connection = Database | MemoryContextTransaction;
const revoked = () =>
  new AuthError(
    409,
    'INVALID_STATE',
    '记忆依据已撤销，受影响输出不能继续采用或批准，请等待重新生成。',
  );
export function mergeMemoryRefs(...groups: MemoryRef[][]): MemoryRef[] {
  return [...new Map(groups.flat().map((ref) => [`${ref.id}:${ref.version}`, ref])).values()];
}

/** Must run inside the same team lock as final query resolution and revocation. No text is stored. */
export async function recordMemoryDelivery(
  tx: MemoryContextTransaction,
  execution: MemoryExecutionBinding,
  deliveryId: string,
  refs: MemoryRef[],
) {
  if (!refs.length) return;
  const [step] = await tx
    .select()
    .from(executionSteps)
    .where(
      and(
        eq(executionSteps.id, execution.stepId),
        eq(executionSteps.attemptId, execution.attemptId),
        eq(executionSteps.inputSnapshotId, execution.inputSnapshotId),
        eq(executionSteps.status, 'running'),
      ),
    )
    .for('share');
  const [call] = await tx
    .select()
    .from(executionCalls)
    .where(
      and(
        eq(executionCalls.id, execution.callId),
        eq(executionCalls.stepId, execution.stepId),
        eq(executionCalls.attemptId, execution.attemptId),
        eq(executionCalls.status, 'running'),
        eq(executionCalls.inputSnapshotId, execution.inputSnapshotId),
        eq(executionCalls.kind, 'model'),
      ),
    )
    .for('share');
  if (!step || !call || step.memoryInvalidatedAt) throw revoked();
  await assertAttemptMemoryUsable(tx, execution.attemptId);
  for (const ref of refs)
    await tx
      .insert(memoryContextRefs)
      .values({
        memoryId: ref.id,
        memoryVersion: ref.version,
        stepId: execution.stepId,
        attemptId: execution.attemptId,
        inputSnapshotId: execution.inputSnapshotId,
        callId: execution.callId,
        deliveryId,
        role: step.role,
        purpose: 'creation',
        disposition: 'provided',
        policyVersion: 1,
        createdAt: sql`date_trunc('milliseconds', clock_timestamp())`,
      })
      .onConflictDoNothing();
  await tx
    .update(executionSteps)
    .set({ usedMemoryRefs: mergeMemoryRefs(step.usedMemoryRefs, refs) })
    .where(eq(executionSteps.id, step.id));
}

export async function assertAttemptMemoryUsable(connection: Connection, attemptId: string) {
  const [pending] = await connection
    .select({ id: memoryReexecutionRequests.id })
    .from(memoryReexecutionRequests)
    .where(eq(memoryReexecutionRequests.attemptId, attemptId));
  if (pending) throw revoked();
  const [invalid] = await connection
    .select({ id: memoryContextRefs.id })
    .from(memoryContextRefs)
    .where(
      and(
        eq(memoryContextRefs.attemptId, attemptId),
        eq(memoryContextRefs.disposition, 'invalidated'),
      ),
    )
    .limit(1);
  if (invalid) throw revoked();
}
export async function assertContentMemoryUsable(connection: Connection, contentId: string) {
  const [content] = await connection
    .select()
    .from(taskContents)
    .where(eq(taskContents.id, contentId));
  if (!content || content.memoryInvalidatedAt) throw revoked();
  if (content.usedMemoryRefs.length) {
    const records = await connection
      .select()
      .from(memoryRecords)
      .where(
        inArray(
          memoryRecords.id,
          content.usedMemoryRefs.map((ref) => ref.id),
        ),
      );
    if (
      content.usedMemoryRefs.some(
        (ref) =>
          !records.some(
            (record) =>
              record.id === ref.id &&
              record.status === 'active' &&
              record.currentVersion === ref.version &&
              record.confirmedVersion === ref.version,
          ),
      )
    )
      throw revoked();
  }
  return content;
}
export async function assertTaskMemoryUsable(
  connection: Connection,
  task: typeof tasks.$inferSelect,
) {
  if (task.currentAttemptId) await assertAttemptMemoryUsable(connection, task.currentAttemptId);
  if (task.currentContentVersionId)
    await assertContentMemoryUsable(connection, task.currentContentVersionId);
}

/** Serialized by lockEditorialTeam alongside manual approval and final delivery. */
export async function revokeMemoryContext(
  tx: MemoryContextTransaction,
  memory: typeof memoryRecords.$inferSelect,
  now: Date,
  requestId: string,
) {
  const providedRows = await tx
    .select({ ref: memoryContextRefs })
    .from(memoryContextRefs)
    .innerJoin(executionAttempts, eq(executionAttempts.id, memoryContextRefs.attemptId))
    .innerJoin(tasks, eq(tasks.id, executionAttempts.taskId))
    .where(
      and(
        eq(memoryContextRefs.memoryId, memory.id),
        eq(memoryContextRefs.disposition, 'provided'),
        eq(tasks.teamId, memory.teamId),
      ),
    );
  const provided = providedRows.map((row) => row.ref);
  const attemptIds = [...new Set(provided.map((ref) => ref.attemptId))];
  for (const ref of provided) {
    const { id: ignored, ...event } = ref;
    void ignored;
    await tx
      .insert(memoryContextRefs)
      .values({
        ...event,
        deliveryId: ref.deliveryId ?? ref.id,
        disposition: 'invalidated',
        reason: 'MEMORY_CONTEXT_REVOKED',
        createdAt: now,
      })
      .onConflictDoNothing();
  }
  if (attemptIds.length)
    await tx
      .update(executionSteps)
      .set({ memoryInvalidatedAt: now })
      .where(
        and(
          inArray(executionSteps.attemptId, attemptIds),
          inArray(executionSteps.status, ['queued', 'running']),
        ),
      );
  // Round-wide dependencies also cover outputs produced before a later query in that round.
  const affectedContent = await tx
    .select()
    .from(taskContents)
    .innerJoin(tasks, eq(tasks.id, taskContents.taskId))
    .where(
      and(
        eq(tasks.teamId, memory.teamId),
        sql`(
    ${taskContents.usedMemoryRefs} @> ${JSON.stringify([{ id: memory.id }])}::jsonb
    ${
      attemptIds.length
        ? sql`OR ${taskContents.originAttemptId} IN (${sql.join(
            attemptIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )}) OR ${taskContents.contentStepId} IN (SELECT id FROM execution_steps WHERE attempt_id IN (${sql.join(
            attemptIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )}))`
        : sql``
    }
    OR ${taskContents.id} IN (SELECT content_version_id FROM execution_steps WHERE id IN (SELECT step_id FROM memory_context_refs WHERE memory_id=${memory.id}::uuid AND disposition='provided'))
  )`,
      ),
    );
  const invalidVersions = new Set(affectedContent.map((row) => row.task_contents.id));
  // Preserve descendants even where a legacy manual edit did not yet carry explicit refs.
  let frontier = [...invalidVersions];
  while (frontier.length) {
    const children = await tx
      .select({ id: taskContents.id })
      .from(taskContents)
      .innerJoin(tasks, eq(tasks.id, taskContents.taskId))
      .where(and(eq(tasks.teamId, memory.teamId), inArray(taskContents.parentVersionId, frontier)));
    frontier = children.map((row) => row.id).filter((id) => !invalidVersions.has(id));
    frontier.forEach((id) => invalidVersions.add(id));
  }
  if (invalidVersions.size)
    await tx
      .update(taskContents)
      .set({
        memoryInvalidatedAt: sql`coalesce(${taskContents.memoryInvalidatedAt}, ${now}::timestamptz)`,
      })
      .where(inArray(taskContents.id, [...invalidVersions]));
  const affectedTasks = await tx
    .select()
    .from(tasks)
    .where(
      and(
        eq(tasks.teamId, memory.teamId),
        sql`(
    ${
      attemptIds.length
        ? sql`${tasks.currentAttemptId} IN (${sql.join(
            attemptIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`
        : sql`false`
    }
    ${
      invalidVersions.size
        ? sql`OR ${tasks.currentContentVersionId} IN (${sql.join(
            [...invalidVersions].map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`
        : sql``
    }
  )`,
      ),
    )
    .orderBy(tasks.id)
    .for('update');
  for (const task of affectedTasks) {
    if (task.lifecycle !== 'open' || task.publishedOperationId) continue;
    const [approval] = task.currentApprovalId
      ? await tx.select().from(taskApprovals).where(eq(taskApprovals.id, task.currentApprovalId))
      : [];
    const [content] = task.currentContentVersionId
      ? await tx
          .select()
          .from(taskContents)
          .where(eq(taskContents.id, task.currentContentVersionId))
      : [];
    const approved =
      approval?.data.status === 'approved' &&
      task.approvalStatus === 'approved' &&
      approval.taskId === task.id &&
      approval.contentVersionId === task.currentContentVersionId &&
      approval.reviewCycleId === task.currentReviewCycleId &&
      approval.accountId === task.accountId &&
      approval.data.contentHash === content?.contentHash &&
      approval.data.contentVersionId === task.currentContentVersionId &&
      !!approval.data.approvedBy;
    if (approved) continue; // Publication still runs every other existing preflight check.
    if (!task.currentAttemptId) {
      // A legacy manual descendant can have no current attempt. It is still fenced by content.
      await tx
        .update(tasks)
        .set({
          currentContentVersionId: null,
          currentReviewCycleId: null,
          approvalStatus: 'pending',
          revision: task.revision + 1,
          errorMessage: '记忆依据已撤销，相关文案须重新生成。',
          updatedAt: now,
        })
        .where(eq(tasks.id, task.id));
      continue;
    }
    const [attempt] = await tx
      .select()
      .from(executionAttempts)
      .where(
        and(eq(executionAttempts.id, task.currentAttemptId), eq(executionAttempts.taskId, task.id)),
      )
      .for('update');
    if (!attempt || attempt.cancelRequestedAt || attempt.status === 'cancelled') continue;
    const [previous] = await tx
      .select()
      .from(memoryReexecutionRequests)
      .where(eq(memoryReexecutionRequests.attemptId, attempt.id));
    const refs = mergeMemoryRefs(
      previous?.memoryRefs ?? [],
      provided
        .filter((ref) => ref.attemptId === attempt.id || content?.originAttemptId === ref.attemptId)
        .map((ref) => ({ id: ref.memoryId, version: ref.memoryVersion })),
      content?.usedMemoryRefs.filter((ref) => ref.id === memory.id) ?? [],
    );
    if (!refs.length)
      refs.push({
        id: memory.id,
        version: provided[0]?.memoryVersion ?? memory.currentVersion - 1,
      });
    const restartRole =
      previous?.restartRole === 'content' ||
      content?.memoryInvalidatedAt ||
      provided.some((ref) => ref.attemptId === attempt.id && ref.role === 'content')
        ? ('content' as const)
        : ('review' as const);
    await tx
      .insert(memoryReexecutionRequests)
      .values({
        taskId: task.id,
        attemptId: attempt.id,
        restartRole,
        memoryRefs: refs,
        requestedAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: memoryReexecutionRequests.attemptId,
        set: { restartRole, memoryRefs: refs, updatedAt: now },
      });
    const error = {
      code: 'MEMORY_CONTEXT_REVOKED',
      message: '记忆依据已撤销，受影响输出不可继续使用，等待重新生成。',
      retryable: false,
    };
    await pauseActiveTime(tx, attempt, now);
    await interruptCalls(tx, attempt.id, now, error);
    await tx
      .update(executionSteps)
      .set({ status: 'cancelled', error, finishedAt: now, nextCallAt: null })
      .where(
        and(
          eq(executionSteps.attemptId, attempt.id),
          inArray(executionSteps.status, ['running', 'queued']),
        ),
      );
    await tx
      .update(executionAttempts)
      .set({
        status: 'failed',
        error,
        currentStep: error.message,
        finishedAt: now,
        executorId: null,
        claimToken: null,
        claimedAt: null,
        heartbeatAt: null,
        leaseExpiresAt: null,
        nextRunAt: null,
        activeSince: null,
      })
      .where(eq(executionAttempts.id, attempt.id));
    await tx
      .update(tasks)
      .set({
        currentContentVersionId: null,
        currentReviewCycleId: null,
        approvalStatus: task.currentApprovalId ? 'invalidated' : 'pending',
        executionStatus: 'failed',
        currentStep: error.message,
        errorMessage: error.message,
        revision: task.revision + 1,
        updatedAt: now,
      })
      .where(eq(tasks.id, task.id));
    await tx.insert(auditEvents).values({
      teamId: task.teamId,
      taskId: task.id,
      actorType: 'system',
      action: 'memory.reexecution_pending',
      targetType: 'execution_attempt',
      targetId: attempt.id,
      outcome: 'succeeded',
      requestId,
      reason: '已撤销记忆依据并阻止旧输出采用；重跑运行链待接入。',
      createdAt: now,
    });
  }
}

export class MemoryContextService {
  constructor(private readonly db: Database) {}
  async inspect(
    actor: Session['member'],
    taskId: string,
    value: unknown,
  ): Promise<TaskMemoryContext> {
    const parsedQuery = z
      .strictObject({
        attemptId: z.uuid().optional(),
        cursor: z.string().max(512).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(20),
      })
      .safeParse(value);
    if (!parsedQuery.success) throw new AuthError(400, 'VALIDATION_ERROR', '轮次或分页条件无效。');
    const query = parsedQuery.data;
    if (!z.uuid().safeParse(taskId).success)
      throw new AuthError(404, 'NOT_FOUND', '任务不存在或不可访问。');
    const [member] = await this.db
      .select()
      .from(members)
      .where(
        and(
          eq(members.id, actor.id),
          eq(members.teamId, actor.teamId),
          eq(members.version, actor.version),
          eq(members.role, actor.role),
          eq(members.status, 'active'),
        ),
      );
    if (!member) throw new AuthError(403, 'FORBIDDEN', '成员身份已变化。');
    const [task] = await this.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.teamId, actor.teamId)));
    if (!task) throw new AuthError(404, 'NOT_FOUND', '任务不存在或不可访问。');
    const attemptId = query.attemptId ?? task.currentAttemptId;
    if (!attemptId)
      return { taskId, attemptId: null, items: [], nextCursor: null, reexecutionRequests: [] };
    const [attempt] = await this.db
      .select()
      .from(executionAttempts)
      .where(and(eq(executionAttempts.id, attemptId), eq(executionAttempts.taskId, taskId)));
    if (!attempt) throw new AuthError(404, 'NOT_FOUND', '执行轮次不存在或不属于此任务。');
    const scope = createHash('sha256')
      .update(JSON.stringify([actor.teamId, taskId, attemptId]))
      .digest('hex');
    let cursor: { at: string; id: string } | undefined;
    if (query.cursor)
      try {
        const parsed = z
          .strictObject({ scope: z.literal(scope), at: z.iso.datetime(), id: z.uuid() })
          .parse(JSON.parse(Buffer.from(query.cursor, 'base64url').toString()));
        cursor = parsed;
      } catch {
        throw new AuthError(400, 'VALIDATION_ERROR', '分页位置无效或轮次已改变。');
      }
    const rows = await this.db
      .select()
      .from(memoryContextRefs)
      .where(
        and(
          eq(memoryContextRefs.attemptId, attemptId),
          cursor
            ? sql`(${memoryContextRefs.createdAt}, ${memoryContextRefs.id}) > (${cursor.at}::timestamptz, ${cursor.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(asc(memoryContextRefs.createdAt), asc(memoryContextRefs.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    const requests = await this.db
      .select()
      .from(memoryReexecutionRequests)
      .where(eq(memoryReexecutionRequests.attemptId, attemptId));
    return {
      taskId,
      attemptId,
      items: page.map((row) => ({
        ...row,
        memoryId: row.memoryId,
        createdAt: row.createdAt.toISOString(),
      })),
      nextCursor:
        rows.length > query.limit && last
          ? Buffer.from(
              JSON.stringify({ scope, at: last.createdAt.toISOString(), id: last.id }),
            ).toString('base64url')
          : null,
      reexecutionRequests: requests.map((row) => ({
        ...row,
        requestedAt: row.requestedAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      })),
    };
  }
}
