import type { ResearchAcceptedResult } from './research.js';
import type { ResearchExtractionResult } from './research-extraction.js';

export class RepositoryContractError extends Error {
  constructor(readonly code: string) {
    super(`Repository contract: ${code}`);
  }
}

const check: (condition: unknown, code: string) => asserts condition = (condition, code) => {
  if (!condition) throw new RepositoryContractError(code);
};
export const isImplementationPath = (path: string) =>
  !/\.(md|mdx|rst|txt)$/i.test(path) &&
  !/^(README|CHANGELOG|LICENSE)(\.|$)/i.test(path.split('/').at(-1)!);
export function validateRepositoryMaterials(
  result: Pick<ResearchAcceptedResult, 'materials' | 'sources' | 'selectedProject'>,
) {
  for (const material of result.materials) {
    if (material.kind !== 'repository_file') {
      check(!material.repositoryLocation, 'LOCATION_ON_NON_REPOSITORY_MATERIAL');
      continue;
    }
    const loc = material.repositoryLocation;
    const source = result.sources.find((s) => s.id === material.sourceId);
    check(
      loc &&
        loc.repositoryUrl === result.selectedProject.repositoryUrl.replace(/\/$/, '') &&
        loc.lineEnd >= loc.lineStart &&
        loc.lineEnd - loc.lineStart < 300 &&
        material.content !== null &&
        material.content.split('\n').length === loc.lineEnd - loc.lineStart + 1 &&
        !material.truncated &&
        material.firstHandConfirmation === null &&
        source?.nature === 'primary' &&
        source.url ===
          `${loc.repositoryUrl}/blob/${loc.commit}/${loc.path.split('/').map(encodeURIComponent).join('/')}`,
      'SOURCE_LOCATION_INVALID',
    );
  }
}
export function validateRepositoryAnalysis(result: ResearchExtractionResult) {
  const extraction = result.extraction,
    analysis = extraction.repositoryAnalysis;
  if (!analysis) return;
  check(
    analysis.snapshot.repositoryUrl === result.selectedProject.repositoryUrl.replace(/\/$/, ''),
    'SNAPSHOT_SCOPE_INVALID',
  );
  const claims = new Map(extraction.claims.map((c) => [c.id, c]));
  const evidence = new Map(extraction.evidence.map((e) => [e.id, e]));
  const materials = new Map(result.materials.map((m) => [m.id, m]));
  for (const id of analysis.findingClaimIds) {
    const c = claims.get(id);
    check(c?.verificationStatus && c.verificationStatus !== 'unknown', 'FINDING_STATUS_REQUIRED');
    check(
      c.evidenceIds.every((id) => evidence.has(id)),
      'FINDING_EVIDENCE_INVALID',
    );
    if (c.verificationStatus === 'verified')
      check(
        c.kind === 'fact' &&
          c.evidenceIds.some((id) => {
            const e = evidence.get(id)!;
            return (
              e.locator.kind === 'repository' &&
              e.locator.commit === analysis.snapshot.commit &&
              isImplementationPath(e.locator.path) &&
              materials.get(e.materialId)?.kind === 'repository_file'
            );
          }),
        'VERIFIED_IMPLEMENTATION_REQUIRED',
      );
    if (c.verificationStatus === 'claimed')
      check(
        c.evidenceIds.some((id) => {
          const e = evidence.get(id)!;
          return e.locator.kind === 'repository' && !isImplementationPath(e.locator.path);
        }),
        'CLAIMED_DOCUMENTATION_REQUIRED',
      );
    if (c.verificationStatus === 'inferred')
      check(c.kind === 'inference' && c.rationale?.trim(), 'INFERENCE_RATIONALE_REQUIRED');
  }
  for (const item of [...analysis.techStack, ...analysis.architecture.modules])
    check(
      item.evidenceIds.every((id) => evidence.has(id)),
      'ARCHITECTURE_EVIDENCE_INVALID',
    );
  for (const item of [
    ...analysis.contentHandoff.keyTakeaways,
    ...analysis.contentHandoff.reusableIdeas,
    ...(analysis.contentHandoff.positioning ? [analysis.contentHandoff.positioning] : []),
    ...(analysis.contentHandoff.highlights ?? []),
  ])
    check(
      item.claimIds.every(
        (id) =>
          claims.has(id) &&
          claims.get(id)!.evidenceIds.length > 0 &&
          claims.get(id)!.verificationStatus !== 'unknown',
      ),
      'HANDOFF_REFERENCE_INVALID',
    );
}
