import { eq, sql } from 'drizzle-orm';
import type { TraceRef } from '@multi-agent-ops/shared';
import type { ExecutionTransaction } from './execution-ownership.js';
import { executionAttempts, executionSteps } from './schema.js';

/**
 * 把一次运行的 Langfuse Trace 关联到执行步骤与尝试。
 *
 * - 步骤列记录该步骤自己的 Trace（Content/Review/Research/Supervisor 各一条）；
 * - 尝试列保留**第一条** Trace 作为"从哪条开始看"的入口，后续步骤不覆盖；
 * - `failed`/`spooled` 是上报失败的事实，不能被后来的成功请求抹掉。
 */
export async function writeTraceColumns(
  tx: ExecutionTransaction,
  input: { attemptId: string; stepId: string; trace: TraceRef | undefined; now: Date },
) {
  const { trace } = input;
  if (!trace) return;
  await tx
    .update(executionSteps)
    .set({
      langfuseTraceId: trace.id,
      langfuseTraceUrl: trace.url,
      observabilityState: 'exported',
      observabilityAttemptedAt: input.now,
    })
    .where(eq(executionSteps.id, input.stepId));
  await tx
    .update(executionAttempts)
    .set({
      langfuseTraceId: sql`coalesce(${executionAttempts.langfuseTraceId}, ${trace.id})`,
      langfuseTraceUrl: sql`coalesce(${executionAttempts.langfuseTraceUrl}, ${trace.url})`,
      observabilityState: sql`case when ${executionAttempts.observabilityState} in ('failed', 'spooled') then ${executionAttempts.observabilityState} else 'exported' end`,
      observabilityAttemptedAt: input.now,
    })
    .where(eq(executionAttempts.id, input.attemptId));
}
