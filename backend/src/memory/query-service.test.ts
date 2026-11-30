import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isMemoryApplicable,
  isMemoryQueryRoleAllowed,
  isValidMemoryIndexProjection,
} from './query-service.js';
import { memoryIndexEntries, memoryRecords, memoryVersions } from '../schema.js';

const base = {
  accountId: 'account-1',
  platform: 'douyin',
  roles: ['content', 'review'],
  purposes: ['creation'],
};

test('only Content and Review may query confirmed experience in the first release', () => {
  assert.equal(isMemoryQueryRoleAllowed('content'), true);
  assert.equal(isMemoryQueryRoleAllowed('review'), true);
  assert.equal(isMemoryQueryRoleAllowed('supervisor'), false);
  assert.equal(isMemoryQueryRoleAllowed('research'), false);
  assert.equal(isMemoryQueryRoleAllowed('unknown'), false);
});

test('governed memory applicability matches the bound account, role, purpose, and task', () => {
  assert.equal(
    isMemoryApplicable({
      value: { ...base, taskId: null },
      accountId: 'account-1',
      taskId: 'task-1',
      role: 'content',
      purpose: 'creation',
    }),
    true,
  );
  assert.equal(
    isMemoryApplicable({
      value: { ...base, taskId: 'task-other' },
      accountId: 'account-1',
      taskId: 'task-1',
      role: 'content',
      purpose: 'creation',
    }),
    false,
  );
  assert.equal(
    isMemoryApplicable({
      value: { ...base, taskId: null },
      accountId: 'account-1',
      taskId: 'task-1',
      role: 'research',
      purpose: 'creation',
    }),
    false,
  );
  assert.equal(
    isMemoryApplicable({
      value: { ...base, accountId: 'account-other', taskId: null },
      accountId: 'account-1',
      taskId: 'task-1',
      role: 'content',
      purpose: 'creation',
    }),
    false,
  );
  assert.equal(
    isMemoryApplicable({
      value: { ...base, platform: 'weibo', taskId: null },
      accountId: 'account-1',
      taskId: 'task-1',
      role: 'content',
      purpose: 'creation',
    }),
    false,
  );
});

test('business body is returned only when current record, version and active index hashes agree', () => {
  const body = 'confirmed body';
  const bodyHash = createHash('sha256').update(body, 'utf8').digest('hex');
  const current = {
    id: 'm1',
    currentVersion: 2,
    body,
    bodyHash,
  } as unknown as typeof memoryRecords.$inferSelect;
  const record = {
    id: 'm1',
    currentVersion: 2,
    body,
    bodyHash,
    status: 'active',
    type: 'confirmed_experience',
    confirmedVersion: 2,
  } as unknown as typeof memoryRecords.$inferSelect;
  const version = { version: 2, body, bodyHash } as unknown as typeof memoryVersions.$inferSelect;
  const entry = {
    version: 2,
    contentHash: bodyHash,
    lifecycle: 'active',
  } as unknown as typeof memoryIndexEntries.$inferSelect;
  assert.equal(isValidMemoryIndexProjection({ current, record, version, entry }), true);
  assert.equal(
    isValidMemoryIndexProjection({
      current: { ...current, currentVersion: 1 },
      record,
      version,
      entry,
    }),
    false,
  );
  assert.equal(
    isValidMemoryIndexProjection({
      current,
      record,
      version,
      entry: { ...entry, lifecycle: 'stale' },
    }),
    false,
  );
  assert.equal(
    isValidMemoryIndexProjection({
      current,
      record,
      version: { ...version, body: 'changed' },
      entry,
    }),
    false,
  );
});
