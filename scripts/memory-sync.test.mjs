import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import test from 'node:test';
import pg from 'pg';
import { runMigrations } from './migrations.mjs';
import { createBusinessDatabase } from '../backend/src/database.ts';
import { MemorySyncWorker } from '../backend/src/memory/sync-worker.ts';
import { AgentClient } from '../backend/src/agent-client.ts';
import { createAgentService } from '../agent/src/service.ts';
import { applyMemorySyncWithPort } from '../agent/src/memory/sync-adapter.ts';

test('禁用同步经真实 Worker/HTTP/Adapter 完成，停用目标记忆已知的当前及旧索引', async (t) => {
  const envPath = new URL('../.env', import.meta.url);
  const env = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
  const adminUrl = process.env.MIGRATION_TEST_ADMIN_URL
    ? new URL(process.env.MIGRATION_TEST_ADMIN_URL)
    : new URL(`postgresql://127.0.0.1:${env.POSTGRES_PORT || '5432'}/postgres`);
  if (!process.env.MIGRATION_TEST_ADMIN_URL) {
    if (!env.POSTGRES_USER || !env.POSTGRES_PASSWORD)
      throw new Error('需要本机管理配置；测试只创建和删除随机命名的隔离数据库。');
    adminUrl.username = env.POSTGRES_USER;
    adminUrl.password = env.POSTGRES_PASSWORD;
  }
  if (!['127.0.0.1', 'localhost'].includes(adminUrl.hostname))
    throw new Error('同步测试只允许本机隔离数据库。');
  const databaseName = `memory_sync_test_${randomBytes(8).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl.href, connectionTimeoutMillis: 5000 });
  const target = new URL(adminUrl);
  target.pathname = `/${databaseName}`;
  let created = false,
    client,
    business,
    service,
    worker;
  t.after(async () => {
    try {
      await worker?.stop();
      await service?.close();
      await business?.close();
      await client?.end();
      if (created) await admin.query(`DROP DATABASE "${databaseName}"`);
    } finally {
      await admin.end();
    }
  });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  created = true;
  client = new pg.Client({ connectionString: target.href, connectionTimeoutMillis: 5000 });
  await client.connect();
  await runMigrations(client, 'migrate');
  business = createBusinessDatabase(target.href);
  const hash = createHash('sha256').update('synthetic body').digest('hex');

  async function seed(teamId, accountId) {
    teamId ??= (await client.query("INSERT INTO teams(name) VALUES ('sync test') RETURNING id"))
      .rows[0].id;
    accountId ??= (
      await client.query(
        "INSERT INTO accounts(team_id,display_name,platform) VALUES ($1,'test','douyin') RETURNING id",
        [teamId],
      )
    ).rows[0].id;
    const scope = {
      accountId,
      platform: 'douyin',
      roles: ['content'],
      purposes: ['creation'],
      taskId: null,
    };
    const memoryId = (
      await client.query(
        `INSERT INTO memory_records(team_id,account_id,platform,type,current_version,status,body,body_hash,applicability,scope)
       VALUES ($1,$2,'douyin','account_preference',2,'disabled','synthetic body',$3,$4,'account') RETURNING id`,
        [teamId, accountId, hash, scope],
      )
    ).rows[0].id;
    for (const version of [1, 2])
      await client.query(
        `INSERT INTO memory_versions(memory_id,version,body,body_hash,applicability,change_reason)
       VALUES ($1,$2,'synthetic body',$3,$4,'test')`,
        [memoryId, version, hash, scope],
      );
    const jobId = (
      await client.query(
        `INSERT INTO memory_sync_jobs(team_id,memory_id,target_version,action,status,finished_at)
       VALUES ($1,$2,2,'disable','succeeded',clock_timestamp()) RETURNING id`,
        [teamId, memoryId],
      )
    ).rows[0].id;
    const entries = [
      { providerId: randomUUID(), version: 2, lifecycle: 'active' },
      { providerId: randomUUID(), version: 1, lifecycle: 'active' },
      { providerId: randomUUID(), version: 2, lifecycle: 'cleanup_pending' },
    ];
    for (const entry of entries)
      await client.query(
        `INSERT INTO memory_index_entries(team_id,memory_id,version,collection,provider_id,job_id,content_hash,lifecycle)
       VALUES ($1,$2,$3,'mem0_test',$4,$5,$6,$7)`,
        [teamId, memoryId, entry.version, entry.providerId, jobId, hash, entry.lifecycle],
      );
    return { teamId, accountId, jobId, entries };
  }
  const selected = await seed();
  const sameTeam = await seed(selected.teamId, selected.accountId);
  const otherTeam = await seed();
  await client.query("UPDATE memory_sync_jobs SET status='pending',finished_at=NULL WHERE id=$1", [
    selected.jobId,
  ]);
  const token = 'a'.repeat(64);
  const updates = [];
  service = createAgentService({
    serviceToken: token,
    backendBaseUrl: 'http://127.0.0.1:3001',
    isMemorySyncReady: async () => true,
    inspectMemoryIndex: async (request) => ({
      jobId: request.jobId,
      memoryId: request.memoryId,
      collection: 'mem0_test',
      complete: true,
      entries: (
        await client.query('SELECT * FROM memory_index_entries WHERE memory_id=$1', [
          request.memoryId,
        ])
      ).rows
        .filter((row) => row.lifecycle !== 'deleted')
        .map((row) => ({
          providerId: row.provider_id,
          jobId: row.job_id,
          version: row.version,
          contentHash: row.content_hash,
          declaredHash: row.content_hash,
          lifecycle: 'active',
        })),
    }),
    checkMemorySync: (value) => worker.authorize(value),
    runMemorySync: (request) =>
      applyMemorySyncWithPort(
        request,
        {
          async get(id) {
            return { id };
          },
          async update(id, value) {
            updates.push({ id, value });
            return {};
          },
          async add() {
            throw new Error('unexpected add');
          },
          async delete() {
            throw new Error('unexpected delete');
          },
        },
        'mem0_test',
      ),
  });
  service.server.listen(0, '127.0.0.1');
  await once(service.server, 'listening');
  worker = new MemorySyncWorker(
    business.db,
    new AgentClient({
      baseUrl: `http://127.0.0.1:${service.server.address().port}`,
      serviceToken: token,
    }),
  );
  worker.start();
  let completed;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    completed = (
      await client.query('SELECT status,last_error FROM memory_sync_jobs WHERE id=$1', [
        selected.jobId,
      ])
    ).rows[0];
    if (completed.status === 'succeeded' || completed.last_error) break;
    await delay(20);
  }
  assert.equal(completed.status, 'succeeded');
  assert.equal(completed.last_error, null);
  assert.equal(worker.readiness, 'ready');
  assert.deepEqual(
    updates.map(({ id }) => id).sort(),
    [selected.entries[0].providerId, selected.entries[1].providerId].sort(),
  );
  assert.equal(updates[0].value.metadata.lifecycle, 'disabled');
  const actual = new Map(
    (await client.query('SELECT provider_id,lifecycle FROM memory_index_entries')).rows.map(
      (row) => [row.provider_id, row.lifecycle],
    ),
  );
  for (const record of [selected, sameTeam, otherTeam])
    for (const entry of record.entries)
      assert.equal(
        actual.get(entry.providerId),
        record === selected && entry.lifecycle === 'active' ? 'stale' : entry.lifecycle,
      );
});
