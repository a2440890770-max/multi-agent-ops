import { z } from 'zod';

const text = z.string().min(1).regex(/\S/);
const id = text;

export const ContentSkillRefSchema = z.strictObject({
  name: text,
  version: text,
  contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
  resources: z.array(
    z.strictObject({ path: text, contentSha256: z.string().regex(/^[a-f0-9]{64}$/) }),
  ),
});

export const ContentRevisionLocationSchema = z.strictObject({
  field: z.enum(['title', 'body', 'claim_refs']),
});

/** 图文内容的生成、审核和交付契约。 */
export const ContentPlanSchema = z.strictObject({
  schemaVersion: z.literal('1.0'),
  projectName: text,
  title: text,
  body: text,
  projectLink: z.url().regex(/^https?:\/\//),
  claimRefs: z.array(
    z.strictObject({
      claimId: id,
      role: z.enum(['fact', 'third_party_opinion', 'inference']),
    }),
  ),
});

/** Host-owned identity for one content version, as Review consumes it. */
export const ReviewedContentSchema = z.strictObject({
  id,
  version: z.int().positive(),
  revisionRound: z.int().min(0).max(3),
  plan: ContentPlanSchema,
});

export type ContentPlan = z.infer<typeof ContentPlanSchema>;
export type ReviewedContent = z.infer<typeof ReviewedContentSchema>;
