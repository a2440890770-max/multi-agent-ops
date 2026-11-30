import { z } from 'zod';

/** 对外只暴露 Trace 标识与可点击链接，观测细节留在 Langfuse。 */
export const TraceRefSchema = z.strictObject({
  id: z.string().regex(/^[0-9a-f]{32}$/),
  url: z.url().nullable(),
});

export type TraceRef = z.infer<typeof TraceRefSchema>;
