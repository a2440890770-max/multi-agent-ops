import { validateResearchExtractionResult } from './research-extraction-validation.js';
import {
  blockingResearchGaps,
  canRetryResearch,
  isResearchBudgetPaused,
} from './research-extraction.js';
import {
  SupervisorOutputSchema,
  type SupervisorContext,
  type SupervisorOutput,
  type SupervisorReferenceFailure,
} from './supervisor.js';
import { type ResearchAcceptedResult } from './research.js';
import { gapsForAutomaticContentHandoff, hasResearchContentSource } from './content-handoff.js';

export class SupervisorDecisionError extends Error {
  constructor(
    readonly code: string,
    readonly referenceFailure?: SupervisorReferenceFailure,
    /** Safe, non-sensitive context for operators debugging a rejected decision. */
    readonly detail?: Record<string, string | number | boolean | null>,
  ) {
    super(code);
  }
}
/** The only fixed field paths allowed as Supervisor basis/warning references. */
export const SUPERVISOR_FIXED_REFERENCE_PATHS = [
  'task.originalRequest',
  'task.title',
  'accountContext.description',
  'accountContext.defaultAudience',
  'accountContext.defaultTone',
  'accountContext.prohibitions',
] as const;

/** Host-generated catalog, shared by prompts, trusted tool responses and validation. */
export function buildAllowedReferences(
  context: SupervisorContext,
  results: readonly ResearchAcceptedResult[] = [],
): string[] {
  return [
    ...new Set([
      ...SUPERVISOR_FIXED_REFERENCE_PATHS,
      ...Object.values(context.execution),
      ...(context.hotList ? [context.hotList.id, ...context.hotList.items.map((i) => i.id)] : []),
      ...(context.selectedProject ? [context.selectedProject.selectionId] : []),
      ...context.task.referenceInputs.map((r) => r.id),
      ...context.clarifications.map((r) => r.questionId),
      ...context.memoryContext.map((r) => r.id),
      ...context.contextSelection.includedRefs,
      ...results.flatMap((r) => [
        r.id,
        ...r.sources.map((s) => s.id),
        ...r.materials.map((m) => m.id),
        ...r.request.questions.map((q) => q.id),
        ...r.toolAttempts.map((c) => c.id),
      ]),
    ]),
  ];
}
/** Shared semantic guard at both sides of the private service boundary. */
export function validateSupervisorDecision(
  value: unknown,
  context: SupervisorContext,
  results: ResearchAcceptedResult[],
): SupervisorOutput {
  const parsed = SupervisorOutputSchema.safeParse(value);
  const check = (
    condition: unknown,
    code: string,
    detail?: Record<string, string | number | boolean | null>,
  ): void => {
    if (!condition) throw new SupervisorDecisionError(code, undefined, detail);
  };
  if (!parsed.success) throw new SupervisorDecisionError('SUPERVISOR_OUTPUT_INVALID');
  const output = parsed.data;
  const refs = new Set(buildAllowedReferences(context, results));
  const invalidReferences: SupervisorReferenceFailure['invalidReferences'] = [];
  let invalidReferenceCount = 0;
  const inspectRef = (ref: string, path: string) => {
    if (refs.has(ref)) return;
    invalidReferenceCount++;
    if (invalidReferences.length < 20)
      invalidReferences.push({
        path,
        value: ref.slice(0, 256),
        truncated: ref.length > 256,
        reason: 'not_in_allowed_context_reference_set',
      });
  };
  output.basisRefs.forEach((ref, index) => inspectRef(ref, `basisRefs.${index}`));
  output.warnings.forEach((warning, index) =>
    warning.relatedRefs.forEach((ref, refIndex) =>
      inspectRef(ref, `warnings.${index}.relatedRefs.${refIndex}`),
    ),
  );
  if (invalidReferenceCount)
    throw new SupervisorDecisionError('SUPERVISOR_REFERENCE_INVALID', {
      invalidReferences,
      invalidReferenceCount,
      allowedReferenceCount: refs.size,
    });
  for (const d of output.defaultsUsed) {
    const configured =
      d.field === 'audience'
        ? context.accountContext.defaultAudience
        : context.accountContext.defaultTone;
    check(
      d.basis === 'account_configuration' ? d.value === configured : configured === null,
      'SUPERVISOR_DEFAULT_INVALID',
    );
  }
  if (output.decision === 'needs_clarification') return output;
  if (output.decision === 'awaiting_selection') {
    check(
      !context.selectedProject &&
        !!context.hotList?.items.length &&
        output.hotListSnapshotId === context.hotList.id,
      'SUPERVISOR_SELECTION_INVALID',
    );
    return output;
  }
  check(context.selectedProject, 'SUPERVISOR_SELECTION_REQUIRED');
  const current = results.at(-1);
  if (!current || current.id !== output.researchResultId)
    throw new SupervisorDecisionError('SUPERVISOR_RESEARCH_REQUIRED');
  if (context.sourceMode) {
    const analyzed = 'extraction' in current ? validateResearchExtractionResult(current) : null;
    const automaticGaps = analyzed ? gapsForAutomaticContentHandoff(analyzed, context) : [];
    check(
      [
        'ready_for_content',
        'needs_materials',
        'analysis_failed',
        'retry_research',
        'research_paused',
      ].includes(output.decision),
      'SUPERVISOR_EXTRACTION_REQUIRED',
      { decision: output.decision, sourceMode: context.sourceMode },
    );
    if (output.decision === 'retry_research') {
      check(
        analyzed &&
          !automaticGaps.length &&
          canRetryResearch(analyzed.extraction, context.acceptedGapIds),
        'SUPERVISOR_RESEARCH_RETRY_REQUIRED',
      );
    }
    if (output.decision === 'research_paused') {
      check(
        analyzed && !automaticGaps.length && isResearchBudgetPaused(analyzed.extraction),
        'SUPERVISOR_RESEARCH_BUDGET_NOT_EXHAUSTED',
      );
    }
    if (output.decision === 'needs_materials') {
      const accepted = new Set([...context.acceptedGapIds, ...automaticGaps.map((gap) => gap.id)]);
      check(
        !analyzed || !!automaticGaps.length || !isResearchBudgetPaused(analyzed.extraction),
        'SUPERVISOR_RESEARCH_PAUSE_REQUIRED',
      );
      check(
        output.blockingGaps.every((gap) => !accepted.has(gap.researchGapId)),
        'SUPERVISOR_GAP_INVALID',
      );
    }
    if (output.decision === 'analysis_failed')
      check(
        current.warnings.some((w) => w.code === 'ANALYSIS_FAILED'),
        'SUPERVISOR_ANALYSIS_FAILURE_REQUIRED',
      );
    if (output.decision === 'ready_for_content') {
      check(analyzed && hasResearchContentSource(analyzed), 'SUPERVISOR_EVIDENCE_INSUFFICIENT');
      check(
        analyzed!.extraction.claims.length > 0 &&
          (automaticGaps.length > 0 ||
            blockingResearchGaps(analyzed!.extraction.gaps, context.acceptedGapIds).length === 0),
        'SUPERVISOR_EVIDENCE_INSUFFICIENT',
      );
      check(
        output.contentBrief.usableClaimIds.every((id) =>
          analyzed!.extraction.claims.some((c) => c.id === id),
        ),
        'SUPERVISOR_CLAIM_INVALID',
      );
    }
  } else
    check(output.decision === 'ready_for_extraction', 'SUPERVISOR_EXTRACTION_REQUIRED', {
      decision: output.decision,
      sourceMode: context.sourceMode ?? null,
    });
  return output;
}
