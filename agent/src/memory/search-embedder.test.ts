import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readMemoryConfig } from '../memory-config.js';
import { createSearchEmbedder } from './search-embedder.js';
import { searchMemoryIndex } from './search-adapter.js';

const config = readMemoryConfig({
  DATABASE_URL: 'postgresql://business@127.0.0.1/business',
  MEM0_DATABASE_URL: 'postgresql://memory@127.0.0.1/memory',
  OPENAI_API_KEY: 'synthetic-offline-key',
});
const vector = [1, ...Array<number>(1535).fill(0)];

test('OpenAI search embedder sends the fixed official model/dimension and never retries 429', async () => {
  let requests = 0;
  const embedder = createSearchEmbedder(config, {
    fetch: async (url, init) => {
      requests++;
      assert.equal(String(url), 'https://api.openai.com/v1/embeddings');
      assert.deepEqual(JSON.parse(String(init?.body)), {
        model: 'text-embedding-3-small',
        dimensions: 1536,
        input: '查询',
        encoding_format: 'float',
      });
      return new Response(
        JSON.stringify({ error: { message: 'offline rate limit', type: 'rate_limit_error' } }),
        { status: 429, headers: { 'content-type': 'application/json' } },
      );
    },
  });
  await assert.rejects(embedder.embedQuery('查询'));
  assert.equal(requests, 1);
});

test('pinned Mem0 SDK accepts the production custom embedder and searches through the ID-only adapter offline', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'memory-embedder-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const oldTelemetry = process.env.MEM0_TELEMETRY,
    oldDirectory = process.env.MEM0_DIR;
  process.env.MEM0_TELEMETRY = 'false';
  process.env.MEM0_DIR = root;
  t.after(() => {
    if (oldTelemetry === undefined) delete process.env.MEM0_TELEMETRY;
    else process.env.MEM0_TELEMETRY = oldTelemetry;
    if (oldDirectory === undefined) delete process.env.MEM0_DIR;
    else process.env.MEM0_DIR = oldDirectory;
  });
  const embedder = createSearchEmbedder(config, {
    fetch: async () =>
      new Response(
        JSON.stringify({
          data: [{ embedding: vector, index: 0 }],
          model: config.model,
          usage: { prompt_tokens: 1, total_tokens: 1 },
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
  });
  const { Memory } = await import('mem0ai/oss');
  const memory = new Memory({
    embedder: { provider: 'langchain', config: { model: embedder } },
    vectorStore: {
      provider: 'memory',
      config: { dimension: 1536, collectionName: 'mem0_offline', dbPath: ':memory:' },
    },
    llm: { provider: 'openai', config: { apiKey: 'synthetic-never-called' } },
    disableHistory: true,
  });
  const stored = await memory.add('中文经验仅作合成验证', {
    userId: 'team:test:account:test',
    infer: false,
    metadata: { lifecycle: 'active' },
  });
  const result = await searchMemoryIndex(memory, {
    query: '中文经验',
    userId: 'team:test:account:test',
    collection: 'mem0_offline',
  });
  assert.equal(result.length, 1);
  assert.equal(result[0]!.providerId, stored.results[0]!.id);
  assert.ok(!('body' in result[0]!));
});
