import { z } from 'zod';

export const MemoryRoleSchema = z.enum(['supervisor', 'research', 'content', 'review']);
export const MemoryPurposeSchema = z.enum(['creation', 'reflection', 'experiment']);

export const ApplicabilitySchema = z
  .object({
    accountId: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9_-]+$/),
    platform: z.literal('douyin'),
    roles: z.array(MemoryRoleSchema).min(1).max(4),
    purposes: z.array(MemoryPurposeSchema).min(1).max(3),
    taskId: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9_-]+$/)
      .nullable(),
  })
  .strict();
