import assert from 'node:assert/strict';
import test from 'node:test';
import { searchMemoryIndex, type MemoryIndexSearch } from './search-adapter.js';

test('Mem0 adapter scopes by the backend-derived team/account identity and returns IDs only', async () => {
  let captured: { query: string; options: unknown } | undefined;
  const client: MemoryIndexSearch = {
    async search(query, options) {
      captured = { query, options };
      return {
        results: [
          { id: 'provider-1', score: 0.9 },
          { id: 'provider-1', score: 0.8 },
          { id: 'provider-2' },
        ],
      };
    },
  };
  const result = await searchMemoryIndex(client, {
    query: '  创作经验  ',
    userId: 'team:team-1:account:account-1',
    collection: 'mem0_ops_openai_small_v1',
  });
  assert.deepEqual(captured, {
    query: '创作经验',
    options: { filters: { user_id: 'team:team-1:account:account-1', lifecycle: 'active' } },
  });
  assert.deepEqual(result, [
    { collection: 'mem0_ops_openai_small_v1', providerId: 'provider-1', score: 0.9 },
    { collection: 'mem0_ops_openai_small_v1', providerId: 'provider-2', score: 0 },
  ]);
  assert.ok(!('body' in result[0]!));
});

test('Mem0 adapter rejects blank/oversized queries and ignores malformed hits', async () => {
  const client: MemoryIndexSearch = {
    async search() {
      return {
        results: [
          { id: 42 as unknown as string, score: 0.8 },
          { id: 'bad-score', score: 4 },
          { id: '', score: 0.9 },
          { id: 'good', score: 0.5 },
        ],
      };
    },
  };
  await assert.rejects(
    searchMemoryIndex(client, {
      query: ' ',
      userId: 'team:t:account:a',
      collection: 'collection',
    }),
    /MEMORY_QUERY_INVALID/,
  );
  assert.deepEqual(
    await searchMemoryIndex(client, {
      query: 'valid',
      userId: 'team:t:account:a',
      collection: 'mem0_test',
    }),
    [{ collection: 'mem0_test', providerId: 'good', score: 0.5 }],
  );
});
