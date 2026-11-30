import { EditorialRunRequestSchema } from '@multi-agent-ops/shared';
import { runContentWorkflow } from '../content/workflow.js';
import { createReviewIntegration } from '../review/integration.js';
import {
  runEditorialWorkflow,
  type EditorialWorkflowOptions,
} from '../shared/editorial-workflow.js';

export { serializeEditorialModelContext } from '../shared/editorial-workflow.js';

/** Dispatch only. Stage logic belongs to its workflow; database scheduling stays in backend. */
export function runEditorialSupervisor(value: unknown, options: EditorialWorkflowOptions) {
  const request = EditorialRunRequestSchema.parse(value);
  return request.kind === 'content'
    ? runContentWorkflow(request, options)
    : runEditorialWorkflow(request, options, { review: createReviewIntegration });
}
