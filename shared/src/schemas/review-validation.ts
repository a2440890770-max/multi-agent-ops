import type { ReviewAcceptedResult, ReviewContext, ReviewReferenceFailure } from './review.js';
import { ReviewAcceptedResultSchema, ReviewContextSchema } from './review.js';
import { validateResearchExtractionResult } from './research-extraction-validation.js';

export class ReviewContractError extends Error {
  constructor(
    readonly code: string,
    readonly referenceFailure?: ReviewReferenceFailure,
  ) {
    super(`Review 契约校验失败：${code}`);
  }
}
const check: (condition: unknown, code: string) => asserts condition = (condition, code) => {
  if (!condition) throw new ReviewContractError(code);
};
const unique = (items: unknown[]) => new Set(items).size === items.length;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** One host-owned catalog for both model guidance and result validation. */
export function buildReviewAllowedReferences(c: ReviewContext): string[] {
  return [
    ...new Set([
      c.selectedProject.selectionId,
      c.content.id,
      ...c.content.plan.claimRefs.map((ref) => ref.claimId),
      ...c.researchResult.extraction.claims.map((claim) => claim.id),
      ...c.researchResult.extraction.gaps.map((gap) => gap.id),
      ...c.researchResult.sources.map((source) => source.id),
      ...c.rules.map((rule) => rule.id),
    ]),
  ];
}

function validateReferences(refs: string[], path: string, known: Set<string>, code: string) {
  const invalidReferences: ReviewReferenceFailure['invalidReferences'] = [];
  let invalidReferenceCount = 0;
  refs.forEach((ref, index) => {
    if (known.has(ref)) return;
    invalidReferenceCount++;
    if (invalidReferences.length < 20)
      invalidReferences.push({
        path: `${path}.${index}`,
        value: ref.slice(0, 256),
        truncated: ref.length > 256,
        reason: 'not_in_allowed_context_reference_set',
      });
  });
  if (invalidReferenceCount)
    throw new ReviewContractError(code, {
      invalidReferenceCount,
      allowedReferenceCount: known.size,
      invalidReferences,
    });
}

/** 结构解析 + 输入层的跨字段范围与引用校验。 */
export function validateReviewContext(value: unknown): ReviewContext {
  const parsed = ReviewContextSchema.safeParse(value);
  check(parsed.success, 'CONTEXT_INVALID');
  const c = parsed.data;
  check(
    c.researchResult.execution.taskId === c.execution.taskId &&
      c.researchResult.execution.attemptId === c.execution.attemptId,
    'RESEARCH_SCOPE_INVALID',
  );
  // Research has its own step/snapshot, but must belong to this task and attempt.
  validateResearchExtractionResult(c.researchResult);
  check(same(c.selectedProject, c.researchResult.selectedProject), 'PROJECT_INVALID');
  check(c.content.plan.projectName === c.selectedProject.name, 'PROJECT_NAME_INVALID');

  const claims = new Map(c.researchResult.extraction.claims.map((claim) => [claim.id, claim]));
  const claimRefIds = c.content.plan.claimRefs.map((ref) => ref.claimId);
  check(unique(claimRefIds), 'CLAIM_REF_DUPLICATE');
  for (const ref of c.content.plan.claimRefs) {
    const claim = claims.get(ref.claimId);
    check(claim && claim.kind === ref.role, 'CLAIM_REF_INVALID');
  }

  check(unique(c.rules.map((rule) => rule.id)), 'RULE_DUPLICATE');
  return c;
}

/** 结构解析；引用与范围校验仅在提供上下文时执行。 */
export function validateReviewResult(
  value: unknown,
  context?: ReviewContext,
): ReviewAcceptedResult {
  const parsed = ReviewAcceptedResultSchema.safeParse(value);
  check(parsed.success, 'RESULT_INVALID');
  const r = parsed.data;
  const result = r.result;
  const ids = [
    r.id,
    ...result.checks.map((checkItem) => checkItem.id),
    ...result.blockingIssues.map((issue) => issue.id),
    ...result.suggestions.map((suggestion) => suggestion.id),
  ];
  check(unique(ids), 'ID_DUPLICATE');

  const hasBlocking = result.blockingIssues.length > 0;
  check(result.outcome === 'pass' ? !hasBlocking : hasBlocking, 'OUTCOME_INVALID');
  check(
    result.blockingIssues.every(
      (issue) => issue.kind === 'deterministic' || issue.kind === 'factual',
    ),
    'ISSUE_KIND_INVALID',
  );
  if (!context) return r;

  const c = validateReviewContext(context);
  const known = new Set(buildReviewAllowedReferences(c));
  for (const [index, issue] of result.blockingIssues.entries()) {
    validateReferences(
      issue.relatedRefs,
      `blockingIssues.${index}.relatedRefs`,
      known,
      'ISSUE_REF_INVALID',
    );
    if (issue.targets)
      check(unique(issue.targets.map((target) => target.field)), 'TARGET_DUPLICATE');
    if (issue.kind === 'factual')
      check(
        issue.relatedRefs.some(
          (ref) =>
            c.researchResult.extraction.claims.some((claim) => claim.id === ref) ||
            c.researchResult.extraction.gaps.some((gap) => gap.id === ref),
        ),
        'FACTUAL_REF_REQUIRED',
      );
  }
  for (const [index, suggestion] of result.suggestions.entries())
    validateReferences(
      suggestion.relatedRefs,
      `suggestions.${index}.relatedRefs`,
      known,
      'SUGGESTION_REF_INVALID',
    );
  validateReferences(result.basisRefs, 'basisRefs', known, 'BASIS_REF_INVALID');

  check(same(r.execution, c.execution), 'RESULT_SCOPE_INVALID');
  check(r.contentResultId === c.content.id, 'CONTENT_SCOPE_INVALID');
  check(same(r.selectedProject, c.selectedProject), 'PROJECT_INVALID');
  check(r.metadata.configVersion === c.runtimeContext.configVersion, 'POLICY_INVALID');
  return r;
}
