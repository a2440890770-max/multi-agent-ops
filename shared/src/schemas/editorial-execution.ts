import { z } from 'zod';
import {
  AgentExecutionLeaseSchema,
  AgentRunCheckSchema,
  SupervisorLimitsSchema,
} from './agent-service.js';
import { ContentContextSchema, ContentAcceptedResultSchema } from './content-execution.js';
import { ReviewContextSchema, ReviewAcceptedResultSchema } from './review.js';
import { TraceRefSchema } from './observability.js';

const identity = {
  protocolVersion: z.literal(1),
  runId: z.uuid(),
  lease: AgentExecutionLeaseSchema,
  limits: SupervisorLimitsSchema,
  maxTotalTokens: z.int().positive().nullable().default(null),
  resultId: z.uuid(),
};
export const EditorialRunRequestSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...identity, kind: z.literal('content'), context: ContentContextSchema }),
  z.strictObject({ ...identity, kind: z.literal('review'), context: ReviewContextSchema }),
]);
export const EditorialAcceptedResultSchema = z.union([
  ContentAcceptedResultSchema,
  ReviewAcceptedResultSchema,
]);
export const EditorialRunResponseSchema = z.strictObject({
  protocolVersion: z.literal(1),
  runId: z.uuid(),
  result: EditorialAcceptedResultSchema,
  metadata: z.strictObject({
    sessionId: z.string().nullable(),
    durationMs: z.number().nonnegative(),
    modelUsage: z.array(
      z.strictObject({
        model: z.string(),
        inputTokens: z.int().nonnegative(),
        outputTokens: z.int().nonnegative(),
      }),
    ),
    trace: TraceRefSchema.optional(),
  }),
});
export const EditorialCommitSchema = z.strictObject({
  identity: AgentRunCheckSchema,
  result: EditorialAcceptedResultSchema,
});
export type EditorialRunRequest = z.infer<typeof EditorialRunRequestSchema>;
export type EditorialRunResponse = z.infer<typeof EditorialRunResponseSchema>;
