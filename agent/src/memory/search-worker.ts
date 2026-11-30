import OpenAI from 'openai';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { MemoryIndexSearchResultSchema } from '@multi-agent-ops/shared';
import { buildMemorySdkConfig, readMemoryConfig } from '../memory-config.js';
import { createSearchEmbedder } from './search-embedder.js';
import { memorySyncReady } from './sync-adapter.js';
import { searchMemoryIndex } from './search-adapter.js';

process.once('message', async (value) => {
  let result: unknown;
  try {
    const input = z
      .strictObject({
        query: z.string().trim().min(1).max(4000),
        userId: z.string().regex(/^team:[A-Za-z0-9_-]+:account:[A-Za-z0-9_-]+$/),
      })
      .parse(value);
    const config = readMemoryConfig();
    if (!(await memorySyncReady())) throw new Error('MEMORY_SEARCH_NOT_READY');
    await mkdir(dirname(config.historyPath), { recursive: true, mode: 0o700 });
    await mkdir(config.stateDirectory, { recursive: true, mode: 0o700 });
    process.env.MEM0_TELEMETRY = 'false';
    process.env.MEM0_DIR = config.stateDirectory;
    // The built-in Mem0 OpenAI embedder silently uses OpenAI's default retries.
    // Its public custom-embedder port lets the Backend own the sole retry instead.
    const { Memory } = await import('mem0ai/oss');
    const memory = new Memory({
      ...buildMemorySdkConfig(),
      disableHistory: true,
      embedder: {
        provider: 'langchain',
        config: {
          model: createSearchEmbedder(config),
        },
      },
    });
    result = MemoryIndexSearchResultSchema.parse({
      candidates: await searchMemoryIndex(memory, { ...input, collection: config.collectionName }),
    });
  } catch (error) {
    const status = error instanceof OpenAI.APIError ? error.status : undefined;
    result = {
      unavailable:
        status !== undefined && status >= 400 && status < 500 && ![408, 409, 429].includes(status),
    };
  }
  // Exit after IPC flush; no SDK pools, SQLite handles or queries survive an attempt.
  if (process.send) process.send(result, () => process.exit(0));
  else process.exit(1);
});
