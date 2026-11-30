import { ResearchExtractionResultSchema } from './research-extraction.js';
import { z } from 'zod';
import {
  ReviewedContentSchema,
  ContentRevisionLocationSchema,
  ContentSkillRefSchema,
} from './content.js';
import { ExecutionRefSchema, SelectedProjectSchema } from './research.js';
import { TraceRefSchema } from './observability.js';

const text = z.string().min(1).regex(/\S/);
const id = text;
const time = z.iso.datetime({ offset: true });

export const ReviewOutcomeSchema = z.enum(['pass', 'changes_required', 'manual_required']);
export const ReviewIssueKindSchema = z.enum(['deterministic', 'factual']);

export const ReviewIssueSchema = z.strictObject({
  id,
  kind: ReviewIssueKindSchema,
  message: text,
  relatedRefs: z.array(id).min(1),
  suggestion: text.nullable(),
  targets: z.array(ContentRevisionLocationSchema).min(1).optional(),
});
export const ReviewCheckSchema = z.strictObject({
  id,
  label: text,
  status: z.enum(['pass', 'fail', 'warning']),
  detail: text,
});
export const ReviewScoreSchema = z.strictObject({
  name: text,
  value: z.int().min(0).max(100),
  basis: text,
});
export const ReviewSuggestionSchema = z.strictObject({
  id,
  message: text,
  relatedRefs: z.array(id),
});

export const ReviewResultSchema = z.strictObject({
  schemaVersion: z.literal('1.0'),
  outcome: ReviewOutcomeSchema,
  summary: text,
  checks: z.array(ReviewCheckSchema).min(1),
  blockingIssues: z.array(ReviewIssueSchema),
  suggestions: z.array(ReviewSuggestionSchema),
  scores: z.array(ReviewScoreSchema),
  basisRefs: z.array(id),
});

/** Bounded rejected references only; never a full review message or task input. */
export const ReviewReferenceFailureSchema = z.strictObject({
  invalidReferenceCount: z.int().positive(),
  allowedReferenceCount: z.int().nonnegative(),
  invalidReferences: z
    .array(
      z.strictObject({
        path: z
          .string()
          .regex(/^(basisRefs\.\d+|(blockingIssues|suggestions)\.\d+\.relatedRefs\.\d+)$/),
        value: z.string().max(256),
        truncated: z.boolean(),
        reason: z.literal('not_in_allowed_context_reference_set'),
      }),
    )
    .min(1)
    .max(20),
});
export type ReviewReferenceFailure = z.infer<typeof ReviewReferenceFailureSchema>;

export const ReviewMetadataSchema = z.strictObject({
  promptVersion: text,
  configVersion: z.int().positive(),
  skills: z.array(z.strictObject({ name: text, version: text })),
  traceId: id.nullable(),
  durationMs: z.number().nonnegative(),
  trace: TraceRefSchema.optional(),
});

/** Host-owned envelope. Model output alone can never manufacture this accepted result. */
export const ReviewAcceptedResultSchema = z.strictObject({
  id,
  contentResultId: id,
  execution: ExecutionRefSchema,
  selectedProject: SelectedProjectSchema,
  result: ReviewResultSchema,
  metadata: ReviewMetadataSchema,
});

export const ReviewRuntimeContextSchema = z.strictObject({
  now: time,
  timezone: text,
  configVersion: z.int().positive(),
  maxOutputAttempts: z.int().positive(),
  maxBudgetUsd: z.number().nonnegative().nullable().default(null),
});

export const ReviewContextSchema = z.strictObject({
  schemaVersion: z.literal('1.0'),
  execution: ExecutionRefSchema,
  selectedProject: SelectedProjectSchema,
  content: ReviewedContentSchema,
  researchResult: ResearchExtractionResultSchema,
  writingSkillRefs: z.array(ContentSkillRefSchema).optional(),
  accountContext: z.strictObject({
    accountId: id.nullable(),
    description: text.nullable(),
    defaultAudience: text.nullable(),
    defaultTone: text.nullable(),
    prohibitions: z.array(text),
  }),
  rules: z.array(z.strictObject({ id, description: text, deterministic: z.boolean() })),
  runtimeContext: ReviewRuntimeContextSchema,
});

export const ReviewRunResultSchema = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('reviewed'), result: ReviewAcceptedResultSchema }),
  z.strictObject({
    outcome: z.enum(['failed', 'cancelled']),
    execution: ExecutionRefSchema,
    contentResultId: id,
    result: z.null(),
    error: z.strictObject({ code: text, message: text }),
  }),
]);

export type ReviewResult = z.infer<typeof ReviewResultSchema>;
export type ReviewContext = z.infer<typeof ReviewContextSchema>;
export type ReviewAcceptedResult = z.infer<typeof ReviewAcceptedResultSchema>;
export type ReviewRunResult = z.infer<typeof ReviewRunResultSchema>;
