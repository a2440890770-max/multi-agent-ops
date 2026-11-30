import { validateRepositoryAnalysis } from './repository-validation.js';
import {
  ResearchExtractionResultSchema,
  type ResearchExtractionResult,
} from './research-extraction.js';
import { validateResearchResult, ResearchContractError } from './research-validation.js';
const check: (condition: unknown, code: string) => asserts condition = (condition, code) => {
  if (!condition) throw new ResearchContractError(code);
};
const unique = (ids: string[]) => new Set(ids).size === ids.length;
/**
 * The host supplies sources/materials/toolAttempts from its real registry, never from model prose.
 * These checks establish traceability, not the semantic truth of a model's interpretation.
 */
export function validateResearchExtractionResult(value: unknown): ResearchExtractionResult {
  const parsed = ResearchExtractionResultSchema.safeParse(value);
  check(parsed.success, 'RESULT_INVALID');
  const r = parsed.data;
  const { extraction: _extraction, ...collection } = r;
  void _extraction;
  validateResearchResult(collection);
  check(
    r.parentResultId !== r.id &&
      (r.version === 1 ? r.parentResultId === null : r.parentResultId !== null),
    'RESULT_VERSION_INVALID',
  );
  const extraction = r.extraction;
  const allIds = [
    r.id,
    ...r.sources.map((s) => s.id),
    ...r.materials.map((m) => m.id),
    ...extraction.questions.map((q) => q.id),
    ...extraction.claims.map((c) => c.id),
    ...extraction.evidence.map((e) => e.id),
    ...extraction.gaps.map((g) => g.id),
    ...extraction.sections.map((s) => s.id),
    ...extraction.conflicts.map((c) => c.id),
    ...r.toolAttempts.map((a) => a.id),
  ];
  check(unique(allIds), 'ID_DUPLICATE');
  const known = new Set(allIds);
  const sources = new Map(r.sources.map((s) => [s.id, s]));
  const materials = new Map(r.materials.map((m) => [m.id, m]));
  const evidence = new Map(extraction.evidence.map((e) => [e.id, e]));
  const claims = new Map(extraction.claims.map((c) => [c.id, c]));
  const questions = new Map(extraction.questions.map((q) => [q.id, q]));
  const gaps = new Map(extraction.gaps.map((g) => [g.id, g]));
  const sections = new Map(extraction.sections.map((s) => [s.id, s]));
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
  for (const e of extraction.evidence) {
    const material = materials.get(e.materialId);
    check(
      material && material.sourceId === e.sourceId && sources.has(e.sourceId),
      'EVIDENCE_SOURCE_INVALID',
    );
    const locator = e.locator;
    check(material.kind !== 'sdk_processed', 'PROCESSED_RESULT_NOT_ORIGINAL');
    if (locator.kind === 'repository') {
      const location = material.repositoryLocation;
      check(
        material.kind === 'repository_file' &&
          location &&
          material.content !== null &&
          locator.repositoryUrl === location.repositoryUrl &&
          locator.commit === location.commit &&
          locator.path === location.path &&
          locator.lineStart >= location.lineStart &&
          locator.lineEnd <= location.lineEnd &&
          locator.lineStart <= locator.lineEnd &&
          material.content
            .split('\n')
            .slice(locator.lineStart - location.lineStart, locator.lineEnd - location.lineStart + 1)
            .join('\n') === e.excerpt,
        'REPOSITORY_EVIDENCE_INVALID',
      );
    } else if (locator.kind === 'text') {
      check(
        ['webpage_text', 'pasted_text', 'search_snippet'].includes(material.kind),
        'TEXT_MATERIAL_INVALID',
      );
      check(
        material.content !== null &&
          locator.startOffset < locator.endOffset &&
          locator.endOffset <= material.content.length,
        'TEXT_LOCATION_INVALID',
      );
      check(
        material.content.slice(locator.startOffset, locator.endOffset) === e.excerpt,
        'EXCERPT_INVALID',
      );
    } else {
      check(material.coverage, 'VIDEO_COVERAGE_REQUIRED');
      const start = locator.kind === 'video' ? locator.startSeconds : locator.timeSeconds;
      const end = locator.kind === 'video' ? locator.endSeconds : locator.timeSeconds;
      check(
        start >= material.coverage.startSeconds &&
          end >= start &&
          end <= material.coverage.endSeconds,
        'VIDEO_LOCATION_INVALID',
      );
      if (locator.kind === 'frame')
        check(
          material.kind === 'frames' &&
            material.framePositions.some(
              (f) =>
                f.frameAssetId === locator.frameAssetId && f.timeSeconds === locator.timeSeconds,
            ),
          'FRAME_REFERENCE_INVALID',
        );
      else check(['subtitles', 'transcript'].includes(material.kind), 'VIDEO_MATERIAL_INVALID');
      if (locator.kind === 'video') {
        const selected = material.segments.filter(
          (s) => s.startSeconds >= start && s.endSeconds <= end,
        );
        check(
          selected.length > 0 &&
            selected.some((s) => s.startSeconds === start) &&
            selected.some((s) => s.endSeconds === end),
          'SEGMENT_LOCATION_INVALID',
        );
        check(
          selected
            .map((s) => s.text)
            .join('\n')
            .includes(e.excerpt),
          'EXCERPT_INVALID',
        );
      }
    }
  }
  for (const c of extraction.claims) {
    check(
      unique(c.evidenceIds) &&
        unique(c.refutingEvidenceIds) &&
        unique(c.premiseClaimIds) &&
        unique(c.questionIds),
      'CLAIM_REFERENCE_DUPLICATE',
    );
    check(
      [...c.evidenceIds, ...c.refutingEvidenceIds].every((id) => evidence.has(id)) &&
        c.premiseClaimIds.every((id) => claims.has(id)) &&
        c.questionIds.every((id) => questions.has(id)),
      'CLAIM_REFERENCE_INVALID',
    );
    check(
      c.evidenceIds.every((id) => !c.refutingEvidenceIds.includes(id)),
      'EVIDENCE_RELATION_INVALID',
    );
    check(
      c.evidenceIds.length > 0 || (c.kind === 'inference' && c.premiseClaimIds.length > 0),
      'CLAIM_EVIDENCE_REQUIRED',
    );
    if (c.kind === 'third_party_opinion')
      check(c.attribution !== null && c.limitations.length > 0, 'ATTRIBUTION_REQUIRED');
    if (c.kind === 'inference') check(c.limitations.length > 0, 'INFERENCE_LIMITATION_REQUIRED');
    if (c.kind === 'fact') {
      check(
        c.evidenceIds.every((id) => {
          const e = evidence.get(id)!;
          return (
            sources.get(e.sourceId)?.nature !== 'user_provided' ||
            materials.get(e.materialId)?.firstHandConfirmation
          );
        }),
        'UNCONFIRMED_USER_FACT',
      );
      if (c.questionIds.some((id) => questions.get(id)?.severity === 'core')) {
        check(
          c.evidenceIds.some((id) => {
            const e = evidence.get(id)!;
            const material = materials.get(e.materialId)!;
            return (
              e.directness === 'direct' &&
              material.kind !== 'search_snippet' &&
              ((sources.get(e.sourceId)?.nature === 'primary' &&
                sources.get(e.sourceId)?.url !== null) ||
                material.firstHandConfirmation)
            );
          }),
          'CORE_PRIMARY_EVIDENCE_REQUIRED',
        );
      }
    }
    if (
      c.evidenceIds.some(
        (id) => sources.get(evidence.get(id)!.sourceId)?.nature === 'user_provided',
      )
    ) {
      check(c.limitations.includes('用户提供，未经外部独立核验'), 'USER_MATERIAL_LABEL_REQUIRED');
    }
  }
  const technical = extraction.technicalAnalysis;
  if (technical) {
    check(
      unique(technical.chunks.map((chunk) => `${chunk.materialId}:${chunk.startOffset}`)),
      'TECHNICAL_CHUNK_DUPLICATE',
    );
    for (const chunk of technical.chunks) {
      const material = materials.get(chunk.materialId);
      check(
        material &&
          ['webpage_text', 'pasted_text'].includes(material.kind) &&
          material.content !== null &&
          chunk.startOffset % 11000 === 0 &&
          chunk.endOffset === Math.min(material.content.length, chunk.startOffset + 12000) &&
          chunk.startOffset < chunk.endOffset,
        'TECHNICAL_CHUNK_INVALID',
      );
      const refs = [
        ...Object.values(chunk.overview).filter((ref) => ref !== null),
        ...chunk.workflow,
        ...chunk.mechanisms,
        ...chunk.tradeoffs,
        ...chunk.useCases,
        ...chunk.observations,
      ];
      check(refs.length > 0 && unique(refs), 'TECHNICAL_CLAIMS_INVALID');
      for (const ref of refs) {
        const claim = claims.get(ref);
        check(claim && claim.evidenceIds.length > 0, 'TECHNICAL_CLAIM_INVALID');
        check(
          claim.evidenceIds.every((id) => {
            const e = evidence.get(id);
            return (
              e &&
              e.materialId === chunk.materialId &&
              e.locator.kind === 'text' &&
              e.locator.startOffset >= chunk.startOffset &&
              e.locator.endOffset <= chunk.endOffset
            );
          }),
          'TECHNICAL_EVIDENCE_INVALID',
        );
      }
    }
  }
  const visited = new Set<string>();
  const active = new Set<string>();
  const visit = (id: string) => {
    check(!active.has(id), 'PREMISE_CYCLE');
    if (visited.has(id)) return;
    active.add(id);
    for (const premise of claims.get(id)!.premiseClaimIds) visit(premise);
    active.delete(id);
    visited.add(id);
  };
  for (const id of claims.keys()) visit(id);
  for (const q of extraction.questions) {
    check(unique(q.claimIds) && unique(q.gapIds), 'QUESTION_REFERENCE_DUPLICATE');
    check(
      q.claimIds.every((id) => claims.get(id)?.questionIds.includes(q.id)) &&
        q.gapIds.every((id) => gaps.get(id)?.questionIds.includes(q.id)),
      'QUESTION_REFERENCE_INVALID',
    );
    check(
      q.status === 'answered'
        ? q.claimIds.length > 0 && q.gapIds.length === 0
        : q.gapIds.length > 0,
      'QUESTION_COVERAGE_INVALID',
    );
  }
  for (const s of extraction.sections) {
    check(
      unique(s.claimIds) &&
        unique(s.gapIds) &&
        s.claimIds.every((id) => claims.has(id)) &&
        s.gapIds.every((id) => gaps.get(id)?.sectionIds.includes(s.id)),
      'SECTION_REFERENCE_INVALID',
    );
    check(
      s.status === 'supported'
        ? s.claimIds.length > 0 && s.gapIds.length === 0
        : s.claimIds.length === 0 && s.gapIds.length > 0,
      'SECTION_COVERAGE_INVALID',
    );
  }
  for (const g of extraction.gaps) {
    check(
      g.questionIds.length + g.sectionIds.length > 0 &&
        unique(g.questionIds) &&
        unique(g.sectionIds),
      'GAP_REFERENCE_REQUIRED',
    );
    check(
      g.questionIds.every((id) => questions.get(id)?.gapIds.includes(g.id)) &&
        g.sectionIds.every((id) => sections.get(id)?.gapIds.includes(g.id)),
      'GAP_REFERENCE_INVALID',
    );
    check(
      !g.questionIds.some((id) => questions.get(id)?.severity === 'core') ||
        g.severity === 'core' ||
        g.availability !== 'actionable',
      'CORE_GAP_DOWNGRADED',
    );
  }
  for (const c of extraction.conflicts) {
    check(
      c.evidenceIds.every((id) => evidence.has(id)),
      'CONFLICT_REFERENCE_INVALID',
    );
    check(
      c.resolution !== null || (c.gapId !== null && gaps.has(c.gapId)),
      'CONFLICT_GAP_REQUIRED',
    );
    check(c.gapId === null || gaps.has(c.gapId), 'CONFLICT_GAP_INVALID');
  }
  for (const angle of extraction.suggestedAngles)
    check(
      angle.claimIds.every((id) => claims.has(id)),
      'ANGLE_REFERENCE_INVALID',
    );
  for (const warning of extraction.warnings)
    check(
      warning.relatedRefs.every((id) => known.has(id)),
      'WARNING_REFERENCE_INVALID',
    );
  for (const a of r.toolAttempts) {
    check(a.sourceId === null || sources.has(a.sourceId), 'TOOL_SOURCE_INVALID');
    check(Date.parse(a.finishedAt) >= Date.parse(a.startedAt), 'TOOL_TIME_INVALID');
    check(
      a.status !== 'failed' ||
        (a.errorCode !== null && extraction.warnings.some((w) => w.relatedRefs.includes(a.id))),
      'TOOL_FAILURE_WARNING_REQUIRED',
    );
  }
  const incomplete =
    extraction.gaps.length > 0 ||
    extraction.questions.some((q) => q.status !== 'answered') ||
    extraction.sections.some((s) => s.status !== 'supported');
  check(extraction.status === (incomplete ? 'partial' : 'completed'), 'EXTRACTION_STATUS_INVALID');
  validateRepositoryAnalysis(r);
  return r;
}
