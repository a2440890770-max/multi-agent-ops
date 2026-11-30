import { z } from 'zod';
import {
  RepositoryCommitSchema,
  RepositoryDepthSchema,
  RepositoryPathSchema,
  RepositoryReportSchema,
} from './repository-analysis.js';
import type { ResearchContext } from './research.js';
import {
  RepositoryResearchMetricsSchema,
  RepositoryResearchSummarySchema,
} from './repository-metrics.js';

export {
  RepositoryResearchMetricsSchema,
  RepositoryResearchReportMetricsSchema,
  RepositoryResearchSummarySchema,
} from './repository-metrics.js';
export type {
  RepositoryResearchMetrics,
  RepositoryResearchReportMetrics,
  RepositoryResearchSummary,
} from './repository-metrics.js';

const text = z.string().trim().min(1);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const RepositoryWindowSchema = z.strictObject({
  path: RepositoryPathSchema,
  start: z.int().positive(),
  end: z.int().positive(),
});
export const RepositoryResumeTargetSchema = RepositoryWindowSchema.refine(
  ({ start, end }) => end >= start && end - start < 300 && end <= 16 * 1024 * 1024,
  '补读范围必须为 1–300 行。',
);
export type RepositoryResumeTarget = z.infer<typeof RepositoryResumeTargetSchema>;
export const RepositorySearchCheckpointSchema = z.strictObject({
  query: z
    .string()
    .min(1)
    .max(150)
    .regex(/^[^\r\n]+$/),
  path: RepositoryPathSchema.optional(),
  cursor: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,256}$/)
    .nullable(),
  complete: z.boolean(),
  skipped: z.int().min(0).max(50_000),
  skippedPaths: z.array(RepositoryPathSchema).max(40),
});
export const RepositoryFieldProgressSchema = z.strictObject({
  key: z.string().min(1).max(128),
  status: z.enum(['pending', 'collecting', 'answered', 'unresolved', 'not_found']),
  lines: z.int().nonnegative(),
  tokens: z.int().nonnegative(),
  newLines: z.int().nonnegative(),
  windows: z.array(RepositoryWindowSchema).max(24).default([]),
});

export const RepositoryProgressSchema = z.strictObject({
  fields: z.array(RepositoryFieldProgressSchema).max(128),
  searches: z.array(RepositorySearchCheckpointSchema).max(40),
  metrics: RepositoryResearchMetricsSchema,
  summary: RepositoryResearchSummarySchema.optional(),
});
export type RepositoryProgressSnapshot = z.infer<typeof RepositoryProgressSchema>;
export type RepositorySearchCheckpoint = z.infer<typeof RepositorySearchCheckpointSchema>;

export function repositoryWindowCovered(
  target: RepositoryResumeTarget,
  windows: ReadonlyArray<RepositoryResumeTarget>,
): boolean {
  let line = target.start;
  for (const window of windows
    .filter(({ path }) => path === target.path)
    .sort((a, b) => a.start - b.start)) {
    if (window.start > line) break;
    line = Math.max(line, window.end + 1);
    if (line > target.end) return true;
  }
  return false;
}
export const RepositoryReportAnswerSchema = z.strictObject({
  questionId: text,
  findingIndexes: z.array(z.int().nonnegative()),
  gap: text.nullable(),
  gapAvailability: z.enum(['actionable', 'not_in_repository']),
});
export const RepositoryReportDecisionSchema = z.strictObject({
  action: z.literal('report'),
  report: RepositoryReportSchema,
  answers: z.array(RepositoryReportAnswerSchema).min(1),
  stopReason: text,
  nextReads: z.array(RepositoryWindowSchema).max(20).optional(),
});
export const RepositoryReportDeliverySchema = z
  .discriminatedUnion('status', [
    z.strictObject({ status: z.literal('complete'), decision: RepositoryReportDecisionSchema }),
    z.strictObject({
      status: z.literal('partial'),
      decision: RepositoryReportDecisionSchema,
      unresolved: z
        .array(
          z.strictObject({
            questionId: text,
            gap: text,
            reason: z.enum(['actionable', 'not_in_repository', 'budget_exhausted']),
          }),
        )
        .min(1),
    }),
  ])
  .superRefine((delivery, ctx) => {
    const missing = delivery.decision.answers.filter((answer) => answer.gap !== null);
    const ids = new Set(delivery.decision.answers.map((answer) => answer.questionId));
    if (
      ids.size !== delivery.decision.answers.length ||
      (delivery.status === 'complete'
        ? missing.length !== 0
        : delivery.unresolved.length !== missing.length ||
          new Set(delivery.unresolved.map((gap) => gap.questionId)).size !== missing.length ||
          missing.some(
            (answer) =>
              !delivery.unresolved.some(
                (gap) =>
                  gap.questionId === answer.questionId &&
                  gap.gap === answer.gap &&
                  (gap.reason === answer.gapAvailability ||
                    (gap.reason === 'budget_exhausted' && answer.gapAvailability === 'actionable')),
              ),
          ))
    )
      ctx.addIssue({
        code: 'custom',
        path: ['status'],
        message: 'Delivery must account for all and only declared gaps',
      });
  });
export const RepositoryResumeCheckpointSchema = z.strictObject({
  repositoryUrl: z.url(),
  commit: RepositoryCommitSchema,
  depth: RepositoryDepthSchema,
  scopeHash: hash,
  windows: z.array(RepositoryWindowSchema.extend({ sha256: hash })).max(500),
  nextReads: z.array(RepositoryWindowSchema).max(20),
  decision: RepositoryReportDecisionSchema.nullable(),
  progress: RepositoryProgressSchema.optional(),
  usage: z.strictObject({
    sourceTokens: z.int().nonnegative(),
    inputTokens: z.int().nonnegative(),
    outputTokens: z.int().nonnegative(),
  }),
});
export type RepositoryReportDelivery = z.infer<typeof RepositoryReportDeliverySchema>;
export type RepositoryResumeCheckpoint = z.infer<typeof RepositoryResumeCheckpointSchema>;

export function repositoryResumeScope(context: ResearchContext) {
  const { request, selectedProject, execution } = context;
  return [
    execution.taskId,
    selectedProject.selectionId,
    request.topic,
    request.objective,
    request.scope.inclusions,
    request.scope.exclusions,
    request.questions.map(({ question, severity, reason }) => [question, severity, reason]),
  ];
}
