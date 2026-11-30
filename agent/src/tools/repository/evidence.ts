import type {
  RepositoryReport,
  RepositoryAnalysis,
  ResearchAcceptedResult,
} from '@multi-agent-ops/shared';
import { RepositoryReportError, type RepositoryReportIssue } from './diagnostics.js';

type Entry = RepositoryReport['findings'][number]['evidence'][number];
type Material = ResearchAcceptedResult['materials'][number];
type Answer = { findingIndexes: number[]; gap: string | null };

export function isRepositoryCodePath(path: string): boolean {
  return (
    !/\.(md|mdx|rst|txt)$/i.test(path) &&
    !/^(README|CHANGELOG|LICENSE)(\.|$)/i.test(path.split('/').at(-1)!)
  );
}

export function repositoryHasOnlyResearchGaps(
  report: RepositoryReport,
  answers: Answer[],
): boolean {
  return (
    report.findings.every((finding) => finding.status === 'unknown') &&
    answers.length > 0 &&
    answers.every((answer) => !answer.findingIndexes.length && Boolean(answer.gap?.trim()))
  );
}

/** Cover a citation with real registered windows; leave every excerpt attached to its original. */
export function repositoryEvidenceWindows(
  entry: Entry,
  snapshot: RepositoryAnalysis['snapshot'],
  materials: Material[],
  sources: ResearchAcceptedResult['sources'],
  field: string,
): { material: Material; start: number; end: number }[] {
  if (
    entry.commit !== snapshot.commit ||
    entry.line_end < entry.line_start ||
    entry.line_end - entry.line_start >= 300
  )
    throw new RepositoryReportError(
      field,
      'evidence_range',
      '证据 commit 或行号范围不符合仓库快照。',
    );
  const windows = materials.filter(
    (m) =>
      m.kind === 'repository_file' &&
      m.repositoryLocation?.commit === entry.commit &&
      m.repositoryLocation.repositoryUrl === snapshot.repositoryUrl &&
      m.repositoryLocation.path === entry.path &&
      m.content &&
      sources.some((s) => s.id === m.sourceId),
  );
  const result: { material: Material; start: number; end: number }[] = [];
  let cursor = entry.line_start;
  while (cursor <= entry.line_end) {
    const material = windows
      .filter(
        (m) => m.repositoryLocation!.lineStart <= cursor && m.repositoryLocation!.lineEnd >= cursor,
      )
      .sort(
        (a, b) =>
          b.repositoryLocation!.lineEnd - a.repositoryLocation!.lineEnd || a.id.localeCompare(b.id),
      )[0];
    if (!material?.repositoryLocation) {
      const next = windows.reduce((end, w) => {
        const start = w.repositoryLocation!.lineStart;
        return start > cursor ? Math.min(end, start - 1) : end;
      }, entry.line_end);
      const read = { path: entry.path, start: cursor, end: next };
      const message = `引用 ${entry.path}:${cursor}-${next} 包含未读取的行（Unread evidence）。`;
      throw new RepositoryReportError(field, 'unread_evidence', message, [
        { path: field, code: 'unread_evidence', message, read },
      ]);
    }
    const end = Math.min(material.repositoryLocation.lineEnd, entry.line_end);
    result.push({ material, start: cursor, end });
    cursor = end + 1;
  }
  return result;
}

/** Report all independent errors together so a repair can preserve valid siblings. */
export function repositoryReportIssues(
  report: RepositoryReport,
  snapshot: RepositoryAnalysis['snapshot'],
  materials: Material[],
  sources: ResearchAcceptedResult['sources'],
  answers: Answer[] = [],
): RepositoryReportIssue[] {
  const issues: RepositoryReportIssue[] = [];
  const add = (path: string, code: string, message: string, read?: RepositoryReportIssue['read']) =>
    issues.push({ path, code, message: message.slice(0, 512), ...(read ? { read } : {}) });
  const checkEvidence = (entries: Entry[], field: string) => {
    for (const [index, entry] of entries.entries()) {
      const path = `${field}.${index}`;
      try {
        repositoryEvidenceWindows(entry, snapshot, materials, sources, path);
      } catch (error) {
        if (!(error instanceof RepositoryReportError)) throw error;
        add(path, error.code, error.message, error.relatedIssues?.[0]?.read);
      }
    }
  };
  report.findings.forEach((finding, index) => {
    if (finding.status === 'unknown') return;
    const base = `report.findings.${index}`;
    checkEvidence(finding.evidence, base + '.evidence');
    if (!finding.evidence.length)
      add(base + '.evidence', 'evidence_required', '结论必须引用实际读取的证据。');
    if (finding.status === 'inferred' && !finding.rationale.trim())
      add(base + '.rationale', 'rationale_required', '推断结论必须说明推理依据。');
    if (
      finding.status === 'verified' &&
      !finding.evidence.some((e) => isRepositoryCodePath(e.path))
    )
      add(
        base + '.status',
        'verification_status',
        '文档声明不能提升为源码验证（verified claim requires code/config/test evidence）。',
      );
    if (
      finding.status === 'claimed' &&
      !finding.evidence.some((e) => !isRepositoryCodePath(e.path))
    )
      add(
        base + '.status',
        'verification_status',
        'claimed 需要项目文档声明证据；请按实际证据修正验证状态。',
      );
  });
  report.tech_stack.forEach((tech, index) => {
    const field = `report.tech_stack.${index}.evidence`;
    checkEvidence(tech.evidence, field);
  });
  report.architecture.modules.forEach((module, index) =>
    checkEvidence(module.evidence, `report.architecture.modules.${index}.evidence`),
  );
  const handoff = report.content_handoff;
  for (const key of ['key_takeaways', 'reusable_ideas'] as const)
    handoff[key].forEach((text, index) => {
      if (!report.findings.some((f) => f.claim === text && f.status !== 'unknown'))
        add(
          `report.content_handoff.${key}.${index}`,
          'handoff_claim',
          '交接要点必须精确引用已有结论，不得增加未关联的陈述。',
        );
    });
  const checkIndexes = (indexes: number[], path: string) => {
    if (
      indexes.some(
        (index) => !report.findings[index] || report.findings[index]!.status === 'unknown',
      )
    )
      add(path, 'handoff_reference', '交接引用必须指向已有且非 unknown 的结论。');
  };
  if (handoff.positioning)
    checkIndexes(
      handoff.positioning.finding_indexes,
      'report.content_handoff.positioning.finding_indexes',
    );
  handoff.highlights.forEach((highlight, index) =>
    checkIndexes(
      highlight.finding_indexes,
      `report.content_handoff.highlights.${index}.finding_indexes`,
    ),
  );
  if (
    !handoff.key_takeaways.length &&
    !handoff.positioning &&
    !handoff.highlights.length &&
    !repositoryHasOnlyResearchGaps(report, answers)
  )
    add(
      'report.content_handoff',
      'handoff_required',
      '请将已有非 unknown 结论的 claim 原文选入 key_takeaways，或提供有证据支持的 positioning/highlights。仅当 findings 全部为 unknown 且每个 answers 项均无结论引用并填写 gap 时，允许空交接。',
    );
  return issues;
}
