import { createHash } from 'node:crypto';
import type { JSONSchema } from 'zod/v4/core';
import {
  RepositoryPathSchema,
  isImplementationPath,
  type RepositoryAnalysis,
  type RepositoryReport,
  type ResearchAcceptedResult,
  type ResearchRequest,
} from '@multi-agent-ops/shared';
import { RepositoryReportError, type RepositoryReportIssue } from './diagnostics.js';
import { repositoryEvidenceWindows } from './evidence.js';

type JsonSchema = JSONSchema.JSONSchema;
type Snapshot = RepositoryAnalysis['snapshot'];
type Records = Pick<ResearchAcceptedResult, 'materials' | 'sources'>;
type Answer = {
  questionId: string;
  findingIndexes: number[];
  gap: string | null;
  gapAvailability: 'actionable' | 'not_in_repository';
};
type Draft = { report: RepositoryReport; answers: Answer[] };
type SourceKind = 'docs' | 'manifest' | 'entry' | 'implementation' | 'tests' | 'config';
type Rule = {
  purpose: string;
  sources: readonly SourceKind[];
  minimum: string;
  ifUnknown: string;
};

const rules: Record<string, Rule> = {
  summary: {
    purpose: '项目用途、用户及输入输出',
    sources: ['docs', 'entry'],
    minimum: '用已取证的代表性结论约束概述，区分文档声明和实现事实。',
    ifUnknown: '将不能确认的用途或受众标入 unknowns；核心问题未解时记录 gap。',
  },
  tech_stack: {
    purpose: '实际依赖、实现语言与运行时',
    sources: ['manifest', 'config', 'entry'],
    minimum: '每条已知技术项至少有一处已登记引用；verified 必须有非文档证据。',
    ifUnknown: '使用 unknown 或只保留有证据的技术项，并说明取证限制。',
  },
  architecture: {
    purpose: '入口、关键模块与代表性调用路径',
    sources: ['entry', 'implementation', 'config'],
    minimum: '每个断言的模块至少引用一处已登记实现或配置；不要把目录图当证据。',
    ifUnknown: '不列无法确认的模块；缺少关键路径时在 answers 保留 gap。',
  },
  findings: {
    purpose: '支撑研究答案的可核对结论',
    sources: ['implementation', 'entry', 'docs', 'tests'],
    minimum: '每条非 unknown 结论至少有一处已登记引用，并满足相应验证状态的证据要求。',
    ifUnknown: '使用 unknown，不引用它作为答案或交接结论；说明仍缺什么。',
  },
  strengths: {
    purpose: '有证据支持的工程优点',
    sources: ['implementation', 'tests'],
    minimum: '只总结已证实的 finding；不要把设计意图写成实测优点。',
    ifUnknown: '没有足够依据时可留空，并说明未评估的范围。',
  },
  risks: {
    purpose: '有依据的失败路径、约束与风险',
    sources: ['tests', 'config', 'implementation'],
    minimum: '基于具体实现、失败路径或配置；没有执行测试不代表不存在风险。',
    ifUnknown: '没有可靠依据时可留空，并在 unknowns/limitations 说明未评估范围。',
  },
  unknowns: {
    purpose: '尚无法确定的事实和原因',
    sources: [],
    minimum: '只描述未解决项，不能作为正向结论。',
    ifUnknown: '没有独立未知项时允许空数组，问题级缺口仍保留在 answers。',
  },
  content_handoff: {
    purpose: '下游可用的证实结论',
    sources: [],
    minimum: '只引用已通过证据校验的 findings，不追加新的事实。',
    ifUnknown: '全部结论未知且全部问题明确有缺口时，允许空交接。',
  },
  limitations: {
    purpose: '未读范围、跳过项、预算及静态分析边界',
    sources: [],
    minimum: '依据宿主预算、索引覆盖范围和取证结果说明边界。',
    ifUnknown: '无法枚举时说明覆盖限制，不宣称已检查全部文件。',
  },
};
const hostField: Rule = {
  purpose: '报告结构或宿主快照标识',
  sources: [],
  minimum: '按 Schema 填写；仓库标识必须匹配宿主快照。',
  ifUnknown: '仅在 Schema 明确允许时使用空值。',
};

function sourceKinds(path: string): SourceKind[] {
  const name = path.split('/').at(-1)!;
  const kinds: SourceKind[] = [isImplementationPath(path) ? 'implementation' : 'docs'];
  if (/^(index|main|app|server|cli|mod|lib|__main__)(\.|$)/i.test(name)) kinds.push('entry');
  if (
    /^(package\.json|(?:pnpm-lock|docker-compose|compose)\.ya?ml|yarn\.lock|package-lock\.json|pyproject\.toml|requirements.*\.txt|cargo\.(toml|lock)|go\.(mod|sum)|pom\.xml|build\.gradle.*|gemfile|composer\.json)$/i.test(
      name,
    )
  )
    kinds.push('manifest');
  if (/config|^dockerfile|\.(toml|ya?ml|ini)$/i.test(name)) kinds.push('config');
  if (/(^|\/)(test|tests|__tests__|spec)(\/|$)|\.(spec|test)\./i.test(path)) kinds.push('tests');
  return kinds;
}

type Section = { key: string; path: string; required: boolean; questionId?: string };
export type FieldEvidencePlan = Section & {
  shape: Pick<JsonSchema, 'type' | 'required' | 'minItems' | 'maxItems' | 'minLength'>;
  rule: Rule;
  candidatePaths: string[];
  priority: 'core' | 'standard';
};

export function planFieldEvidence(
  schema: JsonSchema,
  questions: readonly ResearchRequest['questions'][number][],
  index: readonly unknown[],
): FieldEvidencePlan[] {
  const paths = [
    ...new Set(
      index.flatMap((entry) => {
        const path = RepositoryPathSchema.safeParse(
          entry && typeof entry === 'object' && 'path' in entry ? entry.path : entry,
        );
        return path.success ? [path.data] : [];
      }),
    ),
  ].map((path) => ({ path, kinds: sourceKinds(path) }));
  const candidatesFor = (kinds: readonly SourceKind[], focus = '') => {
    const terms = new Set(focus.toLowerCase().match(/[a-z][a-z0-9_-]{2,}/g) ?? []);
    return paths
      .map(({ path, kinds: fileKinds }, indexOrder) => ({
        path,
        rank: kinds.findIndex((kind) => fileKinds.includes(kind)),
        indexOrder,
        matches: path
          .toLowerCase()
          .split(/[/.]/)
          .filter((part) => terms.has(part)).length,
      }))
      .filter(({ rank }) => rank >= 0)
      .sort(
        (left, right) =>
          right.matches - left.matches ||
          left.rank - right.rank ||
          left.indexOrder - right.indexOrder,
      )
      .slice(0, 6)
      .map(({ path }) => path);
  };
  const report = schema.properties?.report;
  const answers = schema.properties?.answers;
  if (typeof report !== 'object' || typeof answers !== 'object')
    throw new Error('Repository report and answers schemas are missing');
  const answer = answers.items;
  if (!answer || typeof answer !== 'object' || Array.isArray(answer))
    throw new Error('Repository answer item schema is missing');
  const shape = ({ type, required, minItems, maxItems, minLength }: JsonSchema) => ({
    ...(type !== undefined ? { type } : {}),
    ...(required !== undefined ? { required } : {}),
    ...(minItems !== undefined ? { minItems } : {}),
    ...(maxItems !== undefined ? { maxItems } : {}),
    ...(minLength !== undefined ? { minLength } : {}),
  });
  const fields = Object.entries(report.properties ?? {}).flatMap(([key, field]) => {
    if (typeof field !== 'object') return [];
    const rule = Object.hasOwn(rules, key) ? rules[key]! : hostField;
    return [
      {
        key,
        path: `report.${key}`,
        required: report.required?.includes(key) ?? false,
        shape: shape(field),
        rule,
        candidatePaths: candidatesFor(rule.sources),
        priority: 'standard' as const,
      },
    ];
  });
  return [
    ...questions.map((question) => ({
      key: question.id,
      path: 'answers',
      questionId: question.id,
      required: schema.required?.includes('answers') ?? false,
      shape: shape(answer),
      rule: {
        purpose: question.question,
        sources: ['entry', 'implementation', 'docs'] as const,
        minimum: '引用回答该问题的已取证 finding；有一处引用不代表已完整回答。',
        ifUnknown: '填写具体 gap、已尝试的定位和 gapAvailability。',
      },
      candidatePaths: candidatesFor(['entry', 'implementation', 'docs'], question.question),
      priority: question.severity === 'core' ? ('core' as const) : ('standard' as const),
    })),
    ...fields,
  ].sort((left, right) => Number(right.priority === 'core') - Number(left.priority === 'core'));
}

export function fieldSupportIssues(report: RepositoryReport): RepositoryReportIssue[] {
  return [
    ...report.tech_stack.flatMap((item, index) =>
      item.confidence !== 'unknown' &&
      (!item.evidence.length ||
        (item.confidence === 'verified' &&
          !item.evidence.some(({ path }) => sourceKinds(path).some((kind) => kind !== 'docs'))))
        ? [
            {
              path: `report.tech_stack.${index}.evidence`,
              code: 'evidence_insufficient',
              message: '技术项需要已登记证据；verified 需要 manifest、配置或实现，而不只是文档。',
            },
          ]
        : [],
    ),
    ...report.architecture.modules.flatMap((item, index) =>
      item.evidence.some(({ path }) => isImplementationPath(path))
        ? []
        : [
            {
              path: `report.architecture.modules.${index}.evidence`,
              code: 'evidence_insufficient',
              message: '模块职责需要已登记的实现或配置。补读取证或撤回该模块。',
            },
          ],
    ),
  ];
}

type Status =
  | 'pending'
  | 'collecting'
  | 'recorded'
  | 'citation_checked'
  | 'insufficient'
  | 'not_found'
  | 'not_applicable'
  | 'budget_blocked';
type Window = {
  materialId: string;
  path: string;
  start: number;
  end: number;
  commit: string;
  sha256: string;
};
type FieldResult = {
  status: Status;
  materialIds: string[];
  missing?: string;
  availability?: Answer['gapAvailability'];
};

export class FieldCoverageTracker {
  private readonly windows = new Map<string, Window>();
  private readonly findings = new Map<string, FieldResult>();

  constructor(
    readonly plan: FieldEvidencePlan[],
    private readonly snapshot: Snapshot,
  ) {}

  observeRead(material: Records['materials'][number]) {
    const location = material.repositoryLocation;
    if (
      material.kind !== 'repository_file' ||
      !location ||
      material.content === null ||
      location.commit !== this.snapshot.commit ||
      location.repositoryUrl !== this.snapshot.repositoryUrl ||
      this.windows.has(material.id)
    )
      return;
    this.windows.set(material.id, {
      materialId: material.id,
      path: location.path,
      start: location.lineStart,
      end: location.lineEnd,
      commit: location.commit,
      sha256: createHash('sha256').update(material.content).digest('hex'),
    });
  }

  noteStructureIssues(issues: readonly RepositoryReportIssue[]) {
    for (const issue of issues) {
      if (issue.code !== 'missing_field' && issue.code !== 'report_schema_invalid') continue;
      for (const field of this.plan) {
        if (
          issue.path === field.path ||
          issue.path.startsWith(field.path + '.') ||
          field.path.startsWith(issue.path + '.')
        )
          this.findings.set(field.path + (field.questionId ?? ''), {
            status: 'insufficient',
            materialIds: [],
            missing: `${issue.path}：${issue.message}`,
          });
      }
    }
  }

  assess(
    draft: Draft,
    records: Records,
    issues: readonly RepositoryReportIssue[],
    budgetBlocked: boolean,
  ) {
    this.findings.clear();
    const { report } = draft;
    const hasIssue = (path: string) =>
      issues.some((issue) => issue.path === path || issue.path.startsWith(path + '.'));
    const evidenceIds = (entries: RepositoryReport['findings'][number]['evidence']) =>
      entries.flatMap((entry) => {
        try {
          return repositoryEvidenceWindows(
            entry,
            this.snapshot,
            records.materials,
            records.sources,
            'coverage',
          ).map(({ material }) => material.id);
        } catch (error) {
          if (!(error instanceof RepositoryReportError)) throw error;
          return [];
        }
      });
    const citations = report.findings.map((finding, index) =>
      finding.status === 'unknown' || hasIssue(`report.findings.${index}`)
        ? []
        : evidenceIds(finding.evidence),
    );
    const linkedBySection: Record<string, string[]> = {
      findings: citations.flat(),
      tech_stack: evidenceIds(
        report.tech_stack
          .filter((item) => item.confidence !== 'unknown')
          .flatMap((item) => item.evidence),
      ),
      architecture: evidenceIds(report.architecture.modules.flatMap((item) => item.evidence)),
      content_handoff: [
        ...[
          ...report.content_handoff.key_takeaways,
          ...report.content_handoff.reusable_ideas,
        ].flatMap(
          (text) =>
            citations[
              report.findings.findIndex(
                (finding) => finding.claim === text && finding.status !== 'unknown',
              )
            ] ?? [],
        ),
        ...[
          ...(report.content_handoff.positioning?.finding_indexes ?? []),
          ...report.content_handoff.highlights.flatMap((item) => item.finding_indexes),
        ].flatMap((index) => citations[index] ?? []),
      ],
    };
    for (const field of this.plan) {
      const answer = field.questionId
        ? draft.answers.find((item) => item.questionId === field.questionId)
        : undefined;
      const ids = answer
        ? answer.findingIndexes.flatMap((index) => citations[index] ?? [])
        : field.questionId
          ? []
          : (linkedBySection[field.key] ?? []);
      let status: Status;
      let missing: string | undefined;
      if (field.questionId) {
        missing = answer?.gap ?? (!ids.length ? '未引用通过校验的结论。' : undefined);
        status = !missing
          ? 'citation_checked'
          : answer?.gapAvailability === 'not_in_repository'
            ? 'not_found'
            : budgetBlocked
              ? 'budget_blocked'
              : 'insufficient';
      } else if (hasIssue(field.path)) {
        status = 'insufficient';
        missing = issues.find(
          (issue) => issue.path === field.path || issue.path.startsWith(field.path + '.'),
        )?.message;
      } else if (ids.length) {
        status = 'citation_checked';
      } else if (
        report.findings.every((finding) => finding.status === 'unknown') &&
        field.key === 'content_handoff'
      ) {
        status = 'not_applicable';
      } else if (field.rule.sources.length || field.key === 'content_handoff') {
        status = 'insufficient';
        missing = '本字段没有可核对的直接证据关联。';
      } else {
        status = 'recorded';
      }
      this.findings.set(field.path + (field.questionId ?? ''), {
        status,
        materialIds: [...new Set(ids)],
        ...(missing ? { missing } : {}),
        ...(answer?.gap ? { availability: answer.gapAvailability } : {}),
      });
    }
  }

  state(stopped = false) {
    const windows = [...this.windows.values()];
    const seen = new Set(windows.map((window) => window.path));
    return this.plan.map(({ path, questionId, priority, required, candidatePaths, rule }) => {
      const collected = windows
        .filter((window) => sourceKinds(window.path).some((kind) => rule.sources.includes(kind)))
        .slice(-6);
      const result = this.findings.get(path + (questionId ?? '')) ?? {
        status: collected.length ? ('collecting' as const) : ('pending' as const),
        materialIds: [],
      };
      const canContinue =
        !stopped &&
        !['citation_checked', 'recorded', 'not_applicable', 'not_found', 'budget_blocked'].includes(
          result.status,
        );
      return {
        path,
        questionId,
        priority,
        required,
        ...result,
        canContinue,
        collectedMaterialIds: collected.map((window) => window.materialId),
        nextPaths: canContinue ? candidatePaths.filter((file) => !seen.has(file)).slice(0, 3) : [],
      };
    });
  }

  diagnostics(stopped = false) {
    return { fields: this.state(stopped), windows: [...this.windows.values()] };
  }
}
