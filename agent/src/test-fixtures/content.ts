import {
  ContentContextSchema,
  buildContentHandoff,
  type ContentResult,
} from '@multi-agent-ops/shared';
import { loadReviewAgentFixture } from './review.js';

export function loadContentAgentFixture() {
  const review = loadReviewAgentFixture();
  const context = ContentContextSchema.parse({
    schemaVersion: '2.0',
    execution: { ...review.context.execution, stepId: 'content-step-1' },
    selectedProject: review.context.selectedProject,
    requirements: '根据研究包生成项目介绍图文策划。',
    clarifications: [],
    contentBrief: {
      topic: review.context.selectedProject.name,
      objective: '介绍项目的实际功能。',
      constraints: [],
      usableClaimIds: review.context.researchResult.extraction.claims.map((claim) => claim.id),
      exclusions: [],
    },
    contentHandoff: buildContentHandoff(review.context.researchResult, {
      topic: review.context.selectedProject.name,
      objective: '介绍项目的实际功能。',
      constraints: [],
      usableClaimIds: review.context.researchResult.extraction.claims.map((claim) => claim.id),
      exclusions: [],
    }),
    accountContext: review.context.accountContext,
    rules: review.context.rules,
    runtimeContext: {
      now: review.context.runtimeContext.now,
      timezone: review.context.runtimeContext.timezone,
      configVersion: review.context.runtimeContext.configVersion,
    },
    revision: null,
  });
  const result: ContentResult = {
    schemaVersion: '1.0',
    outcome: 'generated',
    plan: structuredClone(review.context.content.plan),
    changes: [],
  };
  return { context, result, review };
}
