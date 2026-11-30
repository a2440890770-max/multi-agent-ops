import assert from 'node:assert/strict';
import test from 'node:test';
import { MEMORY_SYNC_MAX_ATTEMPTS, memorySyncRetryDelay } from './sync-worker.js';

test('memory sync retries use 1/5/30 minute backoff and three retries after the initial attempt', () => {
  assert.equal(memorySyncRetryDelay(1), 60_000);
  assert.equal(memorySyncRetryDelay(2), 300_000);
  assert.equal(memorySyncRetryDelay(3), 1_800_000);
  assert.equal(MEMORY_SYNC_MAX_ATTEMPTS, 4);
});
