import { z } from 'zod';
import { ExecutionRefSchema, SelectedProjectSchema, ResearchSourceSchema } from './research.js';
import {
  ResearchClaimSchema,
  ResearchEvidenceSchema,
  ResearchGapSchema,
  type ResearchExtractionResult,
} from './research-extraction.js';
import {
  RepositoryProjectMetadataSchema,
  HandoffPositioningSchema,
  HandoffHighlightSchema,
} from './repository-analysis.js';
import { validateResearchExtractionResult } from './research-extraction-validation.js';
import type { SupervisorContentBriefSchema, SupervisorContext } from './supervisor.js';

export const RESEARCH_GAP_GENERATION_INSTRUCTION =
  '根据已交接的项目证据补充解释、合理推断或说明适用条件，并自然融入正文；不要添加缺口清单或逐条标注内部缺口。无法从现有证据合理推断的细节，改用有依据的概括或省略；不得编造或将推断当成已验证事实。';

export function researchContentClaimIds(report: ResearchExtractionResult): string[] {
  const handoff = report.extraction.repositoryAnalysis?.contentHandoff;
  if (!handoff) return report.extraction.claims.map((claim) => claim.id);
  return [
    ...new Set([
      ...handoff.keyTakeaways.flatMap((item) => item.claimIds),
      ...handoff.reusableIdeas.flatMap((item) => item.claimIds),
      ...(handoff.positioning?.claimIds ?? []),
      ...(handoff.highlights ?? []).flatMap((item) => item.claimIds),
    ]),
  ];
}

export function hasResearchContentSource(report: ResearchExtractionResult): boolean {
  const manualSource = report.warnings.find((warning) => warning.code === 'MANUAL_README')
    ?.relatedRefs[0];
  const repository = report.selectedProject.repositoryUrl.replace(/\/$/, '');
  return report.materials.some(
    (material) =>
      !material.truncated &&
      !!material.content?.trim() &&
      ((material.kind === 'repository_file' && !!report.extraction.repositoryAnalysis) ||
        (material.kind === 'pasted_text' && material.sourceId === manualSource) ||
        (material.kind === 'webpage_text' &&
          report.sources.some(
            (source) =>
              source.id === material.sourceId &&
              source.nature === 'primary' &&
              source.url &&
              (source.url.replace(/\/$/, '') === repository ||
                new URL(source.url).pathname.startsWith(new URL(repository).pathname + '/')),
          ))),
  );
}

export function gapsForAutomaticContentHandoff(
  report: ResearchExtractionResult,
  context: SupervisorContext,
) {
  return context.sourceMode &&
    !context.researchContext.acceptedResultIds.includes(report.id) &&
    report.extraction.gaps.length &&
    hasResearchContentSource(report) &&
    researchContentClaimIds(report).length
    ? report.extraction.gaps
    : [];
}

const text = z.string().min(1).regex(/\S/);
const item = z.strictObject({ text, claimIds: z.array(text).min(1) });

/** Self-contained writing input. Originals and the full research report stay in storage. */
export const ContentHandoffSchema = z.strictObject({
  schemaVersion: z.literal('1.0'),
  researchResultId: text,
  researchExecution: ExecutionRefSchema,
  selectedProject: SelectedProjectSchema,
  projectMetadata: RepositoryProjectMetadataSchema,
  audience: text,
  positioning: HandoffPositioningSchema.nullable(),
  highlights: z.array(HandoffHighlightSchema).max(3),
  keyTakeaways: z.array(item),
  reusableIdeas: z.array(item),
  claims: z.array(ResearchClaimSchema.omit({ questionIds: true })),
  evidence: z.array(ResearchEvidenceSchema),
  sources: z.array(ResearchSourceSchema),
  gaps: z.array(ResearchGapSchema.omit({ questionIds: true, sectionIds: true })),
  doNotClaim: z.array(text),
  limitations: z.array(text),
});
export type ContentHandoff = z.infer<typeof ContentHandoffSchema>;

/** Resolve references on the host; never send materials, tools, budgets or whole analyses. */
export function buildContentHandoff(
  value: ResearchExtractionResult,
  brief: z.infer<typeof SupervisorContentBriefSchema>,
): ContentHandoff {
  const report = validateResearchExtractionResult(value);
  const extraction = report.extraction;
  const analysis = extraction.repositoryAnalysis;
  const original = analysis?.contentHandoff;
  const usable = new Set(brief.usableClaimIds);
  const claims = new Map(extraction.claims.map((c) => [c.id, c]));
  if (usable.size !== brief.usableClaimIds.length || [...usable].some((id) => !claims.has(id)))
    throw new Error('BRIEF_CLAIMS_INVALID');
  const permitted = new Set(researchContentClaimIds(report));
  if ([...usable].some((id) => !permitted.has(id))) throw new Error('REPOSITORY_HANDOFF_REQUIRED');
  const selected = new Set<string>();
  const visit = (id: string) => {
    if (selected.has(id)) return;
    selected.add(id);
    for (const premise of claims.get(id)!.premiseClaimIds) visit(premise);
  };
  for (const id of usable) visit(id);
  const selectedClaims = extraction.claims.filter((c) => selected.has(c.id));
  const evidenceIds = new Set(
    selectedClaims.flatMap((c) => [...c.evidenceIds, ...c.refutingEvidenceIds]),
  );
  const evidence = extraction.evidence.filter((e) => evidenceIds.has(e.id));
  const sourceIds = new Set(evidence.map((e) => e.sourceId));
  const fits = (i: { claimIds: string[] }) => i.claimIds.every((id) => usable.has(id));
  const fallback = [...usable].map((id) => ({ text: claims.get(id)!.statement, claimIds: [id] }));
  return ContentHandoffSchema.parse({
    schemaVersion: '1.0',
    researchResultId: report.id,
    researchExecution: report.execution,
    selectedProject: report.selectedProject,
    projectMetadata: analysis?.snapshot.projectMetadata ?? {
      stars: null,
      primaryLanguage: null,
      sourceUrl: null,
      capturedAt: null,
      missingReason: '研究资料未提供可核实的 Star 数和主要语言；不得猜测。',
    },
    audience:
      original?.audience ?? analysis?.summary.target_users ?? '对该项目应用场景感兴趣的开发者',
    positioning: original?.positioning && fits(original.positioning) ? original.positioning : null,
    highlights: (original?.highlights ?? []).filter(fits),
    keyTakeaways: original ? original.keyTakeaways.filter(fits) : fallback,
    reusableIdeas: (original?.reusableIdeas ?? []).filter(fits),
    claims: selectedClaims.map(({ questionIds, ...c }) => {
      void questionIds;
      return c;
    }),
    evidence,
    sources: report.sources.filter((s) => sourceIds.has(s.id)),
    gaps: extraction.gaps.map(({ questionIds, sectionIds, ...g }) => {
      void questionIds;
      void sectionIds;
      return g;
    }),
    doNotClaim: [
      ...new Set([
        ...(original?.doNotClaim ?? []),
        ...(analysis?.unknowns ?? []),
        ...brief.exclusions.map((e) => e.omittedClaim),
      ]),
    ],
    limitations: [
      ...new Set([
        ...(analysis?.limitations ?? []),
        ...(extraction.technicalAnalysis?.chunks.flatMap((c) =>
          c.unknowns.map((u) => `${u.question}：${u.impact}`),
        ) ?? []),
        ...extraction.warnings.map((w) => w.message),
      ]),
    ],
  });
}
