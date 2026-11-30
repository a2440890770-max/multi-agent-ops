import type { Memory as Mem0Memory, SearchMemoryOptions } from 'mem0ai/oss';

export interface MemoryIndexCandidate {
  collection: string;
  providerId: string;
  score: number;
}

export interface MemoryIndexSearch {
  search(
    query: string,
    options: SearchMemoryOptions,
  ): Promise<{
    results: { id: string; score?: number }[];
  }>;
}

/** Mem0 returns index identities only; authoritative memory text is resolved by Backend. */
export async function searchMemoryIndex(
  memory: Pick<Mem0Memory, 'search'> | MemoryIndexSearch,
  input: { query: string; userId: string; collection: string },
): Promise<MemoryIndexCandidate[]> {
  const query = input.query.trim();
  if (
    !query ||
    query.length > 4000 ||
    !/^mem0_[a-z0-9_]{1,45}$/.test(input.collection) ||
    !/^team:[A-Za-z0-9_-]+:account:[A-Za-z0-9_-]+$/.test(input.userId)
  )
    throw new Error('MEMORY_QUERY_INVALID');
  // Do not set topK here: return every result from the pinned Mem0 SDK search call.
  // mem0ai@3.3.1 currently defaults topK to 20; that is an SDK behavior, not our own cap.
  // Only the Backend-created, team/account-scoped identifier is accepted here.
  const result = await memory.search(query, {
    filters: { user_id: input.userId, lifecycle: 'active' },
  });
  const seen = new Set<string>();
  const candidates: MemoryIndexCandidate[] = [];
  for (const item of result.results) {
    const providerId = typeof item.id === 'string' ? item.id.trim() : '';
    const score = item.score;
    if (
      typeof item.id !== 'string' ||
      !providerId ||
      providerId.length > 256 ||
      seen.has(providerId) ||
      (score !== undefined && (!Number.isFinite(score) || score < 0 || score > 1))
    )
      continue;
    seen.add(providerId);
    candidates.push({ collection: input.collection, providerId, score: score ?? 0 });
  }
  return candidates;
}
