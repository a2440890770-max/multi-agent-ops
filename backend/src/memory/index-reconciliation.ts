import { and, eq, inArray, lte, sql } from 'drizzle-orm';
import {
  MemoryIndexInspectionResultSchema,
  type MemoryIndexInspectionResult,
} from '@multi-agent-ops/shared';
import type { createBusinessDatabase } from '../database.js';
import { memoryRecords, memorySyncJobs, memoryIndexEntries } from '../schema.js';

type Database = ReturnType<typeof createBusinessDatabase>['db'];
type Job = typeof memorySyncJobs.$inferSelect;

/** Adopt only attributable SDK projections; missing IDs are inferred only from complete scans. */
export async function reconcileMemoryIndex(
  db: Database,
  job: Job,
  token: string,
  value: MemoryIndexInspectionResult,
) {
  const result = MemoryIndexInspectionResultSchema.parse(value);
  if (result.jobId !== job.id || result.memoryId !== job.memoryId)
    throw new Error('MEMORY_INSPECTION_SCOPE_INVALID');
  return db.transaction(async (tx) => {
    const [lease] = await tx
      .select()
      .from(memorySyncJobs)
      .where(
        and(
          eq(memorySyncJobs.id, job.id),
          eq(memorySyncJobs.status, 'running'),
          eq(memorySyncJobs.leaseToken, token),
          sql`${memorySyncJobs.leaseExpiresAt} > clock_timestamp()`,
        ),
      )
      .for('update');
    if (!lease) throw new Error('MEMORY_SYNC_LEASE_LOST');
    const [record] = await tx
      .select()
      .from(memoryRecords)
      .where(and(eq(memoryRecords.id, job.memoryId), eq(memoryRecords.teamId, job.teamId)))
      .for('update');
    if (!record) throw new Error('MEMORY_RECORD_MISSING');
    const known = await tx
      .select()
      .from(memoryIndexEntries)
      .where(
        and(
          eq(memoryIndexEntries.memoryId, record.id),
          eq(memoryIndexEntries.collection, result.collection),
        ),
      )
      .for('update');
    const jobIds = [...new Set(result.entries.map((entry) => entry.jobId))];
    const origins = jobIds.length
      ? await tx.select().from(memorySyncJobs).where(inArray(memorySyncJobs.id, jobIds))
      : [];
    const seen = new Set<string>();
    let canonical: (typeof result.entries)[number] | undefined;
    for (const entry of result.entries) {
      if (seen.has(entry.providerId)) throw new Error('MEMORY_INSPECTION_DUPLICATE_ID');
      seen.add(entry.providerId);
      const origin = origins.find(
        (origin) =>
          origin.id === entry.jobId &&
          origin.teamId === job.teamId &&
          origin.memoryId === record.id,
      );
      const existing = known.find((row) => row.providerId === entry.providerId);
      if (!origin || (origin.action !== 'upsert' && !existing))
        throw new Error('MEMORY_INSPECTION_UNATTRIBUTABLE_ID');
      const version = origin.action === 'upsert' ? origin.targetVersion : existing!.version;
      if (version > record.currentVersion) throw new Error('MEMORY_INSPECTION_FUTURE_VERSION');
      const current =
        record.status === 'active' &&
        record.type !== 'candidate' &&
        version === record.currentVersion &&
        entry.version === version &&
        entry.contentHash === record.bodyHash &&
        entry.declaredHash === record.bodyHash &&
        entry.lifecycle === 'active' &&
        (record.type !== 'confirmed_experience' ||
          record.confirmedVersion === record.currentVersion);
      if (current && !canonical) canonical = entry;
      const lifecycle =
        current && canonical?.providerId === entry.providerId
          ? 'active'
          : record.status === 'disabled' &&
              existing?.lifecycle !== 'cleanup_pending' &&
              entry.contentHash === record.bodyHash &&
              entry.version === version
            ? 'stale'
            : 'cleanup_pending';
      if (existing && existing.version > version)
        throw new Error('MEMORY_INSPECTION_VERSION_REGRESSION');
      await tx
        .insert(memoryIndexEntries)
        .values({
          teamId: job.teamId,
          memoryId: record.id,
          version,
          collection: result.collection,
          providerId: entry.providerId,
          jobId: origin.id,
          contentHash: entry.contentHash,
          lifecycle,
        })
        .onConflictDoUpdate({
          target: [memoryIndexEntries.collection, memoryIndexEntries.providerId],
          set: {
            version,
            jobId: origin.id,
            contentHash: entry.contentHash,
            lifecycle,
            cleanupError: null,
            updatedAt: new Date(),
          },
          setWhere: and(
            eq(memoryIndexEntries.teamId, job.teamId),
            eq(memoryIndexEntries.memoryId, record.id),
          )!,
        });
    }
    const missing = known.filter((entry) => !seen.has(entry.providerId));
    if (missing.length)
      await tx
        .update(memoryIndexEntries)
        .set({ lifecycle: 'deleted', cleanupError: null, updatedAt: new Date() })
        .where(
          inArray(
            memoryIndexEntries.id,
            missing.map((entry) => entry.id),
          ),
        );
    const [dirty] = await tx
      .select({ id: memoryIndexEntries.id })
      .from(memoryIndexEntries)
      .where(
        and(
          eq(memoryIndexEntries.memoryId, record.id),
          eq(memoryIndexEntries.lifecycle, 'cleanup_pending'),
          lte(memoryIndexEntries.version, record.currentVersion),
        ),
      )
      .limit(1);
    if (dirty && job.action !== 'delete' && job.action !== 'cleanup')
      await tx
        .insert(memorySyncJobs)
        .values({
          teamId: record.teamId,
          memoryId: record.id,
          targetVersion: record.currentVersion,
          action: 'cleanup',
          status: 'pending',
        })
        .onConflictDoUpdate({
          target: [memorySyncJobs.memoryId, memorySyncJobs.targetVersion, memorySyncJobs.action],
          set: {
            status: 'pending',
            targetScopes: [],
            nextRunAt: new Date(),
            finishedAt: null,
            lastError: null,
            attemptLimit: sql`CASE WHEN ${memorySyncJobs.status}='succeeded' THEN ${memorySyncJobs.attemptCount}+4 ELSE ${memorySyncJobs.attemptLimit} END`,
          },
          setWhere: inArray(memorySyncJobs.status, ['pending', 'succeeded']),
        });
    return canonical;
  });
}
