import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, lte, or, sql } from 'drizzle-orm';
import type {
  MemorySyncRequest,
  MemorySyncResult,
  MemoryIndexInspectionRequest,
  MemoryIndexInspectionResult,
} from '@multi-agent-ops/shared';
import { MemorySyncAuthorizationSchema, MemorySyncRequestSchema } from '@multi-agent-ops/shared';
import { MemoryIndexInspectionRequestSchema } from '@multi-agent-ops/shared';
import { reconcileMemoryIndex } from './index-reconciliation.js';
import type { createBusinessDatabase } from '../database.js';
import { AgentServiceError, type AgentClient } from '../agent-client.js';
import {
  accounts,
  memoryIndexEntries,
  memoryRecords,
  memorySyncJobs,
  memoryVersions,
} from '../schema.js';

export type MemorySyncWorkerState = 'stopped' | 'starting' | 'ready' | 'not_ready' | 'idle';
type Database = ReturnType<typeof createBusinessDatabase>['db'];
type Job = typeof memorySyncJobs.$inferSelect;

const LEASE_MS = 60_000;
const HEARTBEAT_MS = 20_000;
const POLL_MS = 1_000;
const REQUEST_TIMEOUT_MS = 45_000;
const RETRY_DELAYS_MS = [60_000, 300_000, 1_800_000];
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
export function memorySyncRetryDelay(attemptCount: number) {
  return RETRY_DELAYS_MS[attemptCount - 1] ?? RETRY_DELAYS_MS.at(-1)!;
}

export const MEMORY_SYNC_MAX_ATTEMPTS = MAX_ATTEMPTS;

export function enqueueMemorySync(
  tx: Parameters<Parameters<Database['transaction']>[0]>[0],
  input: {
    teamId: string;
    memoryId: string;
    version: number;
    action: Job['action'];
    targetScopes?: string[];
  },
) {
  return tx
    .insert(memorySyncJobs)
    .values({
      teamId: input.teamId,
      memoryId: input.memoryId,
      targetVersion: input.version,
      action: input.action,
      targetScopes: input.targetScopes ?? [],
      status: 'pending',
      attemptCount: 0,
      nextRunAt: new Date(),
    })
    .onConflictDoNothing({
      target: [memorySyncJobs.memoryId, memorySyncJobs.targetVersion, memorySyncJobs.action],
    })
    .returning({ id: memorySyncJobs.id });
}

export class MemorySyncWorker {
  readonly workerId = randomUUID();
  private state: MemorySyncWorkerState = 'stopped';
  private stopped = true;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private polling: Promise<void> | undefined;
  private active:
    | {
        job: Job;
        token: string;
        controller: AbortController;
        requestHash: string | null;
        operation: 'sync' | 'inspect';
      }
    | undefined;
  private nextReadinessCheckAt = 0;

  constructor(
    private readonly db: Database,
    private readonly agent: Pick<
      AgentClient,
      'memorySyncReady' | 'runMemorySync' | 'inspectMemoryIndex'
    >,
  ) {}

  get readiness() {
    return this.state;
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.state = 'starting';
    this.nextReadinessCheckAt = 0;
    this.schedule(0);
  }

  async stop() {
    this.stopped = true;
    this.state = 'stopped';
    if (this.timer) clearTimeout(this.timer);
    if (this.heartbeat) clearInterval(this.heartbeat);
    // process() clears `active` in its finally block, so the lease must be captured before
    // awaiting it — otherwise shutdown leaves the job leased for the full lease window.
    const lease = this.active ? { id: this.active.job.id, token: this.active.token } : undefined;
    this.active?.controller.abort();
    await this.polling;
    this.state = 'stopped';
    if (lease) await this.releaseLease(lease.id, lease.token);
  }

  private schedule(delay = POLL_MS) {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.polling = this.poll()
        .catch(() => undefined)
        .finally(() => {
          this.polling = undefined;
          this.schedule();
        });
    }, delay);
    this.timer.unref();
  }

  private async poll() {
    if (this.stopped || this.active) return;
    const [due] = await this.db
      .select({ id: memorySyncJobs.id })
      .from(memorySyncJobs)
      .where(
        or(
          and(
            eq(memorySyncJobs.status, 'pending'),
            lte(memorySyncJobs.nextRunAt, sql`clock_timestamp()`),
          ),
          and(
            eq(memorySyncJobs.status, 'running'),
            lte(memorySyncJobs.leaseExpiresAt, sql`clock_timestamp()`),
          ),
        ),
      )
      .limit(1);
    if (!due) {
      this.state = 'idle';
      return;
    }
    if (this.state === 'idle' || Date.now() >= this.nextReadinessCheckAt) {
      try {
        this.state = (await this.agent.memorySyncReady(AbortSignal.timeout(5000)))
          ? 'ready'
          : 'not_ready';
      } catch {
        this.state = 'not_ready';
      }
      this.nextReadinessCheckAt = Date.now() + 30_000;
    }
    if (this.state !== 'ready') return;
    const claimed = await this.claim();
    if (!claimed) return;
    await this.process(claimed.job, claimed.recoveryOnly);
  }

  private claim(): Promise<{ job: Job; recoveryOnly: boolean } | undefined> {
    return this.db.transaction(async (tx) => {
      const [job] = await tx
        .select()
        .from(memorySyncJobs)
        .where(
          or(
            and(
              eq(memorySyncJobs.status, 'pending'),
              lte(memorySyncJobs.nextRunAt, sql`clock_timestamp()`),
            ),
            and(
              eq(memorySyncJobs.status, 'running'),
              lte(memorySyncJobs.leaseExpiresAt, sql`clock_timestamp()`),
            ),
          ),
        )
        .orderBy(asc(memorySyncJobs.nextRunAt), asc(memorySyncJobs.createdAt))
        .limit(1)
        .for('update', { skipLocked: true });
      if (!job) return undefined;
      const token = randomUUID();
      const [claimed] = await tx
        .update(memorySyncJobs)
        .set({
          status: 'running',
          attemptCount:
            job.attemptCount >= job.attemptLimit ? job.attemptCount : job.attemptCount + 1,
          leaseOwner: this.workerId,
          leaseToken: token,
          leaseExpiresAt: sql`clock_timestamp() + ${LEASE_MS} * interval '1 millisecond'`,
          finishedAt: null,
          lastError: null,
        })
        .where(eq(memorySyncJobs.id, job.id))
        .returning();
      return claimed
        ? { job: claimed, recoveryOnly: job.attemptCount >= job.attemptLimit }
        : undefined;
    });
  }

  private async process(job: Job, recoveryOnly: boolean) {
    const token = job.leaseToken;
    if (!token) return;
    const controller = new AbortController();
    this.active = { job, token, controller, requestHash: null, operation: 'inspect' };
    this.heartbeat = setInterval(() => {
      void this.renewLease(job.id, token)
        .then((renewed) => {
          if (!renewed) controller.abort();
        })
        .catch(() => controller.abort());
    }, HEARTBEAT_MS);
    this.heartbeat.unref();
    let mutationStarted = false;
    try {
      const inspected = await this.inspect(job, token, controller.signal);
      const built = await this.buildRequest(job, token);
      if (!built) {
        await this.finish(job.id, token, {
          code: 'MEMORY_SYNC_SUPERSEDED',
          message: '目标版本已过时或当前状态不再需要该操作；未执行外部写入。',
          retryable: false,
        });
        return;
      }
      const request = MemorySyncRequestSchema.parse(built);
      const recovered = this.recoveredResult(request, inspected);
      if (recovered) {
        await this.applyResult(job, token, recovered);
        return;
      }
      if (recoveryOnly) throw new Error('MEMORY_SYNC_ATTEMPTS_EXHAUSTED');
      this.active.operation = 'sync';
      this.active.requestHash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
      mutationStarted = true;
      const result = await this.agent.runMemorySync(
        request,
        AbortSignal.any([controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      );
      controller.signal.throwIfAborted();
      await this.applyResult(job, token, result);
    } catch (error) {
      if (mutationStarted && !controller.signal.aborted) {
        try {
          const inspected = await this.inspect(job, token, controller.signal);
          const built = await this.buildRequest(job, token);
          if (!built) {
            await this.finish(job.id, token, {
              code: 'MEMORY_SYNC_SUPERSEDED',
              message: '核对后目标已失效，副本按当前状态处理。',
              retryable: false,
            });
            return;
          }
          const recovered = this.recoveredResult(built, inspected);
          if (recovered) {
            await this.applyResult(job, token, recovered);
            return;
          }
        } catch {
          /* Remain unknown; the next bounded attempt must inspect first. */
        }
      }
      await this.fail(job, token, error, mutationStarted);
    } finally {
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = undefined;
      this.active = undefined;
    }
  }

  private async buildInspection(job: Job, token: string): Promise<MemoryIndexInspectionRequest> {
    const [record] = await this.db
      .select()
      .from(memoryRecords)
      .where(and(eq(memoryRecords.id, job.memoryId), eq(memoryRecords.teamId, job.teamId)));
    if (!record) throw new Error('MEMORY_RECORD_MISSING');
    return MemoryIndexInspectionRequestSchema.parse({
      jobId: job.id,
      leaseToken: token,
      leaseOwner: this.workerId,
      action: job.action,
      targetVersion: job.targetVersion,
      memoryId: record.id,
      teamId: record.teamId,
      accountId: record.accountId,
      userId: `team:${record.teamId}:account:${record.accountId}`,
    });
  }

  private async inspect(job: Job, token: string, signal: AbortSignal) {
    const request = await this.buildInspection(job, token);
    if (!this.active) throw new Error('MEMORY_SYNC_LEASE_LOST');
    this.active.operation = 'inspect';
    this.active.requestHash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    const snapshot = await this.agent.inspectMemoryIndex(
      request,
      AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    );
    signal.throwIfAborted();
    const canonical = await reconcileMemoryIndex(this.db, job, token, snapshot);
    return { snapshot, canonical };
  }

  private recoveredResult(
    request: MemorySyncRequest,
    inspected: {
      snapshot: MemoryIndexInspectionResult;
      canonical: MemoryIndexInspectionResult['entries'][number] | undefined;
    },
  ): MemorySyncResult | null {
    if (request.action === 'upsert') {
      const entry = inspected.canonical;
      if (
        !entry ||
        entry.jobId !== request.jobId ||
        entry.version !== request.targetVersion ||
        entry.contentHash !== request.bodyHash
      )
        return null;
      return {
        jobId: request.jobId,
        action: request.action,
        targetVersion: request.targetVersion,
        sqliteHistoryRetained: false,
        entries: [
          {
            collection: inspected.snapshot.collection,
            providerId: entry.providerId,
            contentHash: entry.contentHash,
          },
        ],
      };
    }
    if (
      request.action === 'disable'
        ? request.providerIds.some(
            (entry) =>
              !inspected.snapshot.entries.some(
                (found) => found.providerId === entry.providerId && found.lifecycle === 'disabled',
              ),
          )
        : request.providerIds.length > 0
    )
      return null;
    return {
      jobId: request.jobId,
      action: request.action,
      targetVersion: request.targetVersion,
      sqliteHistoryRetained: request.action !== 'disable',
      entries: request.providerIds.map((entry) => ({
        ...entry,
        collection: inspected.snapshot.collection,
      })),
    };
  }

  private async buildRequest(job: Job, leaseToken: string): Promise<MemorySyncRequest | null> {
    const [record] = await this.db
      .select()
      .from(memoryRecords)
      .where(and(eq(memoryRecords.teamId, job.teamId), eq(memoryRecords.id, job.memoryId)));
    if (!record) return null;
    const userId = `team:${record.teamId}:account:${record.accountId}`;
    if (job.action === 'upsert') {
      if (
        record.type === 'candidate' ||
        record.status !== 'active' ||
        record.currentVersion !== job.targetVersion ||
        !record.body ||
        (record.type === 'confirmed_experience' &&
          record.confirmedVersion !== record.currentVersion)
      )
        return null;
      const [version] = await this.db
        .select()
        .from(memoryVersions)
        .where(
          and(
            eq(memoryVersions.memoryId, job.memoryId),
            eq(memoryVersions.version, job.targetVersion),
          ),
        );
      if (
        !version?.body ||
        version.body !== record.body ||
        !version.bodyHash ||
        version.bodyHash !== record.bodyHash
      )
        return null;
      const account = (
        await this.db.select().from(accounts).where(eq(accounts.id, record.accountId)).limit(1)
      )[0];
      if (!account || account.teamId !== record.teamId || account.platform !== 'douyin')
        return null;
      return {
        jobId: job.id,
        leaseToken,
        leaseOwner: this.workerId,
        action: 'upsert',
        targetVersion: job.targetVersion,
        memoryId: record.id,
        teamId: record.teamId,
        accountId: record.accountId,
        body: version.body,
        bodyHash: version.bodyHash,
        userId,
        metadata: {
          memory_type: record.type,
          platform: record.platform,
          applicability: record.applicability,
          source_task_id: record.sourceTaskId,
        },
      };
    }
    let providerIds: { providerId: string; contentHash: string }[];
    if (job.action === 'disable') {
      if (record.status !== 'disabled' || record.currentVersion !== job.targetVersion) return null;
      const rows = await this.db
        .select()
        .from(memoryIndexEntries)
        .where(
          and(
            eq(memoryIndexEntries.teamId, job.teamId),
            eq(memoryIndexEntries.memoryId, job.memoryId),
            lte(memoryIndexEntries.version, job.targetVersion),
            inArray(memoryIndexEntries.lifecycle, ['active', 'stale']),
          ),
        );
      providerIds = rows.map(({ providerId, contentHash }) => ({ providerId, contentHash }));
      return {
        jobId: job.id,
        leaseToken,
        leaseOwner: this.workerId,
        action: 'disable',
        memoryId: record.id,
        targetVersion: job.targetVersion,
        userId,
        providerIds,
        metadata: {
          business_memory_id: job.memoryId,
          business_version: job.targetVersion,
          lifecycle: 'disabled',
        },
      };
    }
    const rows = await this.db
      .select()
      .from(memoryIndexEntries)
      .where(
        and(
          eq(memoryIndexEntries.teamId, job.teamId),
          eq(memoryIndexEntries.memoryId, job.memoryId),
        ),
      );
    const targetIds = job.action === 'cleanup' ? new Set(job.targetScopes) : null;
    if (job.action === 'delete' && record.status !== 'deleted') return null;
    providerIds = rows
      .filter(
        (row) =>
          row.lifecycle !== 'deleted' &&
          row.version <= job.targetVersion &&
          (job.action !== 'cleanup' ||
            (row.lifecycle === 'cleanup_pending' &&
              (!targetIds?.size || targetIds.has(row.providerId)))),
      )
      .map(({ providerId, contentHash }) => ({ providerId, contentHash }));
    return {
      jobId: job.id,
      leaseToken,
      leaseOwner: this.workerId,
      action: job.action,
      memoryId: record.id,
      targetVersion: job.targetVersion,
      userId,
      providerIds,
    };
  }

  async authorize(value: unknown) {
    const parsed = MemorySyncAuthorizationSchema.safeParse(value);
    if (!parsed.success) return false;
    const request = parsed.data;
    if (
      !this.active ||
      this.active.job.id !== request.jobId ||
      this.active.token !== request.leaseToken ||
      this.active.requestHash !== request.requestHash ||
      this.active.operation !== request.operation ||
      request.leaseOwner !== this.workerId
    )
      return false;
    if (request.phase === 'begin') {
      const fresh =
        request.operation === 'inspect'
          ? await this.buildInspection(this.active.job, this.active.token)
          : await this.buildRequest(this.active.job, this.active.token);
      if (
        !fresh ||
        createHash('sha256')
          .update(
            JSON.stringify(
              request.operation === 'inspect'
                ? MemoryIndexInspectionRequestSchema.parse(fresh)
                : MemorySyncRequestSchema.parse(fresh),
            ),
          )
          .digest('hex') !== request.requestHash
      )
        return false;
    }
    const [job] = await this.db
      .select()
      .from(memorySyncJobs)
      .where(
        and(
          eq(memorySyncJobs.id, request.jobId),
          eq(memorySyncJobs.status, 'running'),
          eq(memorySyncJobs.leaseOwner, request.leaseOwner),
          eq(memorySyncJobs.leaseToken, request.leaseToken),
          eq(memorySyncJobs.action, request.action),
          eq(memorySyncJobs.targetVersion, request.targetVersion),
          sql`${memorySyncJobs.leaseExpiresAt} > clock_timestamp()`,
        ),
      )
      .limit(1);
    return !!job && request.leaseOwner === this.workerId;
  }

  private async applyResult(job: Job, token: string, result: MemorySyncResult) {
    await this.db.transaction(async (tx) => {
      const [currentJob] = await tx
        .select()
        .from(memorySyncJobs)
        .where(
          and(
            eq(memorySyncJobs.id, job.id),
            eq(memorySyncJobs.leaseToken, token),
            eq(memorySyncJobs.status, 'running'),
            sql`${memorySyncJobs.leaseExpiresAt} > clock_timestamp()`,
          ),
        )
        .for('update');
      if (!currentJob) return;
      const [record] = await tx
        .select()
        .from(memoryRecords)
        .where(and(eq(memoryRecords.teamId, job.teamId), eq(memoryRecords.id, job.memoryId)))
        .for('update');
      if (!record) throw new Error('MEMORY_RECORD_MISSING');
      if (job.action === 'upsert') {
        const live =
          record.status === 'active' &&
          record.currentVersion === job.targetVersion &&
          (record.type !== 'confirmed_experience' ||
            record.confirmedVersion === record.currentVersion);
        const all = await tx
          .select()
          .from(memoryIndexEntries)
          .where(
            and(
              eq(memoryIndexEntries.teamId, job.teamId),
              eq(memoryIndexEntries.memoryId, job.memoryId),
            ),
          )
          .for('update');
        const returned = new Set(
          result.entries.map((entry) => `${entry.collection}:${entry.providerId}`),
        );
        for (const entry of result.entries) {
          // Never let an older receipt replace a newer mapping of the same provider ID.
          if (
            all.some(
              (old) =>
                old.collection === entry.collection &&
                old.providerId === entry.providerId &&
                old.version > job.targetVersion,
            )
          )
            continue;
          await tx
            .insert(memoryIndexEntries)
            .values({
              teamId: job.teamId,
              memoryId: job.memoryId,
              version: job.targetVersion,
              collection: entry.collection,
              providerId: entry.providerId,
              jobId: job.id,
              contentHash: entry.contentHash,
              lifecycle: live ? 'active' : 'cleanup_pending',
            })
            .onConflictDoUpdate({
              target: [memoryIndexEntries.collection, memoryIndexEntries.providerId],
              set: {
                version: job.targetVersion,
                jobId: job.id,
                contentHash: entry.contentHash,
                lifecycle: live ? 'active' : 'cleanup_pending',
                cleanupError: null,
                updatedAt: new Date(),
              },
              setWhere: and(
                eq(memoryIndexEntries.teamId, job.teamId),
                eq(memoryIndexEntries.memoryId, job.memoryId),
                lte(memoryIndexEntries.version, job.targetVersion),
              )!,
            });
        }
        if (live) {
          const obsolete = all.filter(
            (entry) =>
              entry.lifecycle !== 'deleted' &&
              entry.version <= job.targetVersion &&
              !returned.has(`${entry.collection}:${entry.providerId}`),
          );
          if (obsolete.length)
            await tx
              .update(memoryIndexEntries)
              .set({ lifecycle: 'cleanup_pending', updatedAt: new Date() })
              .where(
                inArray(
                  memoryIndexEntries.id,
                  obsolete.map((entry) => entry.id),
                ),
              );
        }
        const [dirty] = await tx
          .select({ id: memoryIndexEntries.id })
          .from(memoryIndexEntries)
          .where(
            and(
              eq(memoryIndexEntries.memoryId, job.memoryId),
              eq(memoryIndexEntries.lifecycle, 'cleanup_pending'),
              lte(memoryIndexEntries.version, job.targetVersion),
            ),
          )
          .limit(1);
        if (dirty)
          await tx
            .insert(memorySyncJobs)
            .values({
              teamId: job.teamId,
              memoryId: job.memoryId,
              targetVersion: job.targetVersion,
              action: 'cleanup',
              status: 'pending',
              targetScopes: [],
            })
            .onConflictDoUpdate({
              target: [
                memorySyncJobs.memoryId,
                memorySyncJobs.targetVersion,
                memorySyncJobs.action,
              ],
              set: {
                status: 'pending',
                targetScopes: [],
                attemptLimit: sql`CASE WHEN ${memorySyncJobs.status}='succeeded' THEN ${memorySyncJobs.attemptCount}+4 ELSE ${memorySyncJobs.attemptLimit} END`,
                nextRunAt: new Date(),
                finishedAt: null,
                lastError: null,
                leaseOwner: null,
                leaseToken: null,
                leaseExpiresAt: null,
              },
              setWhere: inArray(memorySyncJobs.status, ['pending', 'succeeded']),
            });
      } else {
        for (const entry of result.entries) {
          await tx
            .update(memoryIndexEntries)
            .set({
              lifecycle: job.action === 'disable' ? 'stale' : 'deleted',
              cleanupError: null,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(memoryIndexEntries.teamId, job.teamId),
                eq(memoryIndexEntries.memoryId, job.memoryId),
                eq(memoryIndexEntries.collection, entry.collection),
                eq(memoryIndexEntries.providerId, entry.providerId),
                eq(memoryIndexEntries.contentHash, entry.contentHash),
                lte(memoryIndexEntries.version, job.targetVersion),
                job.action === 'disable'
                  ? inArray(memoryIndexEntries.lifecycle, ['active', 'stale'])
                  : eq(memoryIndexEntries.lifecycle, 'cleanup_pending'),
              ),
            );
        }
      }
      // New stale receipts may arrive while a cleanup is in flight; drain them on another pass.
      const [remaining] =
        job.action === 'cleanup'
          ? await tx
              .select({ id: memoryIndexEntries.id })
              .from(memoryIndexEntries)
              .where(
                and(
                  eq(memoryIndexEntries.memoryId, job.memoryId),
                  eq(memoryIndexEntries.lifecycle, 'cleanup_pending'),
                  lte(memoryIndexEntries.version, job.targetVersion),
                ),
              )
              .limit(1)
          : [];
      await tx
        .update(memorySyncJobs)
        .set({
          status: remaining
            ? job.attemptCount >= job.attemptLimit
              ? 'failed'
              : 'pending'
            : 'succeeded',
          finishedAt: remaining && job.attemptCount < job.attemptLimit ? null : new Date(),
          leaseOwner: null,
          leaseToken: null,
          leaseExpiresAt: null,
          nextRunAt: new Date(),
          ...(remaining ? { targetScopes: [] } : {}),
          lastError:
            remaining && job.attemptCount >= job.attemptLimit
              ? {
                  code: 'MEMORY_CLEANUP_ATTEMPTS_EXHAUSTED',
                  message: '清理尚未完成，已达到自动处理上限。',
                  retryable: false,
                }
              : result.sqliteHistoryRetained
                ? {
                    code: 'SQLITE_HISTORY_RETAINED',
                    message: '向量操作完成；SDK SQLite 历史保留，不能声明全部副本擦除。',
                    retryable: false,
                  }
                : null,
        })
        .where(and(eq(memorySyncJobs.id, job.id), eq(memorySyncJobs.leaseToken, token)));
    });
  }

  private async fail(job: Job, token: string, error: unknown, mutationStarted = false) {
    const limitReached =
      error instanceof Error && error.message === 'MEMORY_SYNC_ATTEMPTS_EXHAUSTED';
    const message = mutationStarted
      ? 'MEMORY_SYNC_OUTCOME_UNKNOWN'
      : limitReached
        ? 'MEMORY_SYNC_ATTEMPTS_EXHAUSTED'
        : error instanceof AgentServiceError
          ? error.code
          : 'MEMORY_INDEX_INSPECTION_FAILED';
    const exhausted = job.attemptCount >= job.attemptLimit;
    const delay = memorySyncRetryDelay(
      job.attemptCount - Math.max(0, job.attemptLimit - MAX_ATTEMPTS),
    );
    await this.db
      .update(memorySyncJobs)
      .set({
        status: exhausted ? 'failed' : 'pending',
        nextRunAt: new Date(Date.now() + delay),
        lastError: {
          code: message,
          message: mutationStarted
            ? '执行结果待核对；重试前先检查索引，未认定写入失败。'
            : limitReached
              ? '自动处理已达到上限；本次仅核对，未再次写入向量。'
              : '索引核对未完成；未继续执行向量写入。',
          retryable: !exhausted,
        },
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
        finishedAt: exhausted ? new Date() : null,
      })
      .where(
        and(
          eq(memorySyncJobs.id, job.id),
          eq(memorySyncJobs.leaseToken, token),
          eq(memorySyncJobs.status, 'running'),
        ),
      );
  }

  private async renewLease(jobId: string, token: string) {
    const result = await this.db
      .update(memorySyncJobs)
      .set({
        leaseExpiresAt: sql`clock_timestamp() + ${LEASE_MS} * interval '1 millisecond'`,
      })
      .where(
        and(
          eq(memorySyncJobs.id, jobId),
          eq(memorySyncJobs.leaseOwner, this.workerId),
          eq(memorySyncJobs.leaseToken, token),
          eq(memorySyncJobs.status, 'running'),
          sql`${memorySyncJobs.leaseExpiresAt} > clock_timestamp()`,
        ),
      )
      .returning({ id: memorySyncJobs.id });
    return result.length === 1;
  }

  private async finish(
    jobId: string,
    token: string,
    error: { code: string; message: string; retryable: boolean } | null,
  ) {
    await this.db
      .update(memorySyncJobs)
      .set({
        status: 'succeeded',
        finishedAt: new Date(),
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
        lastError: error,
      })
      .where(
        and(
          eq(memorySyncJobs.id, jobId),
          eq(memorySyncJobs.leaseToken, token),
          eq(memorySyncJobs.status, 'running'),
        ),
      );
  }

  private async releaseLease(jobId: string, token: string) {
    await this.db
      .update(memorySyncJobs)
      .set({
        status: 'pending',
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
        nextRunAt: new Date(),
      })
      .where(
        and(
          eq(memorySyncJobs.id, jobId),
          eq(memorySyncJobs.leaseToken, token),
          eq(memorySyncJobs.status, 'running'),
        ),
      );
  }
}
