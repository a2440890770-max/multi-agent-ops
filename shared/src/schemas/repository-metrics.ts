import { z } from 'zod';

const metricCount = z.int().nonnegative();
export const RepositoryResearchMetricsSchema = z.strictObject({
  readRequests: metricCount,
  repeatedReads: metricCount,
  followupReads: metricCount,
  productiveFollowupReads: metricCount,
  restoredWindows: metricCount,
  schemaRejections: metricCount,
  repairs: metricCount,
  successfulRepairs: metricCount,
  fieldLimitRejections: metricCount,
  requiredSections: metricCount,
  schemaPassedSections: metricCount,
  questions: metricCount,
  answeredQuestions: metricCount,
  delivery: z.enum(['running', 'complete', 'partial']),
  budgetStop: z.enum(['source', 'time', 'model', 'tool']).nullable(),
});
const rate = z.number().min(0).max(1).nullable();
export const RepositoryResearchSummarySchema = z.strictObject({
  followupSuccessRate: rate,
  repeatedReadRate: rate,
  fieldCoverage: rate,
  questionAnswerRate: rate,
  repairSuccessRate: rate,
  schemaPassRate: rate,
});
export const RepositoryResearchReportMetricsSchema = z.strictObject({
  ...RepositoryResearchMetricsSchema.shape,
  summary: RepositoryResearchSummarySchema,
});
export type RepositoryResearchMetrics = z.infer<typeof RepositoryResearchMetricsSchema>;
export type RepositoryResearchSummary = z.infer<typeof RepositoryResearchSummarySchema>;
export type RepositoryResearchReportMetrics = z.infer<typeof RepositoryResearchReportMetricsSchema>;
