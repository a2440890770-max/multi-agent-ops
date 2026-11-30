import {
  PreferenceExtractionOutputSchema,
  ApplicabilitySchema,
  MemoryEvidenceSchema,
  SaveMemoryCandidateSchema,
  ConfirmMemoryCandidateSchema,
  MemoryManagementSearchSchema,
  type PreferenceSuggestions,
  type ResponseModels,
  type OperationBodies,
  type Memory,
  type OperationQueries,
} from '@multi-agent-ops/shared';
import { request } from './task-api.js';

export function searchMemories(
  body: OperationBodies['searchMemories'],
  csrf: string,
  signal: AbortSignal,
) {
  return request(
    '/api/v1/memories/search',
    {
      body: MemoryManagementSearchSchema.parse(body),
      csrf,
      signal,
      timeoutMs: 60_000,
      readOnly: true,
      successStatus: 200,
    },
    (value): value is ResponseModels['MemorySearch'] => {
      if (!value || typeof value !== 'object') return false;
      const result = value as ResponseModels['MemorySearch'];
      return (
        Array.isArray(result.items) &&
        result.items.every(
          (item) =>
            validMemory(item.memory) &&
            item.memory.type === 'confirmed_experience' &&
            item.memory.status === 'active' &&
            Number.isFinite(item.score) &&
            item.score >= 0 &&
            item.score <= 1,
        ) &&
        typeof result.semanticUnavailable === 'boolean' &&
        [null, 'no_results', 'index_not_ready', 'semantic_unavailable'].includes(result.reason)
      );
    },
  );
}

export function getPreferenceSuggestions(taskId: string, signal: AbortSignal) {
  return request(
    `/api/v1/tasks/${encodeURIComponent(taskId)}/preference-suggestions`,
    { signal },
    (value): value is PreferenceSuggestions => {
      if (!value || typeof value !== 'object') return false;
      const data = value as PreferenceSuggestions;
      return (
        (data.extractionId === null || typeof data.extractionId === 'string') &&
        ['pending', 'running', 'succeeded', 'failed', 'unavailable'].includes(data.status) &&
        (data.error === null || typeof data.error === 'string') &&
        Array.isArray(data.suggestions) &&
        PreferenceExtractionOutputSchema.safeParse({
          suggestions: data.suggestions.map((item) => ({
            body: item?.body,
            citations: item?.citations,
            roles: item?.roles,
            purposes: item?.purposes,
            reason: item?.reason,
          })),
        }).success &&
        data.suggestions.every(
          (suggestion) =>
            Number.isSafeInteger(suggestion.index) &&
            suggestion.index >= 0 &&
            (suggestion.savedMemoryId === null || typeof suggestion.savedMemoryId === 'string'),
        )
      );
    },
  );
}

export function validMemory(value: unknown): value is Memory {
  if (!value || typeof value !== 'object') return false;
  const row = value as Memory;
  return (
    typeof row.id === 'string' &&
    Number.isSafeInteger(row.version) &&
    row.version > 0 &&
    ['account_preference', 'task_fact', 'candidate', 'confirmed_experience'].includes(row.type) &&
    ['active', 'disabled', 'deleted'].includes(row.status) &&
    (row.status === 'deleted' ? row.body === null : typeof row.body === 'string') &&
    typeof row.accountId === 'string' &&
    typeof row.teamId === 'string' &&
    typeof row.scope === 'string' &&
    (row.sourceTaskTitle === undefined ||
      row.sourceTaskTitle === null ||
      typeof row.sourceTaskTitle === 'string') &&
    (row.confirmedByName === undefined ||
      row.confirmedByName === null ||
      typeof row.confirmedByName === 'string') &&
    (row.confirmedExperience === undefined ||
      row.confirmedExperience === null ||
      (typeof row.confirmedExperience.id === 'string' &&
        ['active', 'disabled', 'deleted'].includes(row.confirmedExperience.status))) &&
    (row.sourceTaskId === null || typeof row.sourceTaskId === 'string') &&
    ApplicabilitySchema.safeParse(row.applicability).success &&
    Array.isArray(row.uncertainties) &&
    row.uncertainties.every((value) => typeof value === 'string') &&
    Array.isArray(row.evidenceRefs) &&
    row.evidenceRefs.every(
      (value) => typeof value?.id === 'string' && typeof value.label === 'string',
    ) &&
    (row.provenance === undefined ||
      (!!row.provenance &&
        Array.isArray(row.provenance.citations) &&
        Array.isArray(row.provenance.sources) &&
        Array.isArray(row.provenance.evidence) &&
        row.provenance.evidence.every(
          (value) =>
            !!value &&
            MemoryEvidenceSchema.safeParse({
              kind: value.kind,
              id: value.id,
              version: value.version,
            }).success &&
            typeof value.snapshot === 'string' &&
            typeof value.sha256 === 'string',
        )))
  );
}
export function getMemory(memoryId: string, signal: AbortSignal) {
  return request(
    `/api/v1/memories/${encodeURIComponent(memoryId)}`,
    { signal },
    (value): value is Memory => validMemory(value) && value.id === memoryId,
  );
}

export function saveMemoryCandidate(
  taskId: string,
  body: OperationBodies['saveMemoryCandidate'],
  csrf: string,
  key: string,
) {
  const input = SaveMemoryCandidateSchema.parse(body);
  return request(
    `/api/v1/tasks/${encodeURIComponent(taskId)}/memory-candidates`,
    { body: input, csrf, key, successStatus: 201 },
    (value): value is Memory =>
      validMemory(value) &&
      value.type === 'candidate' &&
      value.accountId === input.accountId &&
      value.sourceTaskId === taskId,
  );
}

export function confirmMemoryCandidate(
  candidate: Memory,
  body: OperationBodies['confirmMemory'],
  csrf: string,
  key: string,
) {
  const input = ConfirmMemoryCandidateSchema.parse(body);
  return request(
    `/api/v1/memories/${encodeURIComponent(candidate.id)}/confirmations`,
    { body: input, csrf, key, successStatus: 201 },
    (value): value is ResponseModels['ConfirmedMemory'] => {
      if (!value || typeof value !== 'object') return false;
      const result = value as ResponseModels['ConfirmedMemory'];
      return (
        validMemory(result.candidate) &&
        result.candidate.id === candidate.id &&
        validMemory(result.confirmed) &&
        result.confirmed.type === 'confirmed_experience' &&
        result.confirmed.sourceCandidateId === candidate.id &&
        result.confirmed.accountId === candidate.accountId &&
        result.syncJob?.memoryId === result.confirmed.id
      );
    },
  );
}

/** The original candidate remains independent; find its already-confirmed copy across pages. */
export async function findConfirmedExperience(candidate: Memory, signal: AbortSignal) {
  let cursor: string | null = null;
  do {
    const response = await listMemories(
      {
        accountId: candidate.accountId,
        purpose: 'management',
        type: 'confirmed_experience',
        limit: 100,
        ...(cursor ? { cursor } : {}),
      },
      signal,
    );
    const existing = response.data.items.find((row) => row.sourceCandidateId === candidate.id);
    if (existing) return existing;
    cursor = response.data.nextCursor;
  } while (cursor);
  return null;
}
export function checkMemoryIndexes(accountId: string, csrf: string, key: string) {
  return request(
    '/api/v1/memories/index-checks',
    { body: { accountId }, csrf, key, successStatus: 202 },
    (value): value is ResponseModels['MemoryIndexCheck'] =>
      !!value &&
      typeof value === 'object' &&
      'queuedCount' in value &&
      Number.isSafeInteger(value.queuedCount) &&
      Number(value.queuedCount) >= 0,
  );
}
export function listMemories(query: OperationQueries['listMemories'], signal: AbortSignal) {
  const params = new URLSearchParams(
    Object.entries(query)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, String(value)]),
  );
  return request(
    `/api/v1/memories?${params}`,
    { signal },
    (value): value is ResponseModels['Memories'] => {
      if (!value || typeof value !== 'object') return false;
      const page = value as ResponseModels['Memories'];
      return (
        Array.isArray(page.items) &&
        page.items.every(validMemory) &&
        (page.nextCursor === null || typeof page.nextCursor === 'string')
      );
    },
  );
}
export function changeMemory(
  memory: Memory,
  action: 'active' | 'disabled' | 'delete',
  csrf: string,
  key: string,
) {
  return request(
    `/api/v1/memories/${encodeURIComponent(memory.id)}${action === 'delete' ? '' : '/availability'}`,
    {
      method: action === 'delete' ? 'DELETE' : 'POST',
      csrf,
      key,
      successStatus: 200,
      body:
        action === 'delete'
          ? { expectedVersion: memory.version, confirmed: true, reason: '用户删除记忆。' }
          : {
              expectedVersion: memory.version,
              status: action,
              reason: action === 'active' ? '用户启用记忆。' : '用户禁用记忆。',
            },
    },
    (value): value is ResponseModels['MemoryMutation'] =>
      !!value &&
      typeof value === 'object' &&
      'memory' in value &&
      validMemory(value.memory) &&
      value.memory.id === memory.id &&
      'syncJob' in value,
  );
}

export function savePreference(
  body: OperationBodies['createMemoryPreference'],
  csrf: string,
  key: string,
) {
  return request(
    '/api/v1/memories/preferences',
    { body, csrf, key, successStatus: 201 },
    (value): value is ResponseModels['MemoryMutation'] => {
      if (!value || typeof value !== 'object') return false;
      const data = value as ResponseModels['MemoryMutation'];
      return (
        typeof data.memory?.id === 'string' &&
        data.memory.type === 'account_preference' &&
        data.memory.accountId === body.accountId &&
        (data.memory.status === 'deleted' ||
          (data.memory.confirmedVersion === data.memory.version &&
            typeof data.memory.confirmedBy === 'string')) &&
        data.syncJob?.memoryId === data.memory.id
      );
    },
  );
}
