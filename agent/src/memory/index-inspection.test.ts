import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { inspectMemoryIndexWithClient, type IndexSqlClient } from './index-inspection.js';

const teamId = randomUUID(),
  accountId = randomUUID();
const input = {
  jobId: randomUUID(),
  memoryId: randomUUID(),
  leaseToken: randomUUID(),
  leaseOwner: 'test',
  action: 'upsert' as const,
  targetVersion: 1,
  teamId,
  accountId,
  userId: `team:${teamId}:account:${accountId}`,
};

test('不完整扫描不能作为完整结果返回；失败回滚且不泄露正文', async () => {
  const queries: string[] = [];
  let pages = 0;
  const client: IndexSqlClient = {
    async query(sql) {
      queries.push(sql);
      if (!sql.startsWith('SELECT')) return { rows: [] };
      if (++pages > 1) throw new Error('synthetic failure');
      return {
        rows: Array.from({ length: 500 }, () => ({
          id: randomUUID(),
          payload: { data: 'synthetic body', sync_job_id: input.jobId, business_version: 1 },
        })),
      };
    },
  };
  await assert.rejects(
    inspectMemoryIndexWithClient(input, client, 'mem0_test'),
    /synthetic failure/,
  );
  assert.equal(pages, 2);
  assert.ok(queries.includes('ROLLBACK'));
  assert.ok(!queries.includes('COMMIT'));
});

test('范围不匹配或集合名注入在访问数据库前拒绝', async () => {
  let calls = 0;
  const client: IndexSqlClient = {
    async query() {
      calls++;
      return { rows: [] };
    },
  };
  await assert.rejects(
    inspectMemoryIndexWithClient({ ...input, userId: 'foreign' }, client, 'mem0_test'),
    /SCOPE_INVALID/,
  );
  await assert.rejects(
    inspectMemoryIndexWithClient(input, client, 'mem0_test;drop_table'),
    /SCOPE_INVALID/,
  );
  assert.equal(calls, 0);
});
