import {
  ContentAcceptedResultSchema,
  ContentContextSchema,
  ContentResultSchema,
  type ContentAcceptedResult,
  type ContentContext,
  type ContentResult,
} from './content-execution.js';
import { validateReviewResult } from './review-validation.js';

export class ContentContractError extends Error {
  constructor(readonly code: string) {
    super(`Content 契约校验失败：${code}`);
  }
}
const check: (condition: unknown, code: string) => asserts condition = (condition, code) => {
  if (!condition) throw new ContentContractError(code);
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const unique = (items: unknown[]) => new Set(items).size === items.length;

export function validateContentContext(value: unknown): ContentContext {
  const parsed = ContentContextSchema.safeParse(value);
  check(parsed.success, 'CONTEXT_INVALID');
  const c = parsed.data;
  const research = c.contentHandoff;
  check(
    research.researchExecution.taskId === c.execution.taskId &&
      research.researchExecution.attemptId === c.execution.attemptId,
    'RESEARCH_SCOPE_INVALID',
  );
  check(same(c.selectedProject, research.selectedProject), 'PROJECT_INVALID');
  const projectMetadata = research.projectMetadata;
  check(
    (projectMetadata.stars === null && projectMetadata.primaryLanguage === null) ||
      (projectMetadata.capturedAt !== null &&
        projectMetadata.sourceUrl ===
          `https://api.github.com/repos/${c.selectedProject.repositoryUrl.replace(/\/$/, '').split('/').slice(-2).join('/')}`),
    'PROJECT_METADATA_SOURCE_REQUIRED',
  );
  check(
    unique(c.contentBrief.usableClaimIds) &&
      c.contentBrief.usableClaimIds.every((id) => research.claims.some((claim) => claim.id === id)),
    'BRIEF_CLAIMS_INVALID',
  );
  check(
    unique(c.contentBrief.exclusions.map((item) => item.researchGapId)) &&
      c.contentBrief.exclusions.every((item) =>
        research.gaps.some((gap) => gap.id === item.researchGapId),
      ),
    'BRIEF_EXCLUSIONS_INVALID',
  );
  const unverifiedGapIds = new Set(c.unverified_gaps?.map((gap) => gap.id));
  check(
    Boolean(c.unverified_gaps) === Boolean(c.generation_instruction) &&
      (!c.unverified_gaps ||
        same(
          c.unverified_gaps,
          research.gaps.filter((gap) => unverifiedGapIds.has(gap.id)),
        )),
    'GAP_SUPPLEMENTATION_INVALID',
  );
  const permitted = new Set([
    ...research.keyTakeaways.flatMap((item) => item.claimIds),
    ...research.reusableIdeas.flatMap((item) => item.claimIds),
    ...(research.positioning?.claimIds ?? []),
    ...research.highlights.flatMap((item) => item.claimIds),
  ]);
  check(
    c.contentBrief.usableClaimIds.every((id) => permitted.has(id)),
    'REPOSITORY_HANDOFF_REQUIRED',
  );
  const claimIds = new Set(research.claims.map((claim) => claim.id));
  const evidenceIds = new Set(research.evidence.map((evidence) => evidence.id));
  const sourceIds = new Set(research.sources.map((source) => source.id));
  check(
    unique(research.claims.map((claim) => claim.id)) &&
      unique(research.evidence.map((evidence) => evidence.id)) &&
      unique(research.sources.map((source) => source.id)) &&
      [...permitted].every((id) => claimIds.has(id)) &&
      research.claims.every(
        (claim) =>
          claim.verificationStatus !== 'unknown' &&
          [...claim.evidenceIds, ...claim.refutingEvidenceIds].every((id) => evidenceIds.has(id)) &&
          claim.premiseClaimIds.every((id) => claimIds.has(id)) &&
          (claim.evidenceIds.length > 0 ||
            (claim.kind === 'inference' && claim.premiseClaimIds.length > 0)),
      ) &&
      research.evidence.every((evidence) => sourceIds.has(evidence.sourceId)),
    'HANDOFF_REFERENCES_INVALID',
  );
  check(unique(c.rules.map((rule) => rule.id)), 'RULE_DUPLICATE');
  const revision = c.revision;
  if (revision) {
    const previous = revision.reviewContext;
    const review = validateReviewResult(revision.reviewResult);
    check(review.result.outcome === 'changes_required', 'REVISION_NOT_REQUESTED');
    check(
      same(review.execution, previous.execution) &&
        review.contentResultId === previous.content.id &&
        same(review.selectedProject, previous.selectedProject) &&
        review.metadata.configVersion === previous.runtimeContext.configVersion,
      'REVISION_INPUT_MISMATCH',
    );
    const known = new Set(previous.allowedReferences);
    check(
      [
        ...review.result.basisRefs,
        ...review.result.blockingIssues.flatMap((i) => i.relatedRefs),
        ...review.result.suggestions.flatMap((i) => i.relatedRefs),
      ].every((id) => known.has(id)) &&
        review.result.blockingIssues.every(
          (i) =>
            i.kind !== 'factual' ||
            i.relatedRefs.some((id) => previous.factualReferences.includes(id)),
        ),
      'REVISION_REFERENCES_INVALID',
    );
    check(
      previous.execution.taskId === c.execution.taskId &&
        previous.execution.attemptId === c.execution.attemptId,
      'REVISION_SCOPE_INVALID',
    );
    check(
      previous.execution.stepId !== c.execution.stepId &&
        same(previous.selectedProject, c.selectedProject) &&
        previous.researchResultId === research.researchResultId,
      'REVISION_INPUT_MISMATCH',
    );
    check(
      previous.runtimeContext.configVersion === c.runtimeContext.configVersion &&
        same(previous.accountContext, c.accountContext) &&
        same(previous.rules, c.rules),
      'REVISION_POLICY_MISMATCH',
    );
    check(previous.content.revisionRound < 3, 'REVISION_LIMIT');
    const issues = review.result.blockingIssues;
    check(
      unique(revision.targets.map((target) => JSON.stringify(target))),
      'REVISION_TARGET_DUPLICATE',
    );
    check(
      revision.targets.every((target) => issues.some((issue) => issue.id === target.issueId)),
      'REVISION_ISSUE_INVALID',
    );
    check(
      review.result.blockingIssues.every((issue) =>
        revision.targets.some((target) => target.issueId === issue.id),
      ),
      'REVISION_ISSUE_OMITTED',
    );
  }
  return c;
}

/** Checks references and protects all fields outside the host's issue-bound revision targets. */
export function validateContentResult(value: unknown, context: ContentContext): ContentResult {
  const parsed = ContentResultSchema.safeParse(value);
  check(parsed.success, 'RESULT_INVALID');
  const c = validateContentContext(context);
  const r: ContentResult = parsed.data;
  const known = new Set([
    c.selectedProject.selectionId,
    c.contentHandoff.researchResultId,
    ...c.contentHandoff.claims.map((claim) => claim.id),
    ...c.contentHandoff.gaps.map((gap) => gap.id),
    ...c.contentHandoff.sources.map((source) => source.id),
    ...c.rules.map((rule) => rule.id),
    ...(c.revision?.targets.map((target) => target.issueId) ?? []),
  ]);
  if (r.outcome === 'needs_materials') {
    check(
      r.problems.every(
        (problem) =>
          unique(problem.relatedRefs) && problem.relatedRefs.every((ref) => known.has(ref)),
      ),
      'PROBLEM_REF_INVALID',
    );
    return r;
  }
  const unverifiedGapIds = new Set(c.unverified_gaps?.map((gap) => gap.id));
  check(
    c.contentHandoff.gaps.every((gap) => gap.severity !== 'core' || unverifiedGapIds.has(gap.id)),
    'CORE_EVIDENCE_INSUFFICIENT',
  );
  check(
    c.contentHandoff.gaps.every((gap) =>
      c.contentBrief.exclusions.some((item) => item.researchGapId === gap.id),
    ),
    'GAP_EXCLUSION_REQUIRED',
  );
  const plan = r.plan;
  check(
    plan.projectName === c.selectedProject.name &&
      plan.projectLink === c.selectedProject.repositoryUrl,
    'PLAN_PROJECT_INVALID',
  );
  check(unique(plan.claimRefs.map((ref) => ref.claimId)), 'CLAIM_REF_DUPLICATE');
  for (const ref of plan.claimRefs)
    check(
      c.contentBrief.usableClaimIds.includes(ref.claimId) &&
        c.contentHandoff.claims.some(
          (claim) => claim.id === ref.claimId && claim.kind === ref.role,
        ),
      'CLAIM_REF_INVALID',
    );
  const revision = c.revision;
  if (!revision) {
    check(r.changes.length === 0, 'INITIAL_CHANGES_FORBIDDEN');
    return r;
  }
  const targets = revision.targets;
  check(
    unique(r.changes.map((change) => change.issueId)) &&
      r.changes.every((change) => targets.some((target) => target.issueId === change.issueId)) &&
      targets.every((target) => r.changes.some((change) => change.issueId === target.issueId)),
    'REVISION_CHANGES_INVALID',
  );
  const old = revision.reviewContext.content.plan;
  const allowed = (field: (typeof targets)[number]['field']) =>
    targets.some((target) => target.field === field);
  check(allowed('title') || plan.title === old.title, 'REVISION_OUT_OF_SCOPE');
  check(allowed('body') || plan.body === old.body, 'REVISION_OUT_OF_SCOPE');
  check(allowed('claim_refs') || same(plan.claimRefs, old.claimRefs), 'REVISION_OUT_OF_SCOPE');
  return r;
}

export function validateContentAcceptedResult(
  value: unknown,
  context: ContentContext,
): ContentAcceptedResult {
  const parsed = ContentAcceptedResultSchema.safeParse(value);
  check(parsed.success, 'ACCEPTED_RESULT_INVALID');
  const r = parsed.data;
  const c = validateContentContext(context);
  validateContentResult(r.result, c);
  check(
    same(r.execution, c.execution) &&
      same(r.selectedProject, c.selectedProject) &&
      r.researchResultId === c.contentHandoff.researchResultId,
    'RESULT_SCOPE_INVALID',
  );
  check(
    r.parentContentId === (c.revision?.reviewContext.content.id ?? null) &&
      r.revisionRound === (c.revision ? c.revision.reviewContext.content.revisionRound + 1 : 0),
    'RESULT_PARENT_INVALID',
  );
  check(r.metadata.configVersion === c.runtimeContext.configVersion, 'RESULT_POLICY_INVALID');
  check(
    (r.metadata.sharedStandard === null) === (r.metadata.standardsStatus === 'pending'),
    'STANDARD_STATUS_INVALID',
  );
  check(
    unique(r.metadata.skills.map((skill) => skill.name)) &&
      r.metadata.skills.every((skill) => unique(skill.resources.map((resource) => resource.path))),
    'SKILL_DUPLICATE',
  );
  if (r.result.outcome === 'generated')
    check(r.metadata.skills.length > 0, 'WRITING_SKILL_NOT_LOADED');
  return r;
}
