import { z } from 'zod';
import { RepositoryResearchReportMetricsSchema } from './repository-metrics.js';

const text = z.string().trim().min(1);
export const RepositoryPathSchema = text
  .max(1024)
  .refine(
    (p) =>
      !p.startsWith('/') &&
      !p.includes('\\') &&
      !p.split('/').some((s) => !s || s === '.' || s === '..') &&
      !/(^|\/)(\.git|\.env(?:\..*)?|id_rsa|id_ed25519)(\/|$)/i.test(p),
    'Unsafe repository path',
  );
export const RepositoryCommitSchema = z.string().regex(/^[a-f0-9]{40,64}$/);
export const RepositoryDepthSchema = z.enum(['quick', 'standard', 'deep']);
export const RepositoryAnalysisOptionsSchema = z.strictObject({
  depth: RepositoryDepthSchema.default('standard'),
  readingLimits: z
    .strictObject({
      maxFiles: z.int().positive().max(50),
      maxLines: z.int().positive().max(7000),
      maxEstimatedTokens: z.int().positive().max(45000),
      maxMinutes: z.int().positive().max(60),
    })
    .optional(),
});
export const REPOSITORY_TOOLS = ['RepositoryScan', 'RepositoryRead', 'RepositorySearch'] as const;
export const VerificationStatusSchema = z.enum(['verified', 'claimed', 'inferred', 'unknown']);
export const RepositoryProjectMetadataSchema = z.strictObject({
  stars: z.int().nonnegative().nullable(),
  primaryLanguage: text.nullable(),
  sourceUrl: z.url().nullable(),
  capturedAt: z.iso.datetime({ offset: true }).nullable(),
  missingReason: text.nullable(),
});
export const HandoffPositioningSchema = z.strictObject({
  description: text,
  problem: text,
  inputs: text.nullable(),
  outputs: text.nullable(),
  claimIds: z.array(text).min(1),
});
export const HandoffHighlightSchema = z.strictObject({
  title: text,
  mechanism: text,
  advantage: text,
  readerValue: text,
  claimIds: z.array(text).min(1),
});
export const RepositoryLocationSchema = z.strictObject({
  repositoryUrl: z.url(),
  commit: RepositoryCommitSchema,
  path: RepositoryPathSchema,
  lineStart: z.int().positive(),
  lineEnd: z.int().positive(),
});
export const RepositorySnapshotSchema = z.strictObject({
  repositoryUrl: z.url(),
  commit: RepositoryCommitSchema,
  capturedAt: z.iso.datetime({ offset: true }),
  depth: RepositoryDepthSchema,
  sampledFiles: z.int().nonnegative(),
  treeTruncated: z.boolean(),
  warnings: z.array(text),
  projectMetadata: RepositoryProjectMetadataSchema.optional(),
});
export const RepositoryReadingBudgetSchema = z.strictObject({
  mode: RepositoryDepthSchema,
  estimatedTokens: z.int().nonnegative(),
  filesRead: z.int().nonnegative(),
  linesReturned: z.int().nonnegative(),
  readCalls: z.int().nonnegative(),
  elapsedMinutes: z.number().nonnegative(),
  expansions: z.int().nonnegative(),
  stopReason: text,
  coverageNote: text,
  // 宿主依据运行结束时的剩余额度判定；模型无权自报，避免把未读部分说成被预算逼停。
  exhausted: z.boolean().default(false),
});
const evidence = z.strictObject({
  path: RepositoryPathSchema,
  line_start: z.int().positive(),
  line_end: z.int().positive(),
  commit: RepositoryCommitSchema.nullable(),
});
export const RepositoryReportSchema = z.strictObject({
  schema_version: z.literal('1.0'),
  repository: z.strictObject({
    url: z.url().nullable(),
    name: text,
    commit: RepositoryCommitSchema.nullable(),
    analyzed_at: z.iso.datetime({ offset: true }),
    mode: RepositoryDepthSchema,
  }),
  summary: z.strictObject({ one_liner: text, purpose: text, target_users: text }),
  tech_stack: z.array(
    z.strictObject({
      technology: text,
      role: text,
      confidence: VerificationStatusSchema,
      evidence: z.array(evidence).default([]),
    }),
  ),
  architecture: z.strictObject({
    overview: text,
    modules: z.array(
      z.strictObject({ name: text, responsibility: text, evidence: z.array(evidence).default([]) }),
    ),
  }),
  findings: z
    .array(
      z.strictObject({
        claim: text,
        status: VerificationStatusSchema,
        rationale: z.string(),
        evidence: z.array(evidence).default([]),
      }),
    )
    .min(1),
  strengths: z.array(text),
  risks: z.array(text),
  unknowns: z.array(text),
  content_handoff: z.strictObject({
    audience: text,
    key_takeaways: z
      .array(text)
      .describe(
        '每一项必须逐字复制 report.findings 中某条 status 非 unknown 的 claim 全文：整串原样搬运，不得添加「标签：」前缀、不得改写措辞、标点或压缩长度。',
      ),
    reusable_ideas: z
      .array(text)
      .describe(
        '每一项同样是 report.findings 中某条 status 非 unknown 的 claim 全文的逐字复制，禁止写成「做法名：说明」这类改写句；需要额外解释时另选一条更贴切的 claim。',
      ),
    do_not_claim: z.array(text),
    positioning: HandoffPositioningSchema.omit({ claimIds: true })
      .extend({ finding_indexes: z.array(z.int().nonnegative()).min(1) })
      .nullable(),
    highlights: z
      .array(
        HandoffHighlightSchema.omit({ claimIds: true }).extend({
          finding_indexes: z.array(z.int().nonnegative()).min(1),
        }),
      )
      .max(3),
  }),
  limitations: z.array(text),
});
export const RepositoryAnalysisSchema = z.strictObject({
  schemaVersion: z.literal('1.0'),
  snapshot: RepositorySnapshotSchema,
  summary: RepositoryReportSchema.shape.summary,
  techStack: z.array(
    z.strictObject({
      technology: text,
      role: text,
      verificationStatus: VerificationStatusSchema,
      evidenceIds: z.array(text),
    }),
  ),
  architecture: z.strictObject({
    overview: text,
    modules: z.array(
      z.strictObject({ name: text, responsibility: text, evidenceIds: z.array(text) }),
    ),
  }),
  strengths: z.array(text),
  risks: z.array(text),
  findingClaimIds: z.array(text),
  unknowns: z.array(text),
  limitations: z.array(text),
  contentHandoff: z.strictObject({
    audience: text,
    keyTakeaways: z.array(z.strictObject({ text, claimIds: z.array(text).min(1) })),
    reusableIdeas: z.array(z.strictObject({ text, claimIds: z.array(text).min(1) })),
    doNotClaim: z.array(text),
    positioning: HandoffPositioningSchema.nullable(),
    highlights: z.array(HandoffHighlightSchema).max(3),
  }),
  readingBudget: RepositoryReadingBudgetSchema,
  researchMetrics: RepositoryResearchReportMetricsSchema.optional(),
});
export type RepositoryAnalysisOptions = z.infer<typeof RepositoryAnalysisOptionsSchema>;
export type RepositoryReport = z.infer<typeof RepositoryReportSchema>;
export type RepositoryAnalysis = z.infer<typeof RepositoryAnalysisSchema>;
