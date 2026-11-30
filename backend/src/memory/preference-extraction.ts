import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, lte, or, sql } from 'drizzle-orm';
import {
  PreferenceExtractionOutputSchema,
  validatePreferenceCitations,
  type PreferenceSource,
} from '@multi-agent-ops/shared';
import type { createBusinessDatabase } from '../database.js';
import type { AgentClient } from '../agent-client.js';
import { clarificationAnswers, preferenceExtractions, tasks } from '../schema.js';

type Database = ReturnType<typeof createBusinessDatabase>['db'];
export type MemoryTransaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export const sourceHash = (sources: PreferenceSource[]) =>
  createHash('sha256').update(JSON.stringify(sources)).digest('hex');

export async function preferenceSources(
  tx: MemoryTransaction,
  task: typeof tasks.$inferSelect,
): Promise<PreferenceSource[]> {
  const answers = await tx
    .select()
    .from(clarificationAnswers)
    .where(eq(clarificationAnswers.taskId, task.id))
    .orderBy(asc(clarificationAnswers.answeredAt), asc(clarificationAnswers.id));
  return [
    { id: task.id, kind: 'task_request', text: task.originalRequest, question: null },
    ...answers.map((answer) => ({
      id: answer.id,
      kind: 'clarification_answer' as const,
      text: answer.answer,
      question: answer.question,
    })),
  ];
}

/** Transactional outbox: never invoke the model in a task/answer transaction. */
export async function enqueuePreferenceExtraction(
  tx: MemoryTransaction,
  task: typeof tasks.$inferSelect,
) {
  if (!task.teamId) return;
  const sources = await preferenceSources(tx, task);
  await tx
    .insert(preferenceExtractions)
    .values({ teamId: task.teamId, taskId: task.id, sources, sourceHash: sourceHash(sources) })
    .onConflictDoNothing({
      target: [preferenceExtractions.taskId, preferenceExtractions.sourceHash],
    });
}

export class PreferenceExtractionWorker {
  private stopped = true;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private controller: AbortController | undefined;
  constructor(
    private db: Database,
    private agent: Pick<AgentClient, 'extractPreferences'>,
  ) {}
  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule(0);
  }
  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.controller?.abort();
    await this.running;
  }
  private schedule(wait = 1000) {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.running = this.poll()
        .catch(() => undefined)
        .finally(() => {
          this.running = undefined;
          this.schedule();
        });
    }, wait);
    this.timer.unref();
  }
  private async poll() {
    const job = await this.db.transaction(async (tx) => {
      const [next] = await tx
        .select()
        .from(preferenceExtractions)
        .where(
          or(
            and(
              eq(preferenceExtractions.status, 'pending'),
              lte(preferenceExtractions.nextRunAt, sql`clock_timestamp()`),
            ),
            and(
              eq(preferenceExtractions.status, 'running'),
              lte(preferenceExtractions.leaseExpiresAt, sql`clock_timestamp()`),
            ),
          ),
        )
        .orderBy(asc(preferenceExtractions.createdAt))
        .limit(1)
        .for('update', { skipLocked: true });
      if (!next) return;
      if (next.attemptCount >= 3) {
        await tx
          .update(preferenceExtractions)
          .set({
            status: 'failed',
            error: 'PREFERENCE_EXTRACTION_RETRIES_EXHAUSTED',
            leaseToken: null,
            leaseExpiresAt: null,
          })
          .where(eq(preferenceExtractions.id, next.id));
        return;
      }
      const [claimed] = await tx
        .update(preferenceExtractions)
        .set({
          status: 'running',
          leaseToken: randomUUID(),
          leaseExpiresAt: sql`clock_timestamp() + interval '90 seconds'`,
          attemptCount: next.attemptCount + 1,
          error: null,
        })
        .where(eq(preferenceExtractions.id, next.id))
        .returning();
      return claimed;
    });
    if (!job?.leaseToken) return;
    const owns = and(
      eq(preferenceExtractions.id, job.id),
      eq(preferenceExtractions.leaseToken, job.leaseToken),
      eq(preferenceExtractions.status, 'running'),
      sql`${preferenceExtractions.leaseExpiresAt} > clock_timestamp()`,
    );
    this.controller = new AbortController();
    try {
      const current = await this.db.transaction(async (tx) => {
        const [task] = await tx
          .select()
          .from(tasks)
          .where(and(eq(tasks.id, job.taskId), eq(tasks.teamId, job.teamId)));
        return task && sourceHash(await preferenceSources(tx, task)) === job.sourceHash;
      });
      if (!current) {
        await this.db
          .update(preferenceExtractions)
          .set({
            status: 'failed',
            error: 'SOURCE_CHANGED',
            leaseToken: null,
            leaseExpiresAt: null,
          })
          .where(owns);
        return;
      }
      const output = PreferenceExtractionOutputSchema.parse(
        await this.agent.extractPreferences(
          { sources: job.sources },
          AbortSignal.any([this.controller.signal, AbortSignal.timeout(55_000)]),
        ),
      );
      if (!validatePreferenceCitations(job.sources, output.suggestions))
        throw new Error('INVALID_CITATION');
      this.controller.signal.throwIfAborted();
      await this.db
        .update(preferenceExtractions)
        .set({
          status: 'succeeded',
          suggestions: output.suggestions,
          leaseToken: null,
          leaseExpiresAt: null,
          error: null,
        })
        .where(owns);
    } catch {
      await this.db
        .update(preferenceExtractions)
        .set({
          status: job.attemptCount >= 3 ? 'failed' : 'pending',
          leaseToken: null,
          leaseExpiresAt: null,
          error: 'PREFERENCE_EXTRACTION_FAILED',
          nextRunAt: new Date(Date.now() + (job.attemptCount === 1 ? 60_000 : 300_000)),
        })
        .where(owns);
    } finally {
      this.controller = undefined;
    }
  }
}
