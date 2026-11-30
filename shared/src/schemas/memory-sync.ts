import { z } from 'zod';

const uuid = z.uuid();
const nonBlank = z.string().min(1).regex(/\S/);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const MemorySyncActionSchema = z.enum(['upsert', 'disable', 'delete', 'cleanup']);
export const MemorySyncAuthorizationSchema = z.strictObject({
  jobId: uuid,
  leaseToken: uuid,
  leaseOwner: nonBlank.max(128),
  action: MemorySyncActionSchema,
  targetVersion: z.number().int().positive(),
  requestHash: sha256,
  phase: z.enum(['begin', 'finish']),
  operation: z.enum(['sync', 'inspect']).default('sync'),
});
export const MemorySyncRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({
    jobId: uuid,
    leaseToken: uuid,
    leaseOwner: nonBlank.max(128),
    action: z.literal('upsert'),
    targetVersion: z.number().int().positive(),
    memoryId: uuid,
    teamId: uuid,
    accountId: uuid,
    body: nonBlank.max(10000),
    bodyHash: sha256,
    userId: nonBlank.max(300),
    metadata: z.record(z.string(), z.unknown()),
  }),
  z.strictObject({
    jobId: uuid,
    leaseToken: uuid,
    leaseOwner: nonBlank.max(128),
    action: z.literal('disable'),
    memoryId: uuid,
    targetVersion: z.number().int().positive(),
    userId: nonBlank.max(300),
    providerIds: z.array(z.strictObject({ providerId: nonBlank.max(256), contentHash: sha256 })),
    metadata: z.record(z.string(), z.unknown()),
  }),
  z.strictObject({
    jobId: uuid,
    leaseToken: uuid,
    leaseOwner: nonBlank.max(128),
    action: z.enum(['delete', 'cleanup']),
    memoryId: uuid,
    targetVersion: z.number().int().positive(),
    userId: nonBlank.max(300),
    providerIds: z.array(z.strictObject({ providerId: nonBlank.max(256), contentHash: sha256 })),
  }),
]);
export const MemorySyncResultSchema = z.strictObject({
  jobId: uuid,
  action: MemorySyncActionSchema,
  targetVersion: z.number().int().positive(),
  entries: z.array(
    z.strictObject({
      collection: nonBlank.max(64),
      providerId: nonBlank.max(256),
      contentHash: sha256,
    }),
  ),
  sqliteHistoryRetained: z.boolean(),
});
export type MemorySyncRequest = z.infer<typeof MemorySyncRequestSchema>;
export type MemorySyncAuthorization = z.infer<typeof MemorySyncAuthorizationSchema>;
export type MemorySyncResult = z.infer<typeof MemorySyncResultSchema>;

export const MemoryIndexInspectionRequestSchema = z.strictObject({
  jobId: uuid,
  leaseToken: uuid,
  leaseOwner: nonBlank.max(128),
  action: MemorySyncActionSchema,
  targetVersion: z.int().positive(),
  memoryId: uuid,
  teamId: uuid,
  accountId: uuid,
  userId: nonBlank.max(300),
});
export const MemoryIndexInspectionResultSchema = z.strictObject({
  jobId: uuid,
  memoryId: uuid,
  collection: nonBlank.max(64),
  complete: z.literal(true),
  entries: z.array(
    z.strictObject({
      providerId: uuid,
      jobId: uuid,
      version: z.int().positive(),
      contentHash: sha256,
      declaredHash: z.string().nullable(),
      lifecycle: z.string().nullable(),
    }),
  ),
});
export type MemoryIndexInspectionRequest = z.infer<typeof MemoryIndexInspectionRequestSchema>;
export type MemoryIndexInspectionResult = z.infer<typeof MemoryIndexInspectionResultSchema>;
