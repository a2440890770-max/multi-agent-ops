import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runMemoryIndexSearch, runMemorySearchWorker } from './search-runtime.js';

const input = { query: '中文经验', userId: 'team:test:account:test' };
test('search worker releases its process after an IPC result; provider text cannot cross the port', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'memory-search-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const worker = join(root, 'worker.cjs');
  await writeFile(
    worker,
    "process.once('message', () => process.send({candidates:[{collection:'mem0_test',providerId:String(process.pid),score:0.7}]}, () => process.exit(0)))",
  );
  const result = await runMemorySearchWorker(input, process.env, new AbortController().signal, {
    worker,
    timeoutMs: 3000,
  });
  assert.equal(result.candidates.length, 1);
  assert.throws(() => process.kill(Number(result.candidates[0]!.providerId), 0), { code: 'ESRCH' });
  await writeFile(
    worker,
    "process.once('message', () => process.send({candidates:[{collection:'mem0_test',providerId:'id',score:0.7,body:'forged'}]}, () => process.exit(0)))",
  );
  await assert.rejects(
    runMemorySearchWorker(input, process.env, new AbortController().signal, {
      worker,
      timeoutMs: 3000,
    }),
  );
});

test('search worker timeout/cancellation kills a stuck process and does not retry it', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'memory-search-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const worker = join(root, 'worker.cjs');
  await writeFile(worker, "process.once('message', () => { setInterval(() => {}, 1000); })");
  const controller = new AbortController();
  const pending = runMemorySearchWorker(input, process.env, controller.signal, {
    worker,
    timeoutMs: 3000,
  });
  controller.abort();
  await assert.rejects(pending, /MEMORY_SEARCH_TRANSIENT/);
  await assert.rejects(
    runMemorySearchWorker(input, process.env, new AbortController().signal, {
      worker,
      timeoutMs: 100,
    }),
    /MEMORY_SEARCH_TRANSIENT/,
  );
  await assert.rejects(
    runMemoryIndexSearch(input, {}, new AbortController().signal),
    /MEMORY_SEARCH_UNAVAILABLE/,
  );
});
