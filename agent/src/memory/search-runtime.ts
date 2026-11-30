import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MemoryIndexSearchResultSchema } from '@multi-agent-ops/shared';
import { buildMemorySdkConfig, projectRoot, readMemoryConfig } from '../memory-config.js';

export class MemorySearchError extends Error {
  constructor(readonly code: 'MEMORY_SEARCH_TRANSIENT' | 'MEMORY_SEARCH_UNAVAILABLE') {
    super(code);
  }
}

/** A fresh process bounds each attempt and releases Mem0's non-closeable pools on exit. */
export async function runMemoryIndexSearch(
  input: { query: string; userId: string },
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  try {
    readMemoryConfig(env);
    buildMemorySdkConfig(env);
  } catch {
    throw new MemorySearchError('MEMORY_SEARCH_UNAVAILABLE');
  }
  signal.throwIfAborted();
  const worker = fileURLToPath(
    new URL(
      import.meta.url.endsWith('.ts') ? './search-worker.ts' : './search-worker.js',
      import.meta.url,
    ),
  );
  return runMemorySearchWorker(input, env, signal, { worker, timeoutMs: 20_000 });
}

/** Host-owned process boundary, also exercised with offline fixture workers. */
export function runMemorySearchWorker(
  input: { query: string; userId: string },
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  options: { worker: string; timeoutMs: number },
) {
  signal.throwIfAborted();
  const { worker, timeoutMs } = options;
  return new Promise<ReturnType<typeof MemoryIndexSearchResultSchema.parse>>((resolve, reject) => {
    const child = fork(worker, [], {
      cwd: projectRoot,
      env,
      execArgv: worker.endsWith('.ts') ? ['--import', 'tsx'] : [],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let result: unknown;
    let failure: Error | undefined;
    const abort = () => {
      failure = new MemorySearchError('MEMORY_SEARCH_TRANSIENT');
      child.kill('SIGKILL');
    };
    const timer = setTimeout(abort, timeoutMs);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    child.on('message', (message) => {
      result = message;
    });
    child.on('error', () => {
      failure = new MemorySearchError('MEMORY_SEARCH_TRANSIENT');
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (failure) return reject(failure);
      if (code !== 0) return reject(new MemorySearchError('MEMORY_SEARCH_TRANSIENT'));
      const parsed = MemoryIndexSearchResultSchema.safeParse(result);
      if (parsed.success) return resolve(parsed.data);
      const permanent =
        !!result &&
        typeof result === 'object' &&
        'unavailable' in result &&
        result.unavailable === true;
      reject(
        new MemorySearchError(permanent ? 'MEMORY_SEARCH_UNAVAILABLE' : 'MEMORY_SEARCH_TRANSIENT'),
      );
    });
    child.send(input, (error) => {
      if (error) abort();
    });
  });
}
