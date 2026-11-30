import { z } from 'zod';
import type { ResearchAcceptedResult } from '@multi-agent-ops/shared';
import { RepositoryReportError } from './diagnostics.js';

type Materials = ResearchAcceptedResult['materials'];
const reference = z.strictObject({
  evidence_id: z.string(),
  line_start: z.int().positive().optional(),
  line_end: z.int().positive().optional(),
});

export function resolveRepositoryReportInput(value: unknown, materials: Materials): unknown {
  const object = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  const report = object(object(value)?.report);
  if (!report) return value;
  const groups = [
    [report.findings, 'report.findings'],
    [report.tech_stack, 'report.tech_stack'],
    [object(report.architecture)?.modules, 'report.architecture.modules'],
  ] as const;
  for (const [group, field] of groups) {
    if (!Array.isArray(group)) continue;
    for (const [index, item] of group.entries()) {
      const entry = object(item);
      if (!entry || !Array.isArray(entry.evidence)) continue;
      entry.evidence = entry.evidence.map((citation: unknown, citationIndex: number) => {
        const raw = object(citation);
        if (!raw || !Object.hasOwn(raw, 'evidence_id')) return citation;
        const parsed = reference.safeParse(raw);
        const location =
          parsed.success &&
          materials.find((m) => m.kind === 'repository_file' && m.id === parsed.data.evidence_id)
            ?.repositoryLocation;
        const start = parsed.data?.line_start ?? (location ? location.lineStart : 0);
        const end = parsed.data?.line_end ?? (location ? location.lineEnd : 0);
        if (!location || start < location.lineStart || end > location.lineEnd || end < start)
          throw new RepositoryReportError(
            `${field}.${index}.evidence.${citationIndex}`,
            'invalid_evidence_id',
            '证据 ID 或行号不属于已登记窗口，请使用 repository_read 已返回的 ID 和范围。',
          );
        return { path: location.path, commit: location.commit, line_start: start, line_end: end };
      });
    }
  }
  const handoff = object(report.content_handoff);
  if (handoff && Array.isArray(report.findings)) {
    const findings = report.findings;
    for (const key of ['key_takeaways', 'reusable_ideas']) {
      const entries = handoff[key];
      if (!Array.isArray(entries)) continue;
      handoff[key] = entries.map((item: unknown) =>
        typeof item === 'number' && Number.isInteger(item)
          ? (object(findings[item])?.claim ?? item)
          : item,
      );
    }
  }
  return value;
}
