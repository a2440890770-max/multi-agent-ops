import { z } from 'zod';

export const ProjectAnalysisObservationSchema = z.strictObject({
  statement: z.string().trim().min(1).max(1500),
  quote: z.string().trim().min(1).max(1500),
  kind: z.enum(['fact', 'third_party_opinion', 'inference']),
  limitations: z.array(z.string().trim().min(1).max(500)).max(8),
});
export const LegacyProjectAnalysisSchema = z.strictObject({
  summary: z.string().trim().min(1).max(2000),
  observations: z.array(ProjectAnalysisObservationSchema).min(1).max(12),
});
export const ReadmeAnalysisUnknownSchema = z.strictObject({
  question: z.string().trim().min(1).max(500),
  impact: z.string().trim().min(1).max(500),
});
export const ReadmeAnalysisSchema = z.strictObject({
  schemaVersion: z.literal('2.0'),
  summary: z.string().trim().min(1).max(2000),
  overview: z.strictObject({
    purpose: ProjectAnalysisObservationSchema.nullable(),
    targetUsers: ProjectAnalysisObservationSchema.nullable(),
    inputs: ProjectAnalysisObservationSchema.nullable(),
    outputs: ProjectAnalysisObservationSchema.nullable(),
  }),
  // Array order describes only the steps supported by this README chunk.
  workflow: z.array(ProjectAnalysisObservationSchema).max(12),
  mechanisms: z.array(ProjectAnalysisObservationSchema).max(12),
  tradeoffs: z.array(ProjectAnalysisObservationSchema).max(8),
  useCases: z.array(ProjectAnalysisObservationSchema).max(8),
  observations: z.array(ProjectAnalysisObservationSchema).max(12),
  unknowns: z.array(ReadmeAnalysisUnknownSchema).max(12),
});
/** Legacy checkpoints remain readable; new README model calls use ReadmeAnalysisSchema only. */
export const ProjectAnalysisSchema = z.union([ReadmeAnalysisSchema, LegacyProjectAnalysisSchema]);
export type ReadmeAnalysis = z.infer<typeof ReadmeAnalysisSchema>;
export type ProjectAnalysisObservation = z.infer<typeof ProjectAnalysisObservationSchema>;
export type ProjectAnalysis = z.infer<typeof ProjectAnalysisSchema>;
export function projectAnalysisFindings(analysis: ProjectAnalysis): ProjectAnalysisObservation[] {
  if (!('schemaVersion' in analysis)) return analysis.observations;
  return [
    ...Object.values(analysis.overview).filter((item) => item !== null),
    ...analysis.workflow,
    ...analysis.mechanisms,
    ...analysis.tradeoffs,
    ...analysis.useCases,
    ...analysis.observations,
  ];
}

const claimId = z.string().min(1).regex(/\S/);
/** Host-owned claim references retain chunk boundaries instead of inventing a global workflow. */
export const ReadmeTechnicalAnalysisSchema = z.strictObject({
  schemaVersion: z.literal('2.0'),
  chunks: z
    .array(
      z.strictObject({
        materialId: claimId,
        startOffset: z.int().nonnegative(),
        endOffset: z.int().positive(),
        summary: z.string().trim().min(1).max(2000),
        overview: z.strictObject({
          purpose: claimId.nullable(),
          targetUsers: claimId.nullable(),
          inputs: claimId.nullable(),
          outputs: claimId.nullable(),
        }),
        workflow: z.array(claimId).max(12),
        mechanisms: z.array(claimId).max(12),
        tradeoffs: z.array(claimId).max(8),
        useCases: z.array(claimId).max(8),
        observations: z.array(claimId).max(12),
        unknowns: z.array(ReadmeAnalysisUnknownSchema).max(12),
      }),
    )
    .min(1)
    .max(1024),
});
export type ReadmeTechnicalAnalysis = z.infer<typeof ReadmeTechnicalAnalysisSchema>;
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const AnalysisCheckpointSchema = z.strictObject({
  key: hash,
  materialId: z.string().min(1).max(256),
  materialHash: hash,
  chunkHash: hash,
  promptHash: hash,
  startOffset: z.int().nonnegative(),
  endOffset: z.int().positive(),
  role: z.enum(['research', 'content']),
  model: z.string().min(1).max(100),
  analysis: ProjectAnalysisSchema,
});
export const RepositoryScanFailureSchema = z.strictObject({
  code: z.enum([
    'REPOSITORY_PROXY_CONNECTION_FAILED',
    'REPOSITORY_NETWORK_FAILED',
    'REPOSITORY_CLONE_FAILED',
    'REPOSITORY_SCAN_TIMEOUT',
    'REPOSITORY_SCAN_FAILED',
  ]),
  message: z.string().max(512),
  exitCode: z.int().nullable(),
  processCode: z
    .string()
    .regex(/^[A-Z_0-9]{1,40}$/)
    .nullable(),
  signal: z
    .string()
    .regex(/^SIG[A-Z0-9]{1,20}$/)
    .nullable(),
});
export type RepositoryScanFailure = z.infer<typeof RepositoryScanFailureSchema>;
export const AnalysisFailureSchema = z.strictObject({
  code: z.enum([
    'MODEL_TIMEOUT',
    'MODEL_BALANCE_INSUFFICIENT',
    'MODEL_AUTH_FAILED',
    'MODEL_RATE_LIMITED',
    'MODEL_OUTPUT_INVALID',
    'ANALYSIS_QUOTE_INVALID',
    'ANALYSIS_RESULT_INVALID',
    'ANALYSIS_CALL_FAILED',
    'REPOSITORY_REPORT_INVALID',
    'REPOSITORY_ANALYSIS_INCOMPLETE',
    'REPOSITORY_SCAN_FAILED',
  ]),
  stage: z.enum(['model', 'quote_validation', 'result_validation', 'repository_scan']),
  materialId: z.string().max(256).nullable(),
  chunkIndex: z.int().nonnegative().nullable(),
  totalChunks: z.int().nonnegative(),
  completedChunks: z.int().nonnegative(),
  sdkResultSubtype: z
    .enum([
      'success',
      'error_during_execution',
      'error_max_turns',
      'error_max_budget_usd',
      'error_max_structured_output_retries',
    ])
    .nullable(),
  apiStatus: z.int().min(100).max(599).nullable(),
  validationCode: z
    .string()
    .regex(/^[A-Z_]{1,80}$/)
    .nullable(),
  issues: z
    .array(z.strictObject({ path: z.string().max(512), code: z.string().regex(/^[a-z_]{1,64}$/) }))
    .max(20),
  repository: z
    .strictObject({
      reason: z.enum(['turn_limit', 'report_invalid', 'report_required', 'scan_failed']),
      message: z.string().max(512),
      diagnosticKey: z.string().regex(/^repository-reports\/[a-f0-9]{64}\/diagnostics\.json$/),
      turns: z.int().nonnegative(),
      reportAttempts: z.int().nonnegative(),
      readFailures: z.int().nonnegative(),
      scanFailure: RepositoryScanFailureSchema.optional(),
      issues: z
        .array(
          z.strictObject({
            path: z.string().max(512),
            code: z.string().regex(/^[a-z_]{1,64}$/),
            message: z.string().max(512),
          }),
        )
        .max(20),
    })
    .optional(),
});
export type AnalysisCheckpoint = z.infer<typeof AnalysisCheckpointSchema>;
export type AnalysisFailure = z.infer<typeof AnalysisFailureSchema>;
export const analysisCheckpointIdentity = (c: Omit<AnalysisCheckpoint, 'key' | 'analysis'>) =>
  JSON.stringify([
    c.materialId,
    c.materialHash,
    c.chunkHash,
    c.promptHash,
    c.startOffset,
    c.endOffset,
    c.role,
    c.model,
  ]);
