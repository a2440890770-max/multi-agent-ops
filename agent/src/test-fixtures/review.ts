import { readFileSync } from 'node:fs';
import {
  ReviewAcceptedResultSchema,
  ReviewContextSchema,
  type ReviewAcceptedResult,
  type ReviewContext,
} from '@multi-agent-ops/shared';
import { REVIEW_PROMPT_VERSION } from '../agents/review/prompt.js';
import { getReviewPolicySkillMetadata } from '../agents/review/skills.js';

/** Transport/contract fixture only; it does not demonstrate semantic review coverage. */
export function loadReviewAgentFixture(): {
  context: ReviewContext;
  result: ReviewAcceptedResult;
} {
  const fixture = JSON.parse(
    readFileSync(new URL('../../../shared/tests/fixtures/review.json', import.meta.url), 'utf8'),
  );
  const context = ReviewContextSchema.parse({
    schemaVersion: '1.0',
    execution: fixture.execution,
    selectedProject: fixture.selectedProject,
    content: fixture.content,
    researchResult: fixture.researchResult,
    ...fixture.contextExtra,
  });
  const result = ReviewAcceptedResultSchema.parse({
    id: fixture.resultId,
    contentResultId: fixture.content.id,
    execution: fixture.execution,
    selectedProject: fixture.selectedProject,
    result: fixture.resultResult,
    metadata: {
      ...fixture.resultMeta,
      promptVersion: REVIEW_PROMPT_VERSION,
      skills: [getReviewPolicySkillMetadata()],
    },
  });
  return { context, result };
}
