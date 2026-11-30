import { z } from 'zod';
import {
  ContentPlanSchema,
  ContentRevisionLocationSchema,
  ContentSkillRefSchema,
} from './content.js';
import { TraceRefSchema } from './observability.js';
import { ExecutionRefSchema, SelectedProjectSchema } from './research.js';
import { ReviewAcceptedResultSchema, ReviewContextSchema } from './review.js';
import { SupervisorContentBriefSchema } from './supervisor.js';
import { ContentHandoffSchema } from './content-handoff.js';
import { buildReviewAllowedReferences, validateReviewResult } from './review-validation.js';
import type { ReviewContext, ReviewAcceptedResult } from './review.js';

const text = z.string().min(1).regex(/\S/);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);

export const ContentRevisionTargetSchema = ContentRevisionLocationSchema.extend({
  issueId: text,
});

/** The host freezes these inputs. Revision targets come from the host, never the model. */
const contentFields = {
  execution: ExecutionRefSchema,
  selectedProject: SelectedProjectSchema,
  requirements: text,
  clarifications: z.array(text),
  contentBrief: SupervisorContentBriefSchema,
  accountContext: ReviewContextSchema.shape.accountContext,
  rules: ReviewContextSchema.shape.rules,
  runtimeContext: z.strictObject({
    now: z.iso.datetime({ offset: true }),
    timezone: text,
    configVersion: z.int().positive(),
  }),
};
const revisionReviewContext = ReviewContextSchema.omit({ researchResult: true }).extend({
  researchResultId: text,
  allowedReferences: z.array(text),
  factualReferences: z.array(text),
});
const compactRevision = z
  .strictObject({
    reviewContext: revisionReviewContext,
    reviewResult: ReviewAcceptedResultSchema,
    targets: z.array(ContentRevisionTargetSchema).min(1),
  })
  .nullable();

/** Validate the full review on the host, then drop its research package before Content sees it. */
export function buildContentRevision(
  context: ReviewContext,
  result: ReviewAcceptedResult,
  targets: z.infer<typeof ContentRevisionTargetSchema>[],
): z.infer<typeof compactRevision> {
  validateReviewResult(result, context);
  const { researchResult, ...rest } = context;
  return compactRevision.parse({
    reviewContext: {
      ...rest,
      researchResultId: researchResult.id,
      allowedReferences: buildReviewAllowedReferences(context),
      factualReferences: [
        ...researchResult.extraction.claims.map((c) => c.id),
        ...researchResult.extraction.gaps.map((g) => g.id),
      ],
    },
    reviewResult: result,
    targets,
  });
}

export const ContentContextSchema = z.strictObject({
  ...contentFields,
  schemaVersion: z.literal('2.0'),
  contentHandoff: ContentHandoffSchema,
  unverified_gaps: ContentHandoffSchema.shape.gaps.min(1).optional(),
  generation_instruction: text.optional(),
  revision: compactRevision,
});
/** Model results use the current content plan contract for both drafts and revisions. */
export const ContentResultSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    schemaVersion: z.literal('1.0'),
    outcome: z.literal('generated'),
    plan: ContentPlanSchema,
    changes: z.array(z.strictObject({ issueId: text, description: text })),
  }),
  z.strictObject({
    schemaVersion: z.literal('1.0'),
    outcome: z.literal('needs_materials'),
    problems: z.array(z.strictObject({ description: text, relatedRefs: z.array(text) })).min(1),
  }),
]);

export const ContentLoadedSkillSchema = ContentSkillRefSchema;
export const ContentSharedStandardSchema = z.strictObject({
  // Preserve the earlier name for historical metadata; new runs use douyin-policy.
  name: z.enum(['douyin-image-text-review', 'douyin-policy']),
  version: text,
  contentSha256: sha256,
});
export const ContentAcceptedResultSchema = z.strictObject({
  id: text,
  execution: ExecutionRefSchema,
  selectedProject: SelectedProjectSchema,
  researchResultId: text,
  parentContentId: text.nullable(),
  revisionRound: z.int().min(0).max(3),
  result: ContentResultSchema,
  metadata: z.strictObject({
    promptVersion: text,
    configVersion: z.int().positive(),
    skills: z.array(ContentLoadedSkillSchema),
    sharedStandard: ContentSharedStandardSchema.nullable(),
    standardsStatus: z.enum(['pending', 'provided']),
    trace: TraceRefSchema.optional(),
  }),
});

export type ContentContext = z.infer<typeof ContentContextSchema>;
export type ContentResult = z.infer<typeof ContentResultSchema>;
export type ContentAcceptedResult = z.infer<typeof ContentAcceptedResultSchema>;
export type ContentLoadedSkill = z.infer<typeof ContentLoadedSkillSchema>;
export type ContentSharedStandard = z.infer<typeof ContentSharedStandardSchema>;
