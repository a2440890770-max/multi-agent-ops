import { createHash } from 'node:crypto';
import pg from 'pg';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Memory as Mem0Memory } from 'mem0ai/oss';
import {
  MemorySyncRequestSchema,
  type MemorySyncRequest,
  type MemorySyncResult,
} from '@multi-agent-ops/shared';
import { buildMemorySdkConfig, readMemoryConfig } from '../memory-config.js';
import { withMemoryIndexLock, inspectMemoryIndexWithClient } from './index-inspection.js';

let clientPromise: Promise<Mem0Memory> | undefined;

function getClient(env: NodeJS.ProcessEnv): Promise<Mem0Memory> {
  if (!clientPromise) {
    clientPromise = (async () => {
      const config = readMemoryConfig(env);
      const sdkConfig = buildMemorySdkConfig(env);
      await mkdir(dirname(config.historyPath), { recursive: true, mode: 0o700 });
      await mkdir(config.stateDirectory, { recursive: true, mode: 0o700 });
      process.env.MEM0_TELEMETRY = 'false';
      process.env.MEM0_DIR = config.stateDirectory;
      const { Memory } = await import('mem0ai/oss');
      return new Memory(sdkConfig);
    })().catch((error) => {
      clientPromise = undefined;
      throw error;
    });
  }
  return clientPromise;
}

export async function memorySyncReady(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  let config: ReturnType<typeof readMemoryConfig>;
  try {
    config = readMemoryConfig(env);
    buildMemorySdkConfig(env);
  } catch {
    return false;
  }
  const client = new pg.Client({
    connectionString: config.databaseUrl,
    connectionTimeoutMillis: 3000,
  });
  try {
    await client.connect();
    const extension = await client.query("SELECT 1 FROM pg_extension WHERE extname='vector'");
    if (!extension.rowCount) return false;
    const table = await client.query(
      "SELECT to_regclass('public.mem0_embedding_profiles_v2') AS name",
    );
    if (!table.rows[0]?.name) return false;
    const profile = await client.query(
      'SELECT model, dimension, config_fingerprint FROM mem0_embedding_profiles_v2 WHERE collection_name=$1',
      [config.collectionName],
    );
    const expected = createHash('sha256')
      .update(
        JSON.stringify(['openai', config.embeddingBaseUrl, config.model, config.dimension, 'v1']),
      )
      .digest('hex');
    return (
      profile.rows[0]?.model === config.model &&
      profile.rows[0]?.dimension === config.dimension &&
      profile.rows[0]?.config_fingerprint === expected
    );
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const sha = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

export interface MemorySyncPort {
  add(
    messages: string,
    config: Parameters<Mem0Memory['add']>[1],
  ): Promise<Awaited<ReturnType<Mem0Memory['add']>>>;
  get(memoryId: string): Promise<Awaited<ReturnType<Mem0Memory['get']>>>;
  update(
    memoryId: string,
    config: Parameters<Mem0Memory['update']>[1],
  ): Promise<Awaited<ReturnType<Mem0Memory['update']>>>;
  delete(memoryId: string): Promise<Awaited<ReturnType<Mem0Memory['delete']>>>;
}

export async function applyMemorySyncWithPort(
  request: MemorySyncRequest,
  memory: MemorySyncPort,
  collectionName: string,
): Promise<MemorySyncResult> {
  const entries: MemorySyncResult['entries'] = [];
  if (request.action === 'upsert') {
    if (sha(request.body) !== request.bodyHash) throw new Error('MEMORY_BODY_HASH_MISMATCH');
    const added = await memory.add(request.body, {
      userId: request.userId,
      infer: false,
      metadata: {
        ...request.metadata,
        business_memory_id: request.memoryId,
        business_version: request.targetVersion,
        team_id: request.teamId,
        account_id: request.accountId,
        body_hash: request.bodyHash,
        sync_job_id: request.jobId,
        lifecycle: 'active',
        schema_version: 1,
      },
    });
    for (const item of added.results) {
      if (typeof item.id !== 'string' || !item.id) continue;
      entries.push({
        collection: collectionName,
        providerId: item.id,
        contentHash: request.bodyHash,
      });
    }
    if (!entries.length) throw new Error('MEMORY_UPSERT_RETURNED_NO_IDS');
  } else if (request.action === 'disable') {
    for (const { providerId, contentHash } of request.providerIds) {
      const stored = await memory.get(providerId);
      if (stored)
        await memory.update(providerId, {
          metadata: { ...request.metadata, ...stored.metadata, lifecycle: 'disabled' },
        });
      entries.push({ collection: collectionName, providerId, contentHash });
    }
  } else {
    for (const { providerId, contentHash } of request.providerIds) {
      if (await memory.get(providerId)) await memory.delete(providerId);
      entries.push({ collection: collectionName, providerId, contentHash });
    }
  }
  return {
    jobId: request.jobId,
    action: request.action,
    targetVersion: request.targetVersion,
    entries,
    sqliteHistoryRetained: request.action === 'delete' || request.action === 'cleanup',
  };
}

export async function applyMemorySync(
  value: MemorySyncRequest,
  env: NodeJS.ProcessEnv = process.env,
): Promise<MemorySyncResult> {
  const request = MemorySyncRequestSchema.parse(value);
  const config = readMemoryConfig(env);
  const memory = await getClient(env);
  return withMemoryIndexLock(env, request.userId, request.memoryId, async (client, collection) => {
    if (request.action === 'upsert') {
      const found = await inspectMemoryIndexWithClient(
        {
          jobId: request.jobId,
          leaseToken: request.leaseToken,
          leaseOwner: request.leaseOwner,
          action: request.action,
          targetVersion: request.targetVersion,
          memoryId: request.memoryId,
          teamId: request.teamId,
          accountId: request.accountId,
          userId: request.userId,
        },
        client,
        collection,
      );
      const existing = found.entries.find(
        (entry) =>
          entry.jobId === request.jobId &&
          entry.version === request.targetVersion &&
          entry.contentHash === request.bodyHash &&
          entry.declaredHash === request.bodyHash &&
          entry.lifecycle === 'active',
      );
      if (existing)
        return {
          jobId: request.jobId,
          action: request.action,
          targetVersion: request.targetVersion,
          entries: [
            { collection, providerId: existing.providerId, contentHash: existing.contentHash },
          ],
          sqliteHistoryRetained: false,
        };
    }
    return applyMemorySyncWithPort(request, memory, config.collectionName);
  });
}
