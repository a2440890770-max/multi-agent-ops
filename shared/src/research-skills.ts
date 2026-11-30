/** Keep backend authorization and Agent role snapshots on the same version convention. */
export const researchRolePromptVersion = (contentSha256: string) =>
  `research-v10:sha256:${contentSha256}`;
export const researchSourcePromptVersion = (rolePromptVersion: string) =>
  `${rolePromptVersion}:sources-v3`;

/** Fixed package resources; callers supply file contents, never a model-supplied path. */
export const RESEARCH_PROCESSING_SKILL_FILES = {
  'github-repository-analyzer': [
    'SKILL.md',
    'references/analysis-playbook.md',
    'references/reading-budget.md',
    'references/report-schema.md',
    'references/security-and-limits.md',
    'references/integration.md',
    'assets/report.example.json',
    'assets/report-template.md',
    'scripts/repo-scan.mjs',
    'scripts/reading-budget.mjs',
    'scripts/validate-report.mjs',
    'scripts/render-report.mjs',
    'scripts/lib/common.mjs',
    'scripts/lib/github-metadata.mjs',
  ],
  'video-content-extraction': ['SKILL.md'],
} as const;
export type ResearchProcessingSkillName = keyof typeof RESEARCH_PROCESSING_SKILL_FILES;
export const RESEARCH_PRODUCTION_MEDIA_TOOLS = [
  'mcp__research_media__fetch_video',
  'mcp__research_media__extract_audio',
  'mcp__research_media__transcribe_audio',
] as const;

/** Browser-safe assembly shared by backend authorization and Agent preloading. */
export function assembleResearchProcessingSkill(
  name: ResearchProcessingSkillName,
  files: Record<string, string>,
) {
  const ordered = RESEARCH_PROCESSING_SKILL_FILES[name].map((path) => {
    const content = files[path]?.replace(/\r\n/g, '\n');
    if (!content?.trim()) throw new Error(`Research Skill ${name} 缺少资源 ${path}。`);
    return [path, content] as const;
  });
  const document = ordered[0]![1];
  const match = /^---\n([\s\S]*?)\n---\n/.exec(document);
  const unquote = (value: string) => value.trim().replace(/^(['"])(.*)\1$/, '$2');
  const declared = unquote(/^name:\s*(.+)$/m.exec(match?.[1] ?? '')?.[1] ?? '');
  const version = unquote(/^ {2}version:\s*(.+)$/m.exec(match?.[1] ?? '')?.[1] ?? '');
  if (!match || declared !== name || !version || !document.slice(match[0].length).trim())
    throw new Error(`Research Skill ${name} 的名称、版本或正文无效。`);
  return {
    metadata: { name, version, requiredSections: [] as { id: string; title: string }[] },
    instructions: [
      document.slice(match[0].length).trim(),
      ...ordered
        .filter(([path]) => path.startsWith('references/'))
        .map(
          ([path, content]) => `\n<skill-reference path="${path}">\n${content}\n</skill-reference>`,
        ),
    ].join('\n'),
    // Includes scripts even though the Research child has no shell execution permission.
    fingerprintInput: JSON.stringify(ordered),
  };
}
