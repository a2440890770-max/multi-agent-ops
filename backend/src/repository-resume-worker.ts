import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { Client, Connection, WorkflowExecutionAlreadyStartedError } from '@temporalio/client';
import { NativeConnection, Worker } from '@temporalio/worker';
import type { createBusinessDatabase } from './database.js';

type Database = ReturnType<typeof createBusinessDatabase>['db'];
type Settings = { address: string; namespace: string; tls: boolean; apiKey?: string };
const taskQueue = 'multi-agent-ops-repository-resume';
const workflowType = 'resumeRepositoryResearch';
const eligible = sql`
  FROM execution_attempts attempt
  JOIN tasks task ON task.id = attempt.task_id AND task.current_attempt_id = attempt.id
  JOIN execution_steps step ON step.attempt_id = attempt.id AND step.role = 'supervisor'
  JOIN research_authorizations auth ON auth.id = step.authorization_id AND auth.attempt_id = attempt.id
  WHERE attempt.status = 'queued' AND attempt.executor_mode = 'agent'
    AND attempt.next_run_at IS NULL AND attempt.cancel_requested_at IS NULL
    AND task.lifecycle = 'open' AND task.work_generation = attempt.generation
    AND task.active_publish_operation_id IS NULL AND task.published_operation_id IS NULL
    AND step.status = 'queued' AND step.runtime_metadata ? 'repositoryResumeFromAttemptId'
    AND auth.task_id = attempt.task_id AND auth.consumed_at IS NULL
`;

export function readRepositoryTemporalSettings(env: NodeJS.ProcessEnv): Settings | undefined {
  const address = env.RESEARCH_TEMPORAL_ADDRESS?.trim();
  if (!address) return undefined;
  const tls = env.RESEARCH_TEMPORAL_TLS === 'true';
  const apiKey = env.RESEARCH_TEMPORAL_API_KEY?.trim();
  if (!tls && apiKey) throw new Error('RESEARCH_TEMPORAL_API_KEY requires TLS');
  return {
    address,
    namespace: env.RESEARCH_TEMPORAL_NAMESPACE?.trim() || 'default',
    tls,
    ...(apiKey ? { apiKey } : {}),
  };
}

export function repositoryResumeActivities(db: Database) {
  return {
    async releaseRepositoryResume(attemptId: string): Promise<void> {
      if (!/^[a-f0-9-]{36}$/i.test(attemptId))
        throw new Error('Invalid repository resume identifier');
      await db.execute(sql`
        WITH eligible_attempt AS (SELECT attempt.id ${eligible} AND attempt.id = ${attemptId})
        UPDATE execution_attempts attempt SET next_run_at = clock_timestamp()
        FROM eligible_attempt WHERE attempt.id = eligible_attempt.id
          AND attempt.status = 'queued' AND attempt.next_run_at IS NULL
      `);
    },
  };
}

export async function startRepositoryResumeWorker(
  db: Database,
  settings: Settings,
  warn: (message: string) => void,
) {
  const { namespace, ...connectionSettings } = settings;
  const connection = await Connection.connect({
    ...connectionSettings,
    connectTimeout: '5 seconds',
  });
  let native: NativeConnection | undefined;
  try {
    native = await NativeConnection.connect(connectionSettings);
    const worker = await Worker.create({
      connection: native,
      namespace,
      taskQueue,
      workflowsPath: fileURLToPath(
        new URL(
          import.meta.url.endsWith('.ts')
            ? './repository-resume-workflow.ts'
            : './repository-resume-workflow.js',
          import.meta.url,
        ),
      ),
      activities: repositoryResumeActivities(db),
    });
    const client = new Client({ connection, namespace });
    const running = worker.run().catch(() => warn('Temporal 仓库恢复 Worker 已停止。'));
    let inFlight: Promise<void> | undefined;
    const dispatch = () => {
      if (inFlight) return;
      inFlight = (async () => {
        const { rows } = await db.execute<{ id: string }>(sql`
          SELECT DISTINCT attempt.id ${eligible} ORDER BY attempt.id LIMIT 20
        `);
        await Promise.all(
          rows.map(async ({ id }) => {
            try {
              await connection.withDeadline(Date.now() + 4000, () =>
                client.workflow.start(workflowType, {
                  args: [id],
                  taskQueue,
                  workflowId: `repository-resume-${id}`,
                  workflowIdReusePolicy: 'ALLOW_DUPLICATE_FAILED_ONLY',
                  workflowExecutionTimeout: '10 minutes',
                }),
              );
            } catch (error) {
              if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
            }
          }),
        );
      })()
        .catch(() => warn('Temporal 恢复调度失败；待调度记录保留在 PostgreSQL。'))
        .finally(() => {
          inFlight = undefined;
        });
    };
    const timer = setInterval(dispatch, 2000);
    timer.unref();
    dispatch();
    return {
      async stop() {
        clearInterval(timer);
        await inFlight;
        if (worker.getState() === 'RUNNING') worker.shutdown();
        await running;
        await native?.close();
        await connection.close();
      },
    };
  } catch (error) {
    await native?.close();
    await connection.close();
    throw error;
  }
}
