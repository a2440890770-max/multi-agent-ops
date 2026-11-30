import { z } from 'zod';
import {
  RepositoryAnalysisSchema,
  RepositoryLocationSchema,
  VerificationStatusSchema,
} from './repository-analysis.js';
import { ReadmeTechnicalAnalysisSchema } from './project-analysis.js';
import {
  ResearchAcceptedResultSchema,
  ResearchQuestionSchema,
  ResearchWarningSchema,
  EvidenceSeveritySchema,
} from './research.js';
const text = z.string().min(1).regex(/\S/);
const id = text;
/** Downstream information extraction only. Research never returns this structure. */
export const ResearchEvidenceSchema = z.strictObject({
  id,
  sourceId: id,
  materialId: id,
  excerpt: text,
  directness: z.enum(['direct', 'indirect']),
  locator: z.discriminatedUnion('kind', [
    RepositoryLocationSchema.extend({ kind: z.literal('repository') }),
    z.strictObject({
      kind: z.literal('text'),
      startOffset: z.int().nonnegative(),
      endOffset: z.int().positive(),
    }),
    z.strictObject({
      kind: z.literal('video'),
      startSeconds: z.number(),
      endSeconds: z.number(),
    }),
    z.strictObject({
      kind: z.literal('frame'),
      frameAssetId: id,
      timeSeconds: z.number().nonnegative(),
    }),
  ]),
});
export const ResearchClaimSchema = z.strictObject({
  id,
  kind: z.enum(['fact', 'third_party_opinion', 'inference']),
  verificationStatus: VerificationStatusSchema.optional(),
  rationale: z.string().optional(),
  statement: text,
  attribution: text.nullable(),
  evidenceIds: z.array(id),
  refutingEvidenceIds: z.array(id),
  premiseClaimIds: z.array(id),
  questionIds: z.array(id).min(1),
  limitations: z.array(text),
});
export const ResearchGapSchema = z.strictObject({
  id,
  questionIds: z.array(id),
  sectionIds: z.array(id),
  severity: EvidenceSeveritySchema,
  availability: z
    .enum(['actionable', 'not_in_repository', 'budget_exhausted', 'blocked'])
    .default('actionable')
    .describe(
      'actionable=仍可尝试取证；not_in_repository=在检索范围内未找到；budget_exhausted=取证额度耗尽，需重新授权；blocked=工具、权限或系统故障。',
    ),
  claim: text,
  impact: text,
  requestedMaterial: text,
});
export const ResearchExtractionSchema = z.strictObject({
  schemaVersion: z.literal('1.0'),
  status: z.enum(['completed', 'partial']),
  summary: text,
  // Optional only for historical extraction records and non-README analysis.
  technicalAnalysis: ReadmeTechnicalAnalysisSchema.optional(),
  repositoryAnalysis: RepositoryAnalysisSchema.optional(),
  questions: z
    .array(
      ResearchQuestionSchema.extend({
        origin: z.enum(['supervisor', 'research']),
        status: z.enum(['answered', 'partial', 'unanswered']),
        claimIds: z.array(id),
        gapIds: z.array(id),
      }),
    )
    .min(1),
  claims: z.array(ResearchClaimSchema),
  sections: z
    .array(
      z.strictObject({
        id,
        title: text,
        requirementRef: id,
        status: z.enum(['supported', 'insufficient_evidence']),
        claimIds: z.array(id),
        gapIds: z.array(id),
      }),
    )
    .min(1),
  evidence: z.array(ResearchEvidenceSchema),
  gaps: z.array(ResearchGapSchema),
  conflicts: z.array(
    z.strictObject({
      id,
      description: text,
      evidenceIds: z.array(id).min(2),
      resolution: text.nullable(),
      gapId: id.nullable(),
    }),
  ),
  suggestedAngles: z.array(
    z.strictObject({ angle: text, claimIds: z.array(id).min(1), limitations: z.array(text) }),
  ),
  warnings: z.array(ResearchWarningSchema),
  changes: z.array(
    z.strictObject({
      kind: z.enum(['added', 'revised', 'retracted', 'gap_opened', 'gap_resolved', 'gap_changed']),
      previousRef: id.nullable(),
      currentRef: id.nullable(),
      reason: text,
    }),
  ),
});

export const ResearchExtractionResultSchema = ResearchAcceptedResultSchema.extend({
  extraction: ResearchExtractionSchema,
});
export type ResearchExtractionResult = z.infer<typeof ResearchExtractionResultSchema>;
export type ResearchClaim = z.infer<typeof ResearchClaimSchema>;
export type ResearchGap = z.infer<typeof ResearchGapSchema>;

export function blockingResearchGaps(
  gaps: readonly ResearchGap[],
  acceptedGapIds: readonly string[] = [],
): ResearchGap[] {
  const accepted = new Set(acceptedGapIds);
  return gaps.filter(
    (gap) =>
      gap.severity === 'core' && (gap.availability === 'budget_exhausted' || !accepted.has(gap.id)),
  );
}

export function canRetryResearch(
  extraction: ResearchExtractionResult['extraction'],
  acceptedGapIds: readonly string[] = [],
): boolean {
  const gaps = blockingResearchGaps(extraction.gaps, acceptedGapIds);
  return (
    extraction.repositoryAnalysis?.readingBudget.exhausted === false &&
    gaps.length > 0 &&
    gaps.every((gap) => gap.availability === 'actionable')
  );
}

export function isResearchBudgetPaused(
  extraction: ResearchExtractionResult['extraction'],
): boolean {
  return (
    extraction.repositoryAnalysis?.readingBudget.exhausted === true &&
    blockingResearchGaps(extraction.gaps).some((gap) => gap.availability === 'budget_exhausted')
  );
}

export const ResearchReadResultSchema = ResearchAcceptedResultSchema.extend({
  extraction: ResearchExtractionSchema.optional(),
});
export type ResearchReadResult = z.infer<typeof ResearchReadResultSchema>;
