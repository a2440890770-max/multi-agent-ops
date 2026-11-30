import { validateRepositoryMaterials } from './repository-validation.js';
import {
  ResearchAcceptedResultSchema,
  ResearchContextSchema,
  type ResearchAcceptedResult,
  type ResearchContext,
} from './research.js';

export class ResearchContractError extends Error {
  constructor(readonly code: string) {
    super(`Research 契约校验失败：${code}`);
  }
}
const check: (condition: unknown, code: string) => asserts condition = (condition, code) => {
  if (!condition) throw new ResearchContractError(code);
};
const unique = (ids: string[]) => new Set(ids).size === ids.length;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sameProject = (
  a: ResearchAcceptedResult['selectedProject'],
  b: ResearchAcceptedResult['selectedProject'],
) => same(a, b);

export function validateResearchContext(value: unknown): ResearchContext {
  const parsed = ResearchContextSchema.safeParse(value);
  check(parsed.success, 'CONTEXT_INVALID');
  const c = parsed.data;
  check(unique(c.request.questions.map((q) => q.id)), 'QUESTION_DUPLICATE');
  check(c.execution.stepId.length > 0, 'STEP_INVALID');
  const sites = c.runtimeContext.requiredSearchSites;
  check(
    c.runtimeContext.sourceMode
      ? sites.length === 0
      : sites.length === 3 &&
          unique(sites) &&
          ['bilibili', 'xiaohongshu', 'douyin'].every((s) =>
            sites.includes(s as (typeof sites)[number]),
          ),
    'SEARCH_SITES_INVALID',
  );
  check(unique(c.runtimeContext.skills.map((s) => s.name)), 'SKILL_DUPLICATE');
  const { sources, materials } = c.referenceMaterials;
  check(unique([...sources.map((s) => s.id), ...materials.map((m) => m.id)]), 'MATERIAL_DUPLICATE');
  const available = new Set([
    ...sources.map((s) => s.id),
    ...materials.map((m) => m.id),
    ...(c.previousResult?.sources.map((s) => s.id) ?? []),
    ...(c.previousResult?.materials.map((m) => m.id) ?? []),
  ]);
  check(
    c.request.referenceIds.every((id) => available.has(id)),
    'REFERENCE_INVALID',
  );
  for (const m of materials) {
    check(
      sources.some((s) => s.id === m.sourceId),
      'MATERIAL_SOURCE_INVALID',
    );
    check(
      !m.firstHandConfirmation || m.firstHandConfirmation.materialVersion === m.version,
      'CONFIRMATION_VERSION_INVALID',
    );
    check(
      !m.firstHandConfirmation ||
        sources.find((s) => s.id === m.sourceId)?.nature === 'user_provided',
      'CONFIRMATION_INVALID',
    );
    check(
      !m.coverage || m.coverage.endSeconds >= m.coverage.startSeconds,
      'MATERIAL_COVERAGE_INVALID',
    );
  }
  if (c.authorization.mode === 'initial') {
    check(c.previousResult === null && c.supplementScope === null, 'INITIAL_HISTORY_FORBIDDEN');
  } else {
    check(c.previousResult && c.supplementScope, 'SUPPLEMENT_HISTORY_REQUIRED');
    const old = validateResearchResult(c.previousResult);
    check(
      old.execution.taskId === c.execution.taskId &&
        old.execution.attemptId === c.execution.attemptId,
      'HISTORY_SCOPE_INVALID',
    );
    check(sameProject(old.selectedProject, c.selectedProject), 'HISTORY_PROJECT_INVALID');
    check(old.authorizationId !== c.authorization.id, 'SUPPLEMENT_AUTHORIZATION_REQUIRED');
    const scope = c.supplementScope;
    check(unique(scope.questionIds), 'SUPPLEMENT_SCOPE_INVALID');
    check(
      c.request.questions.every((q) => scope.questionIds.includes(q.id)) &&
        scope.questionIds.every((id) => c.request.questions.some((q) => q.id === id)),
      'SUPPLEMENT_OUT_OF_SCOPE',
    );
    for (const q of c.request.questions) {
      const previous = old.request.questions.find((p) => p.id === q.id);
      check(
        !previous ||
          (previous.question === q.question &&
            !(previous.severity === 'core' && q.severity !== 'core')),
        'QUESTION_DOWNGRADED',
      );
    }
  }
  return c;
}

/** Accept only host-registered originals. No model report or interpretation is returned. */
export function validateResearchResult(
  value: unknown,
  context?: ResearchContext,
): ResearchAcceptedResult {
  const parsed = ResearchAcceptedResultSchema.safeParse(value);
  check(parsed.success, 'RESULT_INVALID');
  const r = parsed.data;
  validateRepositoryMaterials(r);
  check(
    r.parentResultId !== r.id &&
      (r.version === 1 ? r.parentResultId === null : r.parentResultId !== null),
    'RESULT_VERSION_INVALID',
  );
  const ids = [
    r.id,
    ...r.sources.map((s) => s.id),
    ...r.materials.map((m) => m.id),
    ...r.request.questions.map((q) => q.id),
    ...r.toolAttempts.map((a) => a.id),
  ];
  check(unique(ids), 'ID_DUPLICATE');
  const known = new Set(ids);
  const sources = new Map(r.sources.map((s) => [s.id, s]));
  const materials = new Map(r.materials.map((m) => [m.id, m]));
  for (const m of r.materials) {
    check(sources.has(m.sourceId), 'MATERIAL_SOURCE_INVALID');
    check(
      !m.coverage || m.coverage.endSeconds >= m.coverage.startSeconds,
      'MATERIAL_COVERAGE_INVALID',
    );
    check(
      !m.firstHandConfirmation ||
        (sources.get(m.sourceId)?.nature === 'user_provided' &&
          m.firstHandConfirmation.materialVersion === m.version),
      'CONFIRMATION_INVALID',
    );
    check(
      m.kind !== 'pasted_text' || sources.get(m.sourceId)?.nature === 'user_provided',
      'PASTED_SOURCE_INVALID',
    );
    check(
      unique(m.assetIds) &&
        unique(m.framePositions.map((f) => f.frameAssetId)) &&
        unique(m.segments.map((s) => s.id)),
      'MATERIAL_LOCATION_DUPLICATE',
    );
    if (m.kind === 'frames') {
      check(
        m.coverage &&
          m.framePositions.length === m.assetIds.length &&
          m.framePositions.every(
            (f) =>
              m.assetIds.includes(f.frameAssetId) &&
              f.timeSeconds >= m.coverage!.startSeconds &&
              f.timeSeconds <= m.coverage!.endSeconds,
          ),
        'FRAME_POSITIONS_INVALID',
      );
    } else check(m.framePositions.length === 0, 'FRAME_POSITIONS_INVALID');
    if (m.kind === 'transcript' || m.kind === 'subtitles') {
      check(
        m.coverage &&
          m.segments.every(
            (s) =>
              s.startSeconds >= m.coverage!.startSeconds &&
              s.endSeconds >= s.startSeconds &&
              s.endSeconds <= m.coverage!.endSeconds,
          ),
        'SEGMENT_LOCATION_INVALID',
      );
    } else check(m.segments.length === 0, 'SEGMENT_LOCATION_INVALID');
  }

  for (const warning of r.warnings)
    check(
      warning.relatedRefs.every((id) => known.has(id)),
      'WARNING_REFERENCE_INVALID',
    );
  for (const a of r.toolAttempts) {
    check(a.sourceId === null || sources.has(a.sourceId), 'TOOL_SOURCE_INVALID');
    check(Date.parse(a.finishedAt) >= Date.parse(a.startedAt), 'TOOL_TIME_INVALID');
    check(
      a.status !== 'failed' ||
        (a.errorCode !== null && r.warnings.some((w) => w.relatedRefs.includes(a.id))),
      'TOOL_FAILURE_WARNING_REQUIRED',
    );
  }
  const originals = r.materials.filter((m) =>
    [
      'repository_file',
      'webpage_text',
      'pasted_text',
      'subtitles',
      'transcript',
      'frames',
    ].includes(m.kind),
  );
  check(
    r.status !== 'completed' ||
      (originals.length > 0 &&
        originals.every(
          (m) =>
            !m.truncated &&
            ((m.content !== null && /\S/.test(m.content)) ||
              m.segments.length > 0 ||
              m.framePositions.length > 0),
        ) &&
        r.toolAttempts.every((a) => a.status !== 'failed')),
    'COLLECTION_STATUS_INVALID',
  );
  if (context) {
    const c = validateResearchContext(context);
    check(same(r.execution, c.execution), 'RESULT_SCOPE_INVALID');
    check(
      r.authorizationId === c.authorization.id && sameProject(r.selectedProject, c.selectedProject),
      'RESULT_AUTHORIZATION_INVALID',
    );
    check(same(r.request, c.request), 'RESULT_REQUEST_INVALID');
    check(
      r.metadata.toolPolicyVersion === c.runtimeContext.toolPolicyVersion &&
        r.metadata.configVersion === c.runtimeContext.configVersion &&
        same(
          r.metadata.skills,
          c.runtimeContext.skills.map(({ name, version }) => ({ name, version })),
        ),
      'RESULT_POLICY_INVALID',
    );
    for (const site of c.runtimeContext.requiredSearchSites)
      check(
        r.status !== 'completed' ||
          r.toolAttempts.some(
            (a) => a.site === site && a.toolName === 'WebSearch' && a.query !== null,
          ),
        'REQUIRED_SEARCH_MISSING',
      );
    for (const source of c.referenceMaterials.sources)
      check(same(sources.get(source.id), source), 'INPUT_SOURCE_CHANGED');
    for (const material of c.referenceMaterials.materials)
      check(same(materials.get(material.id), material), 'INPUT_MATERIAL_CHANGED');
    const old = c.previousResult;
    check(
      r.parentResultId === (old?.id ?? null) && r.version === (old ? old.version + 1 : 1),
      'RESULT_VERSION_INVALID',
    );
    if (old) {
      for (const source of old.sources)
        check(same(sources.get(source.id), source), 'HISTORY_SOURCE_LOST');
      for (const material of old.materials)
        check(same(materials.get(material.id), material), 'HISTORY_MATERIAL_LOST');
    }
  }
  return r;
}
