import { z } from 'zod';
import { ApplicabilitySchema, MemoryRoleSchema, MemoryPurposeSchema } from './memory.js';

const text = z.string().min(1).regex(/\S/);
const reason = text.max(2000);
export const PreferenceSourceSchema = z.strictObject({
  id: z.uuid(),
  kind: z.enum(['task_request', 'clarification_answer']),
  text: text.max(10000),
  question: z.string().max(4000).nullable(),
});
export const PreferenceSuggestionSchema = z.strictObject({
  body: text.max(10000),
  citations: z.array(z.strictObject({ sourceId: z.uuid(), quote: text.max(10000) })).min(1),
  roles: z.array(MemoryRoleSchema).min(1).max(4),
  purposes: z.array(MemoryPurposeSchema).min(1).max(3),
  reason,
});
export const PreferenceExtractionInputSchema = z.strictObject({
  sources: z.array(PreferenceSourceSchema).min(1),
});
export const PreferenceExtractionOutputSchema = z.strictObject({
  suggestions: z.array(PreferenceSuggestionSchema),
});
export const CreateMemoryPreferenceSchema = z.strictObject({
  accountId: z.uuid(),
  extractionId: z.uuid(),
  suggestionIndex: z.int().min(0),
  confirmed: z.literal(true),
  reason,
});
export const MemoryEvidenceSchema = z.strictObject({
  kind: z.enum(['research_result', 'content_version', 'publication']),
  id: text.max(128).regex(/^[A-Za-z0-9_-]+$/),
  version: text.max(128),
});
export const SaveMemoryCandidateSchema = z.strictObject({
  accountId: z.uuid(),
  body: text.max(10000),
  evidence: z.array(MemoryEvidenceSchema).min(1).max(100),
  uncertainties: z.array(text.max(2000)).min(1).max(100),
  roles: z.array(MemoryRoleSchema).min(1).max(4),
  purposes: z
    .array(z.enum(['reflection', 'experiment']))
    .min(1)
    .max(2),
  reason,
});
export const ConfirmMemoryCandidateSchema = z.strictObject({
  expectedVersion: z.int().positive(),
  confirmed: z.literal(true),
  reason,
  applicability: ApplicabilitySchema,
  evidence: z.array(MemoryEvidenceSchema).min(1).max(100),
});
export const SetMemoryAvailabilitySchema = z.strictObject({
  expectedVersion: z.int().positive(),
  status: z.enum(['active', 'disabled']),
  reason,
});
export const DeleteMemorySchema = z.strictObject({
  expectedVersion: z.int().positive(),
  confirmed: z.literal(true),
  reason,
});
export type PreferenceSource = z.infer<typeof PreferenceSourceSchema>;
export type PreferenceSuggestion = z.infer<typeof PreferenceSuggestionSchema>;
export type MemoryEvidence = z.infer<typeof MemoryEvidenceSchema>;
export interface MemoryEvidenceSnapshot extends MemoryEvidence {
  sha256: string;
  snapshot: string;
}
export interface MemoryProvenance {
  extractionId: string | null;
  sources: PreferenceSource[];
  citations: { sourceId: string; quote: string }[];
  evidence: MemoryEvidenceSnapshot[];
}
export interface PreferenceSuggestionView extends PreferenceSuggestion {
  index: number;
  savedMemoryId: string | null;
}
export interface PreferenceSuggestions {
  extractionId: string | null;
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'unavailable';
  suggestions: PreferenceSuggestionView[];
  error: string | null;
}

export function validatePreferenceCitations(
  sources: PreferenceSource[],
  suggestions: PreferenceSuggestion[],
) {
  const byId = new Map(sources.map((source) => [source.id, source.text]));
  return suggestions.every((suggestion) =>
    suggestion.citations.every(
      (citation) => byId.get(citation.sourceId)?.includes(citation.quote) === true,
    ),
  );
}
