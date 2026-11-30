import pg from 'pg';
import { createHash } from 'node:crypto';
import {
  MemoryIndexInspectionRequestSchema,
  MemoryIndexInspectionResultSchema,
  type MemoryIndexInspectionRequest,
} from '@multi-agent-ops/shared';
import { readMemoryConfig } from '../memory-config.js';

export interface IndexSqlClient {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

/** Serializes SDK writes and inspection even after an HTTP caller disconnects. */
export async function withMemoryIndexLock<T>(
  env: NodeJS.ProcessEnv,
  userId: string,
  memoryId: string,
  work: (client: IndexSqlClient, collection: string) => Promise<T>,
): Promise<T> {
  const config = readMemoryConfig(env);
  const client = new pg.Client({
    connectionString: config.databaseUrl,
    connectionTimeoutMillis: 5000,
  });
  const scope = `memory-adapter:${userId}:${memoryId}`;
  let locked = false;
  try {
    await client.connect();
    await client.query("SET statement_timeout='10s'");
    const result = await client.query(
      'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',
      [scope],
    );
    locked = result.rows[0]?.locked === true;
    if (!locked) throw new Error('MEMORY_INDEX_BUSY');
    return await work(client, config.collectionName);
  } finally {
    if (locked)
      await client
        .query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [scope])
        .catch(() => undefined);
    await client.end().catch(() => undefined);
  }
}

/** One consistent read-only snapshot, all keyset pages; never embeds or searches. */
export async function inspectMemoryIndexWithClient(
  value: MemoryIndexInspectionRequest,
  client: IndexSqlClient,
  collection: string,
) {
  const request = MemoryIndexInspectionRequestSchema.parse(value);
  if (
    !/^mem0_[a-z0-9_]{1,45}$/.test(collection) ||
    request.userId !== `team:${request.teamId}:account:${request.accountId}`
  )
    throw new Error('MEMORY_INSPECTION_SCOPE_INVALID');
  const entries = [];
  let after: string | null = null;
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    for (;;) {
      const page = await client.query(
        `SELECT id, payload FROM public."${collection}"
        WHERE payload->>'user_id'=$1 AND payload->>'business_memory_id'=$2
          AND payload->>'team_id'=$3 AND payload->>'account_id'=$4
          AND ($5::uuid IS NULL OR id>$5::uuid) ORDER BY id LIMIT 500`,
        [request.userId, request.memoryId, request.teamId, request.accountId, after],
      );
      for (const row of page.rows) {
        const payload = row.payload as Record<string, unknown>;
        if (typeof payload?.data !== 'string') throw new Error('MEMORY_INDEX_PAYLOAD_INVALID');
        entries.push({
          providerId: row.id,
          jobId: payload.sync_job_id,
          version: Number(payload.business_version),
          contentHash: createHash('sha256').update(payload.data, 'utf8').digest('hex'),
          declaredHash: typeof payload.body_hash === 'string' ? payload.body_hash : null,
          lifecycle: typeof payload.lifecycle === 'string' ? payload.lifecycle : null,
        });
      }
      if (page.rows.length < 500) break;
      const next = String(page.rows.at(-1)!.id);
      if (next === after) throw new Error('MEMORY_INSPECTION_CURSOR_STALLED');
      after = next;
    }
    const result = MemoryIndexInspectionResultSchema.parse({
      jobId: request.jobId,
      memoryId: request.memoryId,
      collection,
      complete: true,
      entries,
    });
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

export async function inspectMemoryIndex(
  value: MemoryIndexInspectionRequest,
  env: NodeJS.ProcessEnv = process.env,
) {
  const request = MemoryIndexInspectionRequestSchema.parse(value);
  return withMemoryIndexLock(env, request.userId, request.memoryId, (client, collection) =>
    inspectMemoryIndexWithClient(request, client, collection),
  );
}
