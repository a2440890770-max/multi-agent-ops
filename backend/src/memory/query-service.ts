import { createHash, randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  ApplicabilitySchema,
  type AgentRole,
  type GovernedMemorySearch,
  type Memory,
  type MemoryPurpose,
  type MemoryExecutionBinding,
  type MemoryManagementQuery,
} from '@multi-agent-ops/shared';
import type { createBusinessDatabase } from '../database.js';
import {
  accounts,
  executionAttempts,
  executionCalls,
  executionSteps,
  memoryIndexEntries,
  memoryRecords,
  memoryVersions,
  tasks,
  members,
  auditEvents,
} from '../schema.js';
import { AuthError } from '../auth.js';
import { lockEditorialTeam } from '../editorial-state.js';
import {
  assertAttemptMemoryUsable,
  recordMemoryDelivery,
  type MemoryContextTransaction,
} from './context-service.js';

type Database = ReturnType<typeof createBusinessDatabase>['db'] | MemoryContextTransaction;
type EligibleRecord = typeof memoryRecords.$inferSelect;
type IndexedRow = {
  record: typeof memoryRecords.$inferSelect;
  version: typeof memoryVersions.$inferSelect;
  entry: typeof memoryIndexEntries.$inferSelect;
};
type QueryScope = {
  teamId: string;
  accountId: string;
  taskId: string | null;
  role: AgentRole;
  purpose: Exclude<MemoryPurpose, 'management'>;
  userId: string;
};

export interface MemoryIndexCandidate {
  collection: string;
  providerId: string;
  score: number;
}
export type { MemoryExecutionBinding } from '@multi-agent-ops/shared';
export interface MemoryQueryAuthorization {
  status: 'ready' | 'no_results' | 'index_not_ready';
  userId: string | null;
}
export interface MemoryQueryCommand {
  deliveryId?: string;
  execution: MemoryExecutionBinding;
  search: {
    status: 'succeeded' | 'unavailable';
    candidates: MemoryIndexCandidate[];
  };
}

export class MemoryQueryError extends Error {
  constructor(
    readonly code:
      'MEMORY_QUERY_FORBIDDEN' | 'MEMORY_QUERY_INVALID' | 'MEMORY_QUERY_EXECUTION_STALE',
  ) {
    super(code);
  }
}

const hash = (body: string) => createHash('sha256').update(body, 'utf8').digest('hex');

export function isMemoryQueryRoleAllowed(role: string): role is 'content' | 'review' {
  return role === 'content' || role === 'review';
}

export function isMemoryApplicable(input: {
  value: unknown;
  accountId: string;
  taskId: string | null;
  role: AgentRole;
  purpose: MemoryPurpose;
}) {
  const parsed = ApplicabilitySchema.safeParse(input.value);
  if (!parsed.success) return false;
  const scope = parsed.data;
  return (
    scope.accountId === input.accountId &&
    scope.platform === 'douyin' &&
    scope.roles.includes(input.role) &&
    scope.purposes.includes(input.purpose as (typeof scope.purposes)[number]) &&
    (scope.taskId === null || scope.taskId === input.taskId)
  );
}

export function isValidMemoryIndexProjection(input: {
  current: EligibleRecord | undefined;
  record: EligibleRecord;
  version: typeof memoryVersions.$inferSelect;
  entry: typeof memoryIndexEntries.$inferSelect;
}) {
  const body = input.version.body;
  return (
    input.current !== undefined &&
    input.current.id === input.record.id &&
    input.current.currentVersion === input.entry.version &&
    input.record.currentVersion === input.version.version &&
    input.record.status === 'active' &&
    input.record.type === 'confirmed_experience' &&
    input.record.confirmedVersion === input.record.currentVersion &&
    input.entry.lifecycle === 'active' &&
    body !== null &&
    input.current.body === body &&
    input.record.body === body &&
    input.current.bodyHash !== null &&
    input.current.bodyHash === input.record.bodyHash &&
    input.record.bodyHash === input.version.bodyHash &&
    input.record.bodyHash === input.entry.contentHash &&
    input.record.bodyHash === hash(body)
  );
}

function governedMemory(row: typeof memoryRecords.$inferSelect, body: string): Memory {
  return {
    id: row.id,
    teamId: row.teamId,
    accountId: row.accountId,
    type: row.type,
    body,
    version: row.currentVersion,
    status: row.status,
    scope: row.scope,
    applicability: ApplicabilitySchema.parse(row.applicability),
    sourceTaskId: row.sourceTaskId,
    sourceVersionId: row.sourceVersionId,
    sourceReflectionId: row.sourceReflectionId,
    sourceCandidateId: row.sourceCandidateId,
    evidenceRefs: row.evidenceRefs,
    uncertainties: row.uncertainties,
    confirmedBy: row.confirmedBy,
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    confirmationReason: row.confirmationReason,
    confirmedVersion: row.confirmedVersion,
    syncStatus: 'succeeded',
    deletedAt: row.deletedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function loadLiveExecution(db: Database, binding: MemoryExecutionBinding) {
  const [live] = await db
    .select({
      task: tasks,
      attempt: executionAttempts,
      step: executionSteps,
      call: executionCalls,
      account: accounts,
    })
    .from(tasks)
    .innerJoin(
      executionAttempts,
      and(
        eq(executionAttempts.id, tasks.currentAttemptId),
        eq(executionAttempts.taskId, tasks.id),
        eq(executionAttempts.generation, tasks.workGeneration),
      ),
    )
    .innerJoin(
      executionSteps,
      and(
        eq(executionSteps.attemptId, executionAttempts.id),
        eq(executionSteps.id, binding.stepId),
      ),
    )
    .innerJoin(
      executionCalls,
      and(eq(executionCalls.stepId, executionSteps.id), eq(executionCalls.id, binding.callId)),
    )
    .innerJoin(accounts, and(eq(accounts.id, tasks.accountId), eq(accounts.teamId, tasks.teamId)))
    .where(
      and(
        eq(tasks.id, binding.taskId),
        eq(tasks.lifecycle, 'open'),
        eq(tasks.executionStatus, 'running'),
        isNull(tasks.activePublishOperationId),
        isNull(tasks.publishedOperationId),
        eq(executionAttempts.id, binding.attemptId),
        eq(executionAttempts.executorMode, 'agent'),
        eq(executionAttempts.status, 'running'),
        eq(executionAttempts.executorId, binding.executorId),
        eq(executionAttempts.claimToken, binding.claimToken),
        eq(executionAttempts.generation, binding.generation),
        isNull(executionAttempts.cancelRequestedAt),
        sql`${executionAttempts.leaseExpiresAt} > clock_timestamp()`,
        eq(executionSteps.status, 'running'),
        eq(executionSteps.inputSnapshotId, binding.inputSnapshotId),
        eq(executionCalls.status, 'running'),
        eq(executionCalls.taskId, binding.taskId),
        eq(executionCalls.attemptId, binding.attemptId),
        eq(executionCalls.inputSnapshotId, binding.inputSnapshotId),
        eq(executionCalls.kind, 'model'),
        sql`${executionCalls.deadlineAt} > clock_timestamp()`,
        sql`${executionSteps.frozenInput}->'accountContext'->>'accountId' = ${tasks.accountId}::text`,
        sql`${executionSteps.frozenInput}->'execution'->>'taskId' = ${tasks.id}::text`,
        eq(accounts.platform, 'douyin'),
      ),
    )
    .limit(1);
  return live;
}

async function loadEligibleRecords(
  db: Database,
  input: {
    teamId: string;
    accountId: string;
    taskId: string | null;
    role: AgentRole;
    purpose: MemoryPurpose;
  },
): Promise<EligibleRecord[]> {
  const records = await db
    .select()
    .from(memoryRecords)
    .where(
      and(
        eq(memoryRecords.teamId, input.teamId),
        eq(memoryRecords.accountId, input.accountId),
        eq(memoryRecords.platform, 'douyin'),
        eq(memoryRecords.type, 'confirmed_experience'),
        eq(memoryRecords.status, 'active'),
        sql`${memoryRecords.body} IS NOT NULL`,
        eq(memoryRecords.confirmedVersion, memoryRecords.currentVersion),
      ),
    );
  return records.filter(
    (record) =>
      record.confirmedBy !== null &&
      record.confirmedAt !== null &&
      !!record.confirmationReason?.trim() &&
      isMemoryApplicable({
        value: record.applicability,
        accountId: input.accountId,
        taskId: input.taskId,
        role: input.role,
        purpose: input.purpose,
      }),
  );
}

async function loadValidIndexEntries(
  db: Database,
  input: { teamId: string; eligible: EligibleRecord[] },
): Promise<IndexedRow[]> {
  if (!input.eligible.length) return [];
  const eligibleIds = input.eligible.map((record) => record.id);
  const activeEntries = await db
    .select({ record: memoryRecords, version: memoryVersions, entry: memoryIndexEntries })
    .from(memoryIndexEntries)
    .innerJoin(
      memoryRecords,
      and(
        eq(memoryRecords.teamId, memoryIndexEntries.teamId),
        eq(memoryRecords.id, memoryIndexEntries.memoryId),
      ),
    )
    .innerJoin(
      memoryVersions,
      and(
        eq(memoryVersions.memoryId, memoryIndexEntries.memoryId),
        eq(memoryVersions.version, memoryIndexEntries.version),
      ),
    )
    .where(
      and(
        eq(memoryIndexEntries.teamId, input.teamId),
        inArray(memoryIndexEntries.memoryId, eligibleIds),
        eq(memoryIndexEntries.lifecycle, 'active'),
        eq(memoryRecords.currentVersion, memoryIndexEntries.version),
        eq(memoryVersions.version, memoryRecords.currentVersion),
      ),
    );
  const recordsById = new Map(input.eligible.map((record) => [record.id, record]));
  return activeEntries.filter(({ record, version, entry }) =>
    isValidMemoryIndexProjection({
      current: recordsById.get(record.id),
      record,
      version,
      entry,
    }),
  );
}

/**
 * Resolves index IDs against current business records. Execution callers bind scope to a live
 * run; human management callers use session-bound identity and validated applicability filters.
 */
export class MemoryQueryService {
  constructor(private readonly db: Database) {}

  private async loadManagementScope(request: MemoryManagementQuery): Promise<QueryScope> {
    const { actor, input } = request;
    const [member] = await this.db
      .select()
      .from(members)
      .where(
        and(
          eq(members.id, actor.id),
          eq(members.teamId, actor.teamId),
          eq(members.status, 'active'),
          eq(members.role, actor.role),
          eq(members.version, actor.version),
        ),
      );
    if (!member) throw new AuthError(403, 'FORBIDDEN', '成员身份已变化，请刷新身份。');
    const [account] = await this.db
      .select()
      .from(accounts)
      .where(
        and(
          eq(accounts.id, input.accountId),
          eq(accounts.teamId, actor.teamId),
          eq(accounts.platform, 'douyin'),
        ),
      );
    if (!account) throw new AuthError(404, 'NOT_FOUND', '账号不存在或不可访问。');
    if (input.taskId) {
      const [task] = await this.db
        .select()
        .from(tasks)
        .where(
          and(
            eq(tasks.id, input.taskId),
            eq(tasks.teamId, actor.teamId),
            eq(tasks.accountId, input.accountId),
          ),
        );
      if (!task) throw new AuthError(404, 'NOT_FOUND', '任务不存在或不属于所选账号。');
    }
    return {
      teamId: actor.teamId,
      accountId: input.accountId,
      taskId: input.taskId,
      role: input.role,
      purpose: input.purpose,
      userId: `team:${actor.teamId}:account:${input.accountId}`,
    };
  }

  async authorizeManagement(request: MemoryManagementQuery) {
    return this.authorizeScope(await this.loadManagementScope(request));
  }

  async resolveManagement(request: MemoryManagementQuery, search: MemoryQueryCommand['search']) {
    return this.resolveScope(() => this.loadManagementScope(request), search);
  }

  async auditManagement(request: MemoryManagementQuery, requestId: string) {
    await this.db.insert(auditEvents).values({
      teamId: request.actor.teamId,
      actorType: 'member',
      actorId: request.actor.id,
      action: 'memory.semantic_search',
      targetType: 'account',
      targetId: request.input.accountId,
      outcome: 'succeeded',
      reason: '人工查询有效已确认经验。',
      requestId,
    });
  }

  private async loadScope(binding: MemoryExecutionBinding) {
    const live = await loadLiveExecution(this.db, binding);
    if (!live) throw new MemoryQueryError('MEMORY_QUERY_EXECUTION_STALE');
    if (live.step.memoryInvalidatedAt) throw new MemoryQueryError('MEMORY_QUERY_EXECUTION_STALE');
    try {
      await assertAttemptMemoryUsable(this.db, binding.attemptId);
    } catch (error) {
      if (error instanceof AuthError) throw new MemoryQueryError('MEMORY_QUERY_EXECUTION_STALE');
      throw error;
    }
    const rawRole = live.step.role;
    if (!isMemoryQueryRoleAllowed(rawRole)) throw new MemoryQueryError('MEMORY_QUERY_FORBIDDEN');
    const role = rawRole;
    const teamId = live.task.teamId;
    const accountId = live.account.id;
    const taskId = live.task.id;
    if (!teamId || !live.task.accountId || live.task.accountId !== accountId)
      throw new MemoryQueryError('MEMORY_QUERY_EXECUTION_STALE');
    return {
      role,
      teamId,
      accountId,
      taskId,
      purpose: 'creation' as const,
      userId: `team:${teamId}:account:${accountId}`,
    };
  }

  /** Authorize before the Agent performs an embedding/vector request. */
  async authorize(binding: MemoryExecutionBinding): Promise<MemoryQueryAuthorization> {
    return this.authorizeScope(await this.loadScope(binding));
  }

  private async authorizeScope(scope: QueryScope): Promise<MemoryQueryAuthorization> {
    const eligible = await loadEligibleRecords(this.db, scope);
    if (!eligible.length) return { status: 'no_results', userId: null };
    const indexed = await loadValidIndexEntries(this.db, {
      teamId: scope.teamId,
      eligible,
    });
    if (!indexed.length) return { status: 'index_not_ready', userId: null };
    return { status: 'ready', userId: scope.userId };
  }

  /** Resolves only Mem0 IDs; body text is always taken from the current business version. */
  async resolve(command: MemoryQueryCommand): Promise<GovernedMemorySearch> {
    const scope = await this.loadScope(command.execution);
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout='5s'`);
      await tx.execute(sql`SET LOCAL statement_timeout='10s'`);
      await lockEditorialTeam(tx, scope.teamId);
      const service = new MemoryQueryService(tx);
      const result = await service.resolveScope(
        () => service.loadScope(command.execution),
        command.search,
      );
      await recordMemoryDelivery(
        tx,
        command.execution,
        command.deliveryId ?? randomUUID(),
        result.items.map(({ memory }) => ({ id: memory.id, version: memory.version })),
      );
      return result;
    });
  }

  private async resolveScope(
    loadScope: () => Promise<QueryScope>,
    search: MemoryQueryCommand['search'],
  ): Promise<GovernedMemorySearch> {
    const before = await this.authorizeScope(await loadScope());
    if (before.status !== 'ready')
      return {
        items: [],
        semanticUnavailable: false,
        reason: before.status,
      };
    const scope = await loadScope();
    if (search.status === 'unavailable')
      return { items: [], semanticUnavailable: true, reason: 'semantic_unavailable' };

    // The vector request runs outside a business transaction. Recheck live authority and
    // current versions/mappings before any result text is returned to the Agent.
    const after = await this.authorizeScope(await loadScope());
    if (after.status !== 'ready')
      return {
        items: [],
        semanticUnavailable: false,
        reason: after.status,
      };
    const eligible = await loadEligibleRecords(this.db, scope);
    const validEntries = await loadValidIndexEntries(this.db, {
      teamId: scope.teamId,
      eligible,
    });
    const entryKey = (collection: string, providerId: string) => `${collection}\u0000${providerId}`;
    const byProviderId = new Map(
      validEntries.map((row) => [entryKey(row.entry.collection, row.entry.providerId), row]),
    );
    const seen = new Set<string>();
    const ranked = search.candidates
      .filter(
        (candidate) =>
          typeof candidate.collection === 'string' &&
          typeof candidate.providerId === 'string' &&
          Number.isFinite(candidate.score) &&
          candidate.score >= 0 &&
          candidate.score <= 1 &&
          !seen.has(entryKey(candidate.collection, candidate.providerId)) &&
          byProviderId.has(entryKey(candidate.collection, candidate.providerId)) &&
          seen.add(entryKey(candidate.collection, candidate.providerId)),
      )
      .sort((a, b) => b.score - a.score);

    const seenMemories = new Set<string>();
    const items = ranked.flatMap((candidate) => {
      const indexed = byProviderId.get(entryKey(candidate.collection, candidate.providerId));
      if (!indexed?.version.body || seenMemories.has(indexed.record.id)) return [];
      seenMemories.add(indexed.record.id);
      return [
        { memory: governedMemory(indexed.record, indexed.version.body), score: candidate.score },
      ];
    });
    // Multiple projections of one record cannot hide another record's missing index.
    const hasUnindexedEligible =
      new Set(validEntries.map((row) => row.record.id)).size < eligible.length;
    // Also check authority after resolving the business records, before releasing text.
    await loadScope();
    return {
      items,
      semanticUnavailable: false,
      reason: hasUnindexedEligible ? 'index_not_ready' : items.length ? null : 'no_results',
    };
  }
}
