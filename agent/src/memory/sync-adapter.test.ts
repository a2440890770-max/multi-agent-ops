import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { applyMemorySyncWithPort, type MemorySyncPort } from './sync-adapter.js';
import type { MemorySyncRequest } from '@multi-agent-ops/shared';

const digest = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const ids = {
  jobId: '11111111-1111-4111-8111-111111111111',
  memoryId: '22222222-2222-4222-8222-222222222222',
  teamId: '33333333-3333-4333-8333-333333333333',
  accountId: '44444444-4444-4444-8444-444444444444',
  leaseToken: '55555555-5555-4555-8555-555555555555',
};

function port(overrides: Partial<MemorySyncPort> = {}) {
  const calls: { method: string; args: unknown[] }[] = [];
  const client = {
    async add(...args: unknown[]) {
      calls.push({ method: 'add', args });
      return { results: [{ id: 'provider-1' }] };
    },
    async get(id: string) {
      calls.push({ method: 'get', args: [id] });
      return { id, memory: 'body', hash: 'mem0-md5' };
    },
    async update(...args: unknown[]) {
      calls.push({ method: 'update', args });
      return { message: 'updated' };
    },
    async delete(id: string) {
      calls.push({ method: 'delete', args: [id] });
      return { message: 'deleted' };
    },
    ...overrides,
  } as unknown as MemorySyncPort;
  return { client, calls };
}

test('upsert uses explicit infer:false and returns the provider ID with the business SHA-256', async () => {
  const body = '新记忆正文';
  const { client, calls } = port();
  const request: MemorySyncRequest = {
    ...ids,
    leaseOwner: 'worker-1',
    action: 'upsert',
    targetVersion: 1,
    userId: 'team:team-1:account:account-1',
    body,
    bodyHash: digest(body),
    metadata: { memory_type: 'confirmed_experience' },
  };
  const result = await applyMemorySyncWithPort(request, client, 'mem0_test');
  assert.equal(calls[0]?.method, 'add');
  assert.equal((calls[0]?.args[1] as { infer: boolean }).infer, false);
  assert.deepEqual(result.entries, [
    { collection: 'mem0_test', providerId: 'provider-1', contentHash: digest(body) },
  ]);
  assert.equal(result.sqliteHistoryRetained, false);
});

test('disable updates metadata; delete removes known vector and discloses SQLite history retention', async () => {
  const { client, calls } = port();
  const base = {
    jobId: ids.jobId,
    memoryId: ids.memoryId,
    leaseToken: ids.leaseToken,
    leaseOwner: 'worker-1',
    targetVersion: 1,
    userId: 'team:team-1:account:account-1',
    providerIds: [{ providerId: 'provider-1', contentHash: digest('body') }],
  };
  const disabled = await applyMemorySyncWithPort(
    {
      ...base,
      action: 'disable',
      metadata: { business_memory_id: ids.memoryId },
    },
    client,
    'mem0_test',
  );
  assert.deepEqual(
    calls.map((call) => call.method),
    ['get', 'update'],
  );
  assert.equal(
    (calls[1]?.args[1] as { metadata: { lifecycle: string } }).metadata.lifecycle,
    'disabled',
  );
  assert.equal(disabled.sqliteHistoryRetained, false);

  calls.length = 0;
  const deleted = await applyMemorySyncWithPort({ ...base, action: 'delete' }, client, 'mem0_test');
  assert.deepEqual(
    calls.map((call) => call.method),
    ['get', 'delete'],
  );
  assert.equal(deleted.sqliteHistoryRetained, true);
});

test('body hash mismatch refuses to write to Mem0', async () => {
  const { client, calls } = port();
  const request: MemorySyncRequest = {
    ...ids,
    leaseOwner: 'worker-1',
    action: 'upsert',
    targetVersion: 1,
    userId: 'team:team-1:account:account-1',
    body: 'changed',
    bodyHash: digest('old'),
    metadata: {},
  };
  await assert.rejects(
    applyMemorySyncWithPort(request, client, 'mem0_test'),
    /MEMORY_BODY_HASH_MISMATCH/,
  );
  assert.deepEqual(calls, []);
});
