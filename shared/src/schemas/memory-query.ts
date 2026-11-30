import { z } from 'zod';
import { ApplicabilitySchema, MemoryRoleSchema, MemoryPurposeSchema } from './memory.js';

/** Human search filters describe applicability; they confer no execution authority. */
export const MemoryManagementSearchSchema = z.strictObject({
  accountId: z.uuid(),
  query: z.string().trim().min(1).max(4000),
  role: MemoryRoleSchema,
  purpose: MemoryPurposeSchema,
  taskId: z.uuid().nullable(),
});
/** Private service request. Identity is injected by Backend, never by the public caller. */
export const MemoryManagementQuerySchema = z.strictObject({
  actor: z.strictObject({
    id: z.uuid(),
    teamId: z.uuid(),
    role: z.enum(['admin', 'operator']),
    version: z.int().positive(),
  }),
  input: MemoryManagementSearchSchema,
});
export type MemoryManagementQuery = z.infer<typeof MemoryManagementQuerySchema>;

/** Model arguments contain no identity, authorization or retrieval filters. */
export const MemoryQueryInputSchema = z.strictObject({
  query: z.string().trim().min(1).max(4000),
  goal: z.string().trim().min(1).max(1000),
});
export const MemoryExecutionBindingSchema = z.strictObject({
  taskId: z.uuid(),
  attemptId: z.uuid(),
  stepId: z.uuid(),
  inputSnapshotId: z.uuid(),
  callId: z.uuid(),
  executorId: z.uuid(),
  claimToken: z.uuid(),
  generation: z.int().positive(),
});
export const MemoryQueryRequestSchema = z.strictObject({
  deliveryId: z.uuid().optional(),
  execution: MemoryExecutionBindingSchema,
  input: MemoryQueryInputSchema,
});
export const MemoryQueryAuthorizationSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ready'),
    userId: z.string().regex(/^team:[A-Za-z0-9_-]+:account:[A-Za-z0-9_-]+$/),
  }),
  z.strictObject({ status: z.enum(['no_results', 'index_not_ready']), userId: z.null() }),
]);
export const MemoryIndexSearchResultSchema = z.strictObject({
  candidates: z.array(
    z.strictObject({
      collection: z.string().regex(/^mem0_[a-z0-9_]{1,45}$/),
      providerId: z.string().trim().min(1).max(256),
      score: z.number().min(0).max(1),
    }),
  ),
});
/** Minimal governed text returned to the calling role, including its exact version. */
export const MemoryQueryResultSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      id: z.uuid(),
      version: z.int().positive(),
      body: z.string().min(1),
      scope: z.string(),
      applicability: ApplicabilitySchema,
      evidenceRefs: z.array(
        z.strictObject({ id: z.string(), label: z.string(), url: z.string().nullable() }),
      ),
      uncertainties: z.array(z.string()),
      confirmation: z.strictObject({
        actorId: z.uuid(),
        at: z.iso.datetime(),
        reason: z.string().min(1),
      }),
      score: z.number().min(0).max(1),
    }),
  ),
  semanticUnavailable: z.boolean(),
  reason: z.enum(['no_results', 'index_not_ready', 'semantic_unavailable']).nullable(),
  searchAttempts: z.int().min(0).max(2),
});
export type MemoryExecutionBinding = z.infer<typeof MemoryExecutionBindingSchema>;
export type MemoryQueryRequest = z.infer<typeof MemoryQueryRequestSchema>;
export type MemoryQueryResult = z.infer<typeof MemoryQueryResultSchema>;
