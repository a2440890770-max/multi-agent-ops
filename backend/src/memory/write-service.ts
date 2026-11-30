import { createHash } from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import {
  CreateMemoryPreferenceSchema,
  SaveMemoryCandidateSchema,
  ConfirmMemoryCandidateSchema,
  SetMemoryAvailabilitySchema,
  DeleteMemorySchema,
  PreferenceSuggestionSchema,
  ApplicabilitySchema,
  validatePreferenceCitations,
  type Memory,
  type MemoryEvidence,
  type MemoryProvenance,
  type MemorySyncJob,
  type PreferenceSuggestions,
  type Session,
} from '@multi-agent-ops/shared';
import type { createBusinessDatabase } from '../database.js';
import { AuthError } from '../auth.js';
import { lockEditorialTeam } from '../editorial-state.js';
import {
  accounts,
  auditEvents,
  executionAttempts,
  executionSteps,
  idempotencyRecords,
  members,
  memoryRecords,
  memoryVersions,
  memorySyncJobs,
  memoryIndexEntries,
  preferenceExtractions,
  publicationOperations,
  taskContents,
  tasks,
} from '../schema.js';
import { preferenceSources, sourceHash, type MemoryTransaction } from './preference-extraction.js';
import { enqueueMemorySync } from './sync-worker.js';
import { executionNow } from '../execution-ownership.js';
import { revokeMemoryContext, MemoryContextService } from './context-service.js';

type Database = ReturnType<typeof createBusinessDatabase>['db'];
type Actor = Session['member'];
type Record = typeof memoryRecords.$inferSelect;
const confirmedExperience = alias(memoryRecords, 'confirmed_experience_display');
export type MemoryWriteOperation =
  | 'createMemoryPreference'
  | 'saveMemoryCandidate'
  | 'confirmMemory'
  | 'setMemoryAvailability'
  | 'deleteMemory';
type Input = {
  operation: MemoryWriteOperation;
  body: unknown;
  actor: Actor;
  key: string;
  requestId: string;
  taskId?: string;
  memoryId?: string;
};
type References = {
  memoryId: string;
  candidateId?: string;
  unchanged?: boolean;
  beforeVersion?: number;
};
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, canonical(child)]),
    );
  return value;
}
const digest = (value: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
const bodyHash = (body: string) => createHash('sha256').update(body, 'utf8').digest('hex');
const notFound = () => new AuthError(404, 'NOT_FOUND', '记忆、任务或来源不存在或不可访问。');
const invalid = (message: string) => new AuthError(422, 'VALIDATION_ERROR', message);
const emptyProvenance = (): MemoryProvenance => ({
  extractionId: null,
  sources: [],
  citations: [],
  evidence: [],
});

export class MemoryWriteService {
  constructor(private db: Database) {}

  context(input: { actor: Actor; taskId: string; query: unknown }) {
    return new MemoryContextService(this.db).inspect(input.actor, input.taskId, input.query);
  }

  private async member(tx: MemoryTransaction, actor: Actor) {
    const [member] = await tx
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
      )
      .for('share');
    if (!member || !['admin', 'operator'].includes(member.role))
      throw new AuthError(403, 'FORBIDDEN', '成员身份已变化，请刷新身份。');
  }
  private async task(tx: MemoryTransaction, taskId: string | undefined, actor: Actor) {
    if (!z.uuid().safeParse(taskId).success) throw notFound();
    const [task] = await tx
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId!), eq(tasks.teamId, actor.teamId)))
      .for('update');
    if (!task) throw notFound();
    return task;
  }
  private async account(
    tx: MemoryTransaction,
    accountId: string,
    task: typeof tasks.$inferSelect,
    actor: Actor,
  ) {
    const [account] = await tx
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, accountId), eq(accounts.teamId, actor.teamId)))
      .for('share');
    if (!account || task.accountId !== account.id || account.platform !== 'douyin')
      throw invalid('任务须绑定同团队的抖音账号，记忆不能跨账号保存。');
    return account;
  }
  private async record(tx: MemoryTransaction, memoryId: string, teamId: string) {
    if (!z.uuid().safeParse(memoryId).success) throw notFound();
    const [record] = await tx
      .select()
      .from(memoryRecords)
      .where(and(eq(memoryRecords.id, memoryId), eq(memoryRecords.teamId, teamId)))
      .for('update');
    if (!record) throw notFound();
    return record;
  }

  /** Evidence IDs are resolved on the server and frozen with their exact version. */
  private async evidence(
    tx: MemoryTransaction,
    task: typeof tasks.$inferSelect,
    values: MemoryEvidence[],
  ) {
    const snapshots: MemoryProvenance['evidence'] = [];
    const seen = new Set<string>();
    for (const value of values) {
      const key = `${value.kind}:${value.id}`;
      if (seen.has(key)) throw invalid('同一证据不能重复提交。');
      seen.add(key);
      let snapshot: unknown, version: string;
      if (value.kind === 'research_result') {
        const [row] = await tx
          .select({ step: executionSteps })
          .from(executionSteps)
          .innerJoin(executionAttempts, eq(executionAttempts.id, executionSteps.attemptId))
          .where(
            and(
              eq(executionAttempts.taskId, task.id),
              eq(executionSteps.resultId, value.id),
              eq(executionSteps.role, 'research'),
              eq(executionSteps.status, 'completed'),
            ),
          )
          .limit(1);
        if (!row?.step.validatedOutput || !('report' in row.step.validatedOutput)) throw notFound();
        snapshot = row.step.validatedOutput;
        version = String(row.step.resultVersion);
      } else if (value.kind === 'content_version') {
        if (!z.uuid().safeParse(value.id).success) throw notFound();
        const [row] = await tx
          .select()
          .from(taskContents)
          .where(and(eq(taskContents.taskId, task.id), eq(taskContents.id, value.id)))
          .for('share');
        if (!row) throw notFound();
        snapshot = {
          id: row.id,
          version: row.versionNo,
          body: row.body,
          contentHash: row.contentHash,
          sourceKind: row.sourceKind,
        };
        version = String(row.versionNo);
      } else {
        if (!z.uuid().safeParse(value.id).success) throw notFound();
        const [row] = await tx
          .select()
          .from(publicationOperations)
          .where(
            and(
              eq(publicationOperations.taskId, task.id),
              eq(publicationOperations.id, value.id),
              eq(publicationOperations.accountId, task.accountId!),
              eq(publicationOperations.status, 'published'),
            ),
          )
          .for('share');
        if (!row) throw notFound();
        snapshot = {
          id: row.id,
          status: row.status,
          contentVersionId: row.contentVersionId,
          contentHash: row.contentHash,
          snapshot: row.snapshot,
        };
        version = row.contentVersionId;
      }
      if (value.version !== version)
        throw new AuthError(409, 'REVISION_CONFLICT', '证据版本不匹配，请刷新来源后重试。');
      const serialized = JSON.stringify(snapshot);
      snapshots.push({ ...value, snapshot: serialized, sha256: bodyHash(serialized) });
    }
    return snapshots;
  }

  private async insert(
    tx: MemoryTransaction,
    values: typeof memoryRecords.$inferInsert,
    actor: Actor,
    reason: string,
  ) {
    const [record] = await tx.insert(memoryRecords).values(values).returning();
    if (!record) throw new Error('MEMORY_INSERT_FAILED');
    await tx.insert(memoryVersions).values({
      memoryId: record.id,
      version: 1,
      body: record.body,
      bodyHash: record.bodyHash,
      applicability: record.applicability,
      evidenceRefs: record.evidenceRefs,
      uncertainties: record.uncertainties,
      provenance: record.provenance,
      changedBy: actor.id,
      changeReason: reason,
      confirmation: record.confirmedAt
        ? { actorId: actor.id, at: record.confirmedAt.toISOString(), reason }
        : null,
    });
    if (record.type !== 'candidate')
      await enqueueMemorySync(tx, {
        teamId: actor.teamId,
        memoryId: record.id,
        version: 1,
        action: 'upsert',
      });
    return record;
  }

  async write(input: Input) {
    const schema = {
      createMemoryPreference: CreateMemoryPreferenceSchema,
      saveMemoryCandidate: SaveMemoryCandidateSchema,
      confirmMemory: ConfirmMemoryCandidateSchema,
      setMemoryAvailability: SetMemoryAvailabilitySchema,
      deleteMemory: DeleteMemorySchema,
    }[input.operation];
    const parsed = schema.safeParse(input.body);
    if (!parsed.success || input.key.length < 16 || input.key.length > 128)
      throw new AuthError(400, 'VALIDATION_ERROR', '记忆请求字段或动作标识无效。');
    const scopeHash = digest([
      input.actor.teamId,
      input.actor.id,
      input.operation,
      input.taskId ?? input.memoryId ?? null,
    ]);
    const keyHash = digest(input.key),
      fingerprint = digest(parsed.data);
    try {
      return await this.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout='5s'`);
        await tx.execute(sql`SET LOCAL statement_timeout='10s'`);
        const lock = Buffer.from(digest([scopeHash, keyHash]), 'hex')
          .readBigInt64BE()
          .toString();
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${lock}::bigint)`);
        await lockEditorialTeam(tx, input.actor.teamId);
        await this.member(tx, input.actor);
        const now = await executionNow(tx);
        const [cached] = await tx
          .select()
          .from(idempotencyRecords)
          .where(
            and(
              eq(idempotencyRecords.scopeHash, scopeHash),
              eq(idempotencyRecords.keyHash, keyHash),
            ),
          );
        if (cached && cached.expiresAt > now) {
          if (cached.requestFingerprint !== fingerprint)
            throw new AuthError(
              409,
              'IDEMPOTENCY_KEY_REUSED',
              '同一动作标识不能用于不同记忆请求。',
            );
          if (cached.status !== 'completed' || !cached.responseBody)
            throw new AuthError(409, 'INVALID_STATE', '请求尚未完成。');
          return {
            data: await this.result(
              tx,
              cached.responseBody as References,
              input.operation,
              input.actor.teamId,
            ),
            replayed: true,
          };
        }
        const refs = await this.perform(tx, input, now);
        const updated = await this.record(tx, refs.memoryId, input.actor.teamId);
        if (!refs.unchanged)
          await tx.insert(auditEvents).values({
            teamId: input.actor.teamId,
            actorType: 'member',
            actorId: input.actor.id,
            action: {
              createMemoryPreference: 'memory.preference_created',
              saveMemoryCandidate: 'memory.candidate_saved',
              confirmMemory: 'memory.confirmed',
              setMemoryAvailability: 'memory.availability_changed',
              deleteMemory: 'memory.deleted',
            }[input.operation],
            targetType: 'memory',
            targetId: refs.memoryId,
            beforeRevision: refs.beforeVersion ?? null,
            afterRevision: updated.currentVersion,
            outcome: 'succeeded',
            reason:
              input.operation === 'deleteMemory'
                ? '用户删除记忆，正文已清空。'
                : parsed.data.reason,
            requestId: input.requestId,
            createdAt: now,
          });
        if (cached) await tx.delete(idempotencyRecords).where(eq(idempotencyRecords.id, cached.id));
        await tx.insert(idempotencyRecords).values({
          scopeHash,
          keyHash,
          requestFingerprint: fingerprint,
          status: 'completed',
          responseStatus: ['setMemoryAvailability', 'deleteMemory'].includes(input.operation)
            ? 200
            : 201,
          responseBody: refs,
          expiresAt: new Date(now.getTime() + 86400_000),
        });
        return {
          data: await this.result(tx, refs, input.operation, input.actor.teamId),
          replayed: false,
        };
      });
    } catch (error) {
      if (error instanceof AuthError) throw error;
      throw new AuthError(
        503,
        'DEPENDENCY_UNAVAILABLE',
        '记忆写入失败，未确认保存结果，请使用原动作标识重试。',
      );
    }
  }

  private async perform(tx: MemoryTransaction, input: Input, now: Date): Promise<References> {
    if (input.operation === 'setMemoryAvailability' || input.operation === 'deleteMemory')
      return this.changeState(tx, input, now);
    if (input.operation === 'createMemoryPreference') {
      const body = CreateMemoryPreferenceSchema.parse(input.body);
      const [job] = await tx
        .select()
        .from(preferenceExtractions)
        .where(
          and(
            eq(preferenceExtractions.id, body.extractionId),
            eq(preferenceExtractions.teamId, input.actor.teamId),
          ),
        )
        .for('share');
      if (!job) throw notFound();
      const eventKey = `preference:${job.id}:${body.suggestionIndex}`;
      const [prior] = await tx
        .select()
        .from(memoryRecords)
        .where(
          and(
            eq(memoryRecords.teamId, input.actor.teamId),
            eq(memoryRecords.sourceEventKey, eventKey),
          ),
        );
      if (prior?.status === 'deleted')
        throw new AuthError(409, 'INVALID_STATE', '该建议对应的记忆已删除，不能再次保存。');
      const task = await this.task(tx, job.taskId, input.actor);
      await this.account(tx, body.accountId, task, input.actor);
      if (job.sourceHash !== sourceHash(await preferenceSources(tx, task)))
        throw new AuthError(409, 'REVISION_CONFLICT', '用户输入已更新，请确认最新整理结果。');
      const suggestion =
        job.status === 'succeeded' ? job.suggestions?.[body.suggestionIndex] : undefined;
      if (!suggestion || !validatePreferenceCitations(job.sources, [suggestion]))
        throw invalid('该偏好建议不存在或引用无效。');
      const [existing] = await tx
        .select()
        .from(memoryRecords)
        .where(
          and(
            eq(memoryRecords.teamId, input.actor.teamId),
            eq(memoryRecords.sourceEventKey, eventKey),
          ),
        );
      if (existing) return { memoryId: existing.id };
      const provenance = {
        ...emptyProvenance(),
        extractionId: job.id,
        sources: job.sources.filter((source) =>
          suggestion.citations.some((citation) => citation.sourceId === source.id),
        ),
        citations: suggestion.citations,
      };
      const record = await this.insert(
        tx,
        {
          teamId: input.actor.teamId,
          accountId: body.accountId,
          platform: 'douyin',
          type: 'account_preference',
          body: suggestion.body,
          bodyHash: bodyHash(suggestion.body),
          provenance,
          scope: '账号长期偏好',
          applicability: {
            accountId: body.accountId,
            platform: 'douyin',
            roles: [...new Set(suggestion.roles)],
            purposes: [...new Set(suggestion.purposes)],
            taskId: null,
          },
          sourceTaskId: task.id,
          sourceEventKey: eventKey,
          confirmedBy: input.actor.id,
          confirmedAt: now,
          confirmedVersion: 1,
          confirmationReason: body.reason,
        },
        input.actor,
        body.reason,
      );
      return { memoryId: record.id };
    }
    if (input.operation === 'saveMemoryCandidate') {
      const body = SaveMemoryCandidateSchema.parse(input.body);
      const task = await this.task(tx, input.taskId, input.actor);
      await this.account(tx, body.accountId, task, input.actor);
      const evidence = await this.evidence(tx, task, body.evidence);
      const record = await this.insert(
        tx,
        {
          teamId: input.actor.teamId,
          accountId: body.accountId,
          platform: 'douyin',
          type: 'candidate',
          body: body.body,
          bodyHash: bodyHash(body.body),
          provenance: { ...emptyProvenance(), evidence },
          scope: '待人工确认的账号经验',
          applicability: {
            accountId: body.accountId,
            platform: 'douyin',
            roles: [...new Set(body.roles)],
            purposes: [...new Set(body.purposes)],
            taskId: null,
          },
          sourceTaskId: task.id,
          evidenceRefs: evidence.map((item) => ({
            id: item.id,
            label: `${item.kind} v${item.version}`,
            url: null,
          })),
          uncertainties: body.uncertainties,
        },
        input.actor,
        body.reason,
      );
      return { memoryId: record.id };
    }
    const body = ConfirmMemoryCandidateSchema.parse(input.body);
    const candidate = await this.record(tx, input.memoryId ?? '', input.actor.teamId);
    if (candidate.type !== 'candidate' || candidate.status !== 'active' || !candidate.body)
      throw new AuthError(409, 'INVALID_STATE', '仅可确认有效候选经验。');
    if (
      candidate.currentVersion !== body.expectedVersion ||
      candidate.bodyHash !== bodyHash(candidate.body)
    )
      throw new AuthError(409, 'REVISION_CONFLICT', '候选版本或正文已变化。');
    const task = await this.task(tx, candidate.sourceTaskId ?? undefined, input.actor);
    await this.account(tx, candidate.accountId, task, input.actor);
    if (
      body.applicability.accountId !== candidate.accountId ||
      (body.applicability.taskId !== null && body.applicability.taskId !== task.id)
    )
      throw invalid('确认范围必须属于原账号及来源任务。');
    const [existing] = await tx
      .select()
      .from(memoryRecords)
      .where(
        and(
          eq(memoryRecords.teamId, input.actor.teamId),
          eq(memoryRecords.sourceCandidateId, candidate.id),
          eq(memoryRecords.type, 'confirmed_experience'),
        ),
      );
    if (existing) {
      if (existing.status === 'deleted')
        throw new AuthError(409, 'INVALID_STATE', '此候选版本对应的经验已删除，不能恢复。');
      if (
        digest(existing.applicability) !== digest(body.applicability) ||
        digest(
          existing.provenance.evidence.map(({ kind, id, version }) => ({ kind, id, version })),
        ) !== digest(body.evidence)
      )
        throw new AuthError(
          409,
          'REVISION_CONFLICT',
          '此候选版本已按其他范围或证据确认，请查看原确认记录。',
        );
      return { memoryId: existing.id, candidateId: candidate.id };
    }
    const evidence = await this.evidence(tx, task, body.evidence);
    const record = await this.insert(
      tx,
      {
        teamId: input.actor.teamId,
        accountId: candidate.accountId,
        platform: 'douyin',
        type: 'confirmed_experience',
        body: candidate.body,
        bodyHash: candidate.bodyHash,
        provenance: { ...candidate.provenance, evidence },
        applicability: body.applicability,
        scope: '人工确认的账号经验',
        sourceTaskId: task.id,
        sourceCandidateId: candidate.id,
        sourceCandidateVersion: candidate.currentVersion,
        evidenceRefs: evidence.map((item) => ({
          id: item.id,
          label: `${item.kind} v${item.version}`,
          url: null,
        })),
        uncertainties: candidate.uncertainties,
        confirmedBy: input.actor.id,
        confirmedAt: now,
        confirmedVersion: 1,
        confirmationReason: body.reason,
      },
      input.actor,
      body.reason,
    );
    return { memoryId: record.id, candidateId: candidate.id };
  }

  private async changeState(tx: MemoryTransaction, input: Input, now: Date): Promise<References> {
    const deleting = input.operation === 'deleteMemory';
    const body = deleting
      ? DeleteMemorySchema.parse(input.body)
      : SetMemoryAvailabilitySchema.parse(input.body);
    const record = await this.record(tx, input.memoryId ?? '', input.actor.teamId);
    if (record.status === 'deleted') {
      if (deleting) return { memoryId: record.id, unchanged: true };
      throw new AuthError(409, 'INVALID_STATE', '已删除记忆不可启用或恢复。');
    }
    if (record.currentVersion !== body.expectedVersion)
      throw new AuthError(409, 'REVISION_CONFLICT', '记忆状态已变化，请刷新后重试。');
    const status = deleting ? 'deleted' : SetMemoryAvailabilitySchema.parse(body).status;
    if (status === record.status) return { memoryId: record.id, unchanged: true };
    if (!record.body || record.bodyHash !== bodyHash(record.body))
      throw new AuthError(409, 'INVALID_STATE', '正文完整性校验失败。');
    if (
      status === 'active' &&
      ['account_preference', 'confirmed_experience'].includes(record.type) &&
      record.confirmedVersion !== record.currentVersion
    )
      throw new AuthError(
        409,
        'INVALID_STATE',
        '此旧记录缺少有效的首次确认，请删除后通过新建议保存。',
      );
    if (status === 'active') {
      const [account] = await tx
        .select()
        .from(accounts)
        .where(and(eq(accounts.id, record.accountId), eq(accounts.teamId, record.teamId)));
      if (account?.platform !== 'douyin') throw invalid('须登记同团队的抖音账号才能启用记忆。');
    }
    const nextVersion = record.currentVersion + 1;
    const [updated] = await tx
      .update(memoryRecords)
      .set({
        status,
        currentVersion: nextVersion,
        updatedAt: now,
        ...(deleting
          ? {
              body: null,
              bodyHash: null,
              provenance: emptyProvenance(),
              evidenceRefs: [],
              uncertainties: [],
              confirmationReason: null,
              confirmedBy: null,
              confirmedAt: null,
              confirmedVersion: null,
              deletedAt: now,
              deletedBy: input.actor.id,
            }
          : {
              confirmedVersion:
                record.confirmedVersion === record.currentVersion
                  ? nextVersion
                  : record.confirmedVersion,
            }),
      })
      .where(eq(memoryRecords.id, record.id))
      .returning();
    if (!updated) throw new Error('MEMORY_STATE_UPDATE_FAILED');
    if (status !== 'active') await revokeMemoryContext(tx, updated, now, input.requestId);
    if (deleting) {
      await tx
        .update(memoryVersions)
        .set({
          body: null,
          bodyHash: null,
          provenance: emptyProvenance(),
          evidenceRefs: [],
          uncertainties: [],
          confirmation: null,
          changeReason: '记忆已删除，历史正文及来源副本已清空。',
        })
        .where(eq(memoryVersions.memoryId, record.id));
      await tx
        .update(auditEvents)
        .set({ reason: null })
        .where(
          and(
            eq(auditEvents.teamId, record.teamId),
            eq(auditEvents.targetType, 'memory'),
            eq(auditEvents.targetId, record.id),
          ),
        );
      const match = record.sourceEventKey?.match(/^preference:([a-f0-9-]+):(\d+)$/);
      if (match && z.uuid().safeParse(match[1]).success)
        await tx
          .update(preferenceExtractions)
          .set({
            suggestions: sql`jsonb_set(${preferenceExtractions.suggestions}, ARRAY[${match[2]}::text], 'null'::jsonb)`,
          })
          .where(
            and(
              eq(preferenceExtractions.id, match[1]!),
              eq(preferenceExtractions.teamId, record.teamId),
            ),
          );
    }
    // Availability changes preserve the immutable content and original confirmation identity.
    await tx.insert(memoryVersions).values({
      memoryId: record.id,
      version: nextVersion,
      body: updated.body,
      bodyHash: updated.bodyHash,
      applicability: updated.applicability,
      evidenceRefs: updated.evidenceRefs,
      uncertainties: updated.uncertainties,
      provenance: updated.provenance,
      changedBy: input.actor.id,
      changeReason: deleting ? '用户删除记忆。' : body.reason,
      confirmation:
        updated.confirmedAt && updated.confirmedBy && updated.confirmationReason
          ? {
              actorId: updated.confirmedBy,
              at: updated.confirmedAt.toISOString(),
              reason: updated.confirmationReason,
            }
          : null,
    });
    if (status !== 'active')
      await tx
        .update(memoryIndexEntries)
        .set({ lifecycle: deleting ? 'cleanup_pending' : 'stale', updatedAt: now })
        .where(
          and(
            eq(memoryIndexEntries.teamId, record.teamId),
            eq(memoryIndexEntries.memoryId, record.id),
            sql`${memoryIndexEntries.lifecycle} <> 'deleted'`,
          ),
        );
    if (record.type !== 'candidate')
      await enqueueMemorySync(tx, {
        teamId: record.teamId,
        memoryId: record.id,
        version: nextVersion,
        action: deleting ? 'delete' : status === 'active' ? 'upsert' : 'disable',
      });
    return { memoryId: record.id, beforeVersion: record.currentVersion };
  }

  private async result(
    tx: MemoryTransaction,
    refs: References,
    operation: MemoryWriteOperation,
    teamId: string,
  ) {
    const row = await this.record(tx, refs.memoryId, teamId);
    const memory = await this.publicMemory(tx, row);
    if (operation === 'saveMemoryCandidate') return memory;
    const [job] = await tx
      .select()
      .from(memorySyncJobs)
      .where(
        and(
          eq(memorySyncJobs.memoryId, row.id),
          eq(memorySyncJobs.targetVersion, row.currentVersion),
          eq(
            memorySyncJobs.action,
            row.status === 'deleted' ? 'delete' : row.status === 'disabled' ? 'disable' : 'upsert',
          ),
        ),
      );
    if (!job && row.type !== 'candidate') throw new Error('MEMORY_SYNC_JOB_MISSING');
    const syncJob: MemorySyncJob | null = job
      ? {
          id: job.id,
          memoryId: job.memoryId,
          targetVersion: job.targetVersion,
          action: job.action,
          status: job.status,
          targetScopes: job.targetScopes,
          attemptCount: job.attemptCount,
          lastError: job.lastError,
          leaseOwner: null,
          leaseToken: null,
          leaseExpiresAt: null,
          createdAt: job.createdAt.toISOString(),
          finishedAt: job.finishedAt?.toISOString() ?? null,
        }
      : null;
    return operation === 'confirmMemory'
      ? {
          candidate: await this.publicMemory(tx, await this.record(tx, refs.candidateId!, teamId)),
          confirmed: memory,
          syncJob,
        }
      : { memory, syncJob };
  }

  private async publicMemory(tx: MemoryTransaction, row: Record): Promise<Memory> {
    const [memory] = await this.publicMemories(tx, [row]);
    return memory!;
  }

  /** Shapes a page of records with a fixed number of queries instead of five per row. */
  private async publicMemories(tx: MemoryTransaction, rows: Record[]): Promise<Memory[]> {
    if (!rows.length) return [];
    const teamId = rows[0]!.teamId;
    const visible = rows.filter((row) => row.status !== 'deleted');
    const deleted = rows.filter((row) => row.status === 'deleted');
    const syncable = rows.filter((row) => row.type !== 'candidate');
    const displays = visible.length
      ? await tx
          .select({
            id: memoryRecords.id,
            sourceTaskTitle: tasks.title,
            confirmedByName: members.displayName,
            confirmedId: confirmedExperience.id,
            confirmedStatus: confirmedExperience.status,
          })
          .from(memoryRecords)
          .leftJoin(tasks, and(eq(tasks.id, memoryRecords.sourceTaskId), eq(tasks.teamId, teamId)))
          .leftJoin(
            members,
            and(eq(members.id, memoryRecords.confirmedBy), eq(members.teamId, teamId)),
          )
          .leftJoin(
            confirmedExperience,
            and(
              eq(confirmedExperience.sourceCandidateId, memoryRecords.id),
              eq(confirmedExperience.teamId, teamId),
              eq(confirmedExperience.accountId, memoryRecords.accountId),
              eq(confirmedExperience.type, 'confirmed_experience'),
            ),
          )
          .where(
            and(
              eq(memoryRecords.teamId, teamId),
              inArray(
                memoryRecords.id,
                visible.map((row) => row.id),
              ),
            ),
          )
      : [];
    const jobs = syncable.length
      ? await tx
          .select()
          .from(memorySyncJobs)
          .where(
            inArray(
              memorySyncJobs.memoryId,
              syncable.map((row) => row.id),
            ),
          )
      : [];
    const deletedIds = deleted.map((row) => row.id);
    const copies = deletedIds.length
      ? await tx
          .select()
          .from(memoryIndexEntries)
          .where(
            and(
              eq(memoryIndexEntries.teamId, teamId),
              inArray(memoryIndexEntries.memoryId, deletedIds),
              sql`${memoryIndexEntries.lifecycle} <> 'deleted'`,
            ),
          )
      : [];
    const failedCleanup = deletedIds.length
      ? await tx
          .select()
          .from(memorySyncJobs)
          .where(
            and(
              inArray(memorySyncJobs.memoryId, deletedIds),
              eq(memorySyncJobs.status, 'failed'),
              sql`${memorySyncJobs.action} IN ('delete','cleanup')`,
            ),
          )
      : [];
    const inFlightWrites = deletedIds.length
      ? await tx
          .select({ memoryId: memorySyncJobs.memoryId })
          .from(memorySyncJobs)
          .where(
            and(
              inArray(memorySyncJobs.memoryId, deletedIds),
              eq(memorySyncJobs.action, 'upsert'),
              eq(memorySyncJobs.status, 'running'),
            ),
          )
      : [];
    const displayById = new Map(displays.map((display) => [display.id, display]));
    const actionFor = (row: Record) =>
      row.status === 'deleted' ? 'delete' : row.status === 'disabled' ? 'disable' : 'upsert';
    return rows.map((row) => {
      const display = displayById.get(row.id);
      const job = jobs.find(
        (candidate) =>
          candidate.memoryId === row.id &&
          candidate.targetVersion === row.currentVersion &&
          candidate.action === actionFor(row),
      );
      const rowCopies = copies.filter((copy) => copy.memoryId === row.id);
      const rowFailedCleanup = failedCleanup.filter((entry) => entry.memoryId === row.id);
      const rowInFlight = inFlightWrites.filter((entry) => entry.memoryId === row.id);
      return {
        sourceTaskTitle: display?.sourceTaskTitle ?? null,
        confirmedByName: display?.confirmedByName ?? null,
        confirmedExperience:
          display?.confirmedId && display.confirmedStatus
            ? { id: display.confirmedId, status: display.confirmedStatus }
            : null,
        lastSyncError: job?.lastError ?? null,
        cleanupStatus:
          row.status !== 'deleted' || row.type === 'candidate'
            ? 'not_required'
            : rowFailedCleanup.length
              ? 'failed'
              : rowCopies.length || rowInFlight.length || job?.status !== 'succeeded'
                ? 'pending'
                : 'history_retained',
        id: row.id,
        teamId: row.teamId,
        accountId: row.accountId,
        type: row.type,
        body: row.body,
        version: row.currentVersion,
        status: row.status,
        scope: row.scope,
        applicability: ApplicabilitySchema.parse(row.applicability),
        provenance: row.provenance,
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
        syncStatus: row.type === 'candidate' ? 'not_required' : (job?.status ?? 'pending'),
        deletedAt: row.deletedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    });
  }

  async checkIndexes(input: { actor: Actor; accountId: string; key: string; requestId: string }) {
    if (
      !z.uuid().safeParse(input.accountId).success ||
      input.key.length < 16 ||
      input.key.length > 128
    )
      throw invalid('账号或动作标识无效。');
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout='5s'`);
      await tx.execute(sql`SET LOCAL statement_timeout='10s'`);
      await lockEditorialTeam(tx, input.actor.teamId);
      await this.member(tx, input.actor);
      const [account] = await tx
        .select()
        .from(accounts)
        .where(and(eq(accounts.id, input.accountId), eq(accounts.teamId, input.actor.teamId)))
        .for('share');
      if (!account) throw notFound();
      const scopeHash = digest([
          input.actor.teamId,
          input.actor.id,
          'checkMemoryIndexes',
          input.accountId,
        ]),
        keyHash = digest(input.key);
      const [prior] = await tx
        .select()
        .from(idempotencyRecords)
        .where(
          and(eq(idempotencyRecords.scopeHash, scopeHash), eq(idempotencyRecords.keyHash, keyHash)),
        );
      const now = new Date();
      if (prior && prior.expiresAt > now)
        return { data: prior.responseBody as { queuedCount: number }, replayed: true };
      const records = await tx
        .select()
        .from(memoryRecords)
        .where(
          and(
            eq(memoryRecords.teamId, input.actor.teamId),
            eq(memoryRecords.accountId, input.accountId),
            sql`${memoryRecords.type} <> 'candidate'`,
          ),
        )
        .for('update');
      for (const record of records) {
        const action =
          record.status === 'active'
            ? 'upsert'
            : record.status === 'disabled'
              ? 'disable'
              : 'delete';
        await tx
          .insert(memorySyncJobs)
          .values({
            teamId: record.teamId,
            memoryId: record.id,
            targetVersion: record.currentVersion,
            action,
          })
          .onConflictDoUpdate({
            target: [memorySyncJobs.memoryId, memorySyncJobs.targetVersion, memorySyncJobs.action],
            set: {
              status: 'pending',
              nextRunAt: now,
              finishedAt: null,
              lastError: null,
              attemptLimit: sql`${memorySyncJobs.attemptCount}+4`,
              leaseOwner: null,
              leaseToken: null,
              leaseExpiresAt: null,
            },
            setWhere: sql`${memorySyncJobs.status} IN ('failed','succeeded')`,
          });
        await tx
          .update(memorySyncJobs)
          .set({
            status: 'pending',
            nextRunAt: now,
            finishedAt: null,
            lastError: null,
            attemptLimit: sql`${memorySyncJobs.attemptCount}+4`,
            leaseOwner: null,
            leaseToken: null,
            leaseExpiresAt: null,
          })
          .where(
            and(
              eq(memorySyncJobs.memoryId, record.id),
              eq(memorySyncJobs.status, 'failed'),
              eq(memorySyncJobs.action, 'cleanup'),
            ),
          );
      }
      const data = { queuedCount: records.length };
      await tx.insert(auditEvents).values({
        teamId: input.actor.teamId,
        actorType: 'member',
        actorId: input.actor.id,
        action: 'memory.index_check_requested',
        targetType: 'account',
        targetId: input.accountId,
        outcome: 'succeeded',
        reason: '用户请求技术核对并恢复索引，不重新确认记忆。',
        requestId: input.requestId,
      });
      if (prior) await tx.delete(idempotencyRecords).where(eq(idempotencyRecords.id, prior.id));
      await tx.insert(idempotencyRecords).values({
        scopeHash,
        keyHash,
        requestFingerprint: digest(input.accountId),
        status: 'completed',
        responseStatus: 202,
        responseBody: data,
        expiresAt: new Date(now.getTime() + 86400_000),
      });
      return { data, replayed: false };
    });
  }

  async get(input: { memoryId: string; actor: Actor }): Promise<Memory> {
    return this.db.transaction(async (tx) => {
      await this.member(tx, input.actor);
      return this.publicMemory(tx, await this.record(tx, input.memoryId, input.actor.teamId));
    });
  }

  async list(input: { actor: Actor; query: unknown }) {
    const parsed = z
      .strictObject({
        accountId: z.uuid(),
        purpose: z.literal('management'),
        query: z.string().trim().min(1).max(4000).optional(),
        type: z
          .enum(['account_preference', 'task_fact', 'candidate', 'confirmed_experience'])
          .optional(),
        status: z.enum(['active', 'disabled', 'deleted']).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(512).optional(),
      })
      .safeParse(input.query);
    if (!parsed.success) throw invalid('此入口供人工管理，请使用 management 用途及有效筛选条件。');
    const query = parsed.data;
    return this.db.transaction(async (tx) => {
      await this.member(tx, input.actor);
      const [account] = await tx
        .select()
        .from(accounts)
        .where(and(eq(accounts.id, query.accountId), eq(accounts.teamId, input.actor.teamId)));
      if (!account) throw notFound();
      const scope = digest([
        input.actor.teamId,
        query.accountId,
        query.type ?? null,
        query.status ?? null,
        query.query?.toLowerCase() ?? null,
      ]);
      let before: string | undefined;
      if (query.cursor) {
        try {
          const cursor = JSON.parse(Buffer.from(query.cursor, 'base64url').toString('utf8'));
          if (cursor.scope !== scope || !z.uuid().safeParse(cursor.before).success)
            throw new Error();
          before = cursor.before;
        } catch {
          throw new AuthError(400, 'VALIDATION_ERROR', '分页位置无效或筛选已变化。');
        }
      }
      const limit = query.limit ?? 20;
      const rows = await tx
        .select()
        .from(memoryRecords)
        .where(
          and(
            eq(memoryRecords.teamId, input.actor.teamId),
            eq(memoryRecords.accountId, query.accountId),
            query.type ? eq(memoryRecords.type, query.type) : undefined,
            query.status ? eq(memoryRecords.status, query.status) : undefined,
            query.query
              ? sql`(strpos(lower(${memoryRecords.id}::text), lower(${query.query})) > 0 OR strpos(lower(${memoryRecords.type}), lower(${query.query})) > 0 OR (${memoryRecords.status} <> 'deleted' AND strpos(lower(${memoryRecords.body}), lower(${query.query})) > 0))`
              : undefined,
            before
              ? sql`(${memoryRecords.createdAt}, ${memoryRecords.id}) < (SELECT created_at,id FROM memory_records WHERE id=${before}::uuid AND team_id=${input.actor.teamId}::uuid AND account_id=${query.accountId}::uuid)`
              : undefined,
          ),
        )
        .orderBy(desc(memoryRecords.createdAt), desc(memoryRecords.id))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      return {
        items: await this.publicMemories(tx, page),
        nextCursor:
          rows.length > limit
            ? Buffer.from(JSON.stringify({ scope, before: page.at(-1)!.id })).toString('base64url')
            : null,
      };
    });
  }

  async suggestions(input: { taskId: string; actor: Actor }): Promise<PreferenceSuggestions> {
    return this.db.transaction(async (tx) => {
      await this.member(tx, input.actor);
      const task = await this.task(tx, input.taskId, input.actor);
      const hash = sourceHash(await preferenceSources(tx, task));
      const [job] = await tx
        .select()
        .from(preferenceExtractions)
        .where(
          and(
            eq(preferenceExtractions.taskId, task.id),
            eq(preferenceExtractions.teamId, input.actor.teamId),
            eq(preferenceExtractions.sourceHash, hash),
          ),
        );
      if (!job)
        return {
          extractionId: null,
          status: 'unavailable',
          suggestions: [],
          error: '此任务尚无自动整理记录。',
        };
      const saved = await tx
        .select()
        .from(memoryRecords)
        .where(
          and(
            eq(memoryRecords.teamId, input.actor.teamId),
            eq(memoryRecords.sourceTaskId, task.id),
            eq(memoryRecords.type, 'account_preference'),
          ),
        );
      return {
        extractionId: job.id,
        status: job.status,
        error: job.error ? '偏好整理暂未完成，后台将按重试策略处理；失败不影响任务。' : null,
        suggestions: (job.suggestions ?? []).flatMap((value, index) => {
          const prior = saved.find((row) => row.sourceEventKey === `preference:${job.id}:${index}`);
          if (!value || prior?.status === 'deleted') return [];
          return [
            { ...PreferenceSuggestionSchema.parse(value), index, savedMemoryId: prior?.id ?? null },
          ];
        }),
      };
    });
  }
}
