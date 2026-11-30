import { proxyActivities } from '@temporalio/workflow';

const { releaseRepositoryResume } = proxyActivities<{
  releaseRepositoryResume(attemptId: string): Promise<void>;
}>({
  startToCloseTimeout: '15 seconds',
  scheduleToCloseTimeout: '5 minutes',
  retry: { initialInterval: '1 second', maximumInterval: '30 seconds' },
});

export async function resumeRepositoryResearch(attemptId: string): Promise<void> {
  await releaseRepositoryResume(attemptId);
}
