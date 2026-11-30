import {
  RepositorySearchCheckpointSchema,
  repositoryWindowCovered,
  type RepositoryProgressSnapshot,
  type RepositoryResearchSummary,
  type RepositoryResumeTarget,
  type RepositorySearchCheckpoint,
} from '@multi-agent-ops/shared';
import type { FieldEvidencePlan } from './field-coverage.js';

type Field = RepositoryProgressSnapshot['fields'][number];
type Caps = { lines: number; tokens: number };
type Remaining = { lines?: number | null; tokens?: number | null };
const dimensions = ['lines', 'tokens'] as const;
const terminal = (field: Field) => ['answered', 'not_found'].includes(field.status);
const searchKey = (query: string, path?: string) => JSON.stringify([query, path ?? null]);
const sameWindow = (left: RepositoryResumeTarget, right: RepositoryResumeTarget) =>
  left.path === right.path && left.start === right.start && left.end === right.end;
const rate = (numerator: number, denominator: number) =>
  denominator ? numerator / denominator : null;

export class RepositoryResearchProgress {
  private readonly fields: Field[];
  private readonly searches = new Map<string, RepositorySearchCheckpoint>();
  private readonly windows: RepositoryResumeTarget[] = [];
  private readonly reserves = new Map<string, Caps>();
  private readonly core = new Set<string>();
  readonly metrics: RepositoryProgressSnapshot['metrics'];

  constructor(
    private readonly plan: FieldEvidencePlan[],
    caps: Caps,
  ) {
    this.fields = plan.slice(0, 128).map((field, index) => ({
      key: field.questionId ? `question.${index}` : field.path,
      status: 'pending',
      lines: 0,
      tokens: 0,
      newLines: 0,
      windows: [],
    }));
    const weights = this.fields.map((_, index) =>
      plan[index]!.priority === 'core' ? 3 : plan[index]!.rule.sources.length ? 1 : 0,
    );
    const total = weights.reduce<number>((sum, weight) => sum + weight, 0) || 1;
    this.fields.forEach(({ key }, index) => {
      if (plan[index]!.priority === 'core') this.core.add(key);
      const cumulative = weights
        .slice(0, index + 1)
        .reduce<number>((sum, weight) => sum + weight, 0);
      const previous = cumulative - weights[index]!;
      this.reserves.set(key, {
        lines:
          Math.ceil((caps.lines * cumulative) / total) - Math.ceil((caps.lines * previous) / total),
        tokens:
          Math.ceil((caps.tokens * cumulative) / total) -
          Math.ceil((caps.tokens * previous) / total),
      });
    });
    this.metrics = {
      readRequests: 0,
      repeatedReads: 0,
      followupReads: 0,
      productiveFollowupReads: 0,
      restoredWindows: 0,
      schemaRejections: 0,
      repairs: 0,
      successfulRepairs: 0,
      fieldLimitRejections: 0,
      requiredSections: plan.filter((field) => field.required && !field.questionId).length,
      schemaPassedSections: 0,
      questions: plan.filter((field) => field.questionId).length,
      answeredQuestions: 0,
      delivery: 'running',
      budgetStop: null,
    };
  }

  /**
   * 只恢复已经通过 sha256 校验的窗口所对应的字段状态。
   * 典型场景：上次只恢复了部分文件，不应把未恢复文件支撑的字段标记为已完成。
   */
  restore(
    progress: RepositoryProgressSnapshot,
    restoredWindows: ReadonlyArray<RepositoryResumeTarget> = [],
    allWindowsRestored = false,
  ) {
    for (const field of this.fields) {
      const saved = progress.fields.find(({ key }) => key === field.key);
      if (!saved) continue;
      const savedWindows = saved.windows ?? [];
      const covered = savedWindows.filter((window) =>
        repositoryWindowCovered(window, restoredWindows),
      );
      const restored = savedWindows.length
        ? covered.length === savedWindows.length
        : allWindowsRestored;
      if (restored) {
        field.status = saved.status;
        field.lines = saved.lines;
        field.tokens = saved.tokens;
        field.newLines = saved.newLines;
        field.windows = savedWindows;
      } else {
        const coveredLines = covered.reduce(
          (sum, window) => sum + Math.max(0, window.end - window.start + 1),
          0,
        );
        field.status = covered.length ? 'collecting' : 'pending';
        field.lines = Math.min(saved.lines, coveredLines);
        field.tokens = saved.lines
          ? Math.min(saved.tokens, Math.ceil((saved.tokens * field.lines) / saved.lines))
          : 0;
        field.newLines = 0;
        field.windows = covered;
      }
    }
    for (const search of progress.searches)
      this.searches.set(searchKey(search.query, search.path), search);
  }

  snapshot(): RepositoryProgressSnapshot {
    return {
      fields: this.fields.map((field) => ({ ...field, windows: [...field.windows] })),
      searches: [...this.searches.values()].slice(-40),
      metrics: { ...this.metrics },
      summary: this.summary(),
    };
  }

  summary(): RepositoryResearchSummary {
    return {
      followupSuccessRate: rate(this.metrics.productiveFollowupReads, this.metrics.followupReads),
      repeatedReadRate: rate(this.metrics.repeatedReads, this.metrics.readRequests),
      fieldCoverage: rate(this.fields.filter(terminal).length, this.fields.length),
      questionAnswerRate: rate(this.metrics.answeredQuestions, this.metrics.questions),
      repairSuccessRate: rate(this.metrics.successfulRepairs, this.metrics.repairs),
      schemaPassRate: rate(this.metrics.schemaPassedSections, this.metrics.requiredSections),
    };
  }

  allowance(remaining: Remaining, key?: string, includeTerminal = false) {
    const eligible = this.fields.filter(
      (field) =>
        (includeTerminal || !terminal(field)) &&
        dimensions.some((dimension) => this.reserves.get(field.key)![dimension] > 0),
    );
    const requested = key === undefined ? undefined : eligible.find((field) => field.key === key);
    if (key !== undefined && !requested) return null;
    const base = (field: Field, dimension: keyof Caps) =>
      Math.max(0, this.reserves.get(field.key)![dimension] - field[dimension]);
    const isCore = (field: Field) => this.core.has(field.key);
    const productive = (field: Field) => field.newLines / Math.max(1, field.tokens);
    const ranked = [...eligible].sort(
      (left, right) =>
        Number(right.key.startsWith('question.')) - Number(left.key.startsWith('question.')) ||
        Number(isCore(right)) - Number(isCore(left)) ||
        productive(right) - productive(left) ||
        base(right, 'tokens') - base(left, 'tokens'),
    );
    const field =
      requested ??
      ranked.find((entry) => base(entry, 'lines') && base(entry, 'tokens')) ??
      ranked[0];
    if (!field) return null;
    const available = (dimension: keyof Caps) => Math.max(0, remaining[dimension] ?? 0);

    // === 改动4: 核心字段优先保留 60% 预算，非核心字段最多使用 10% ===
    const isRequestedCore = isCore(field);
    const coreReserve = (dimension: keyof Caps) => Math.ceil(available(dimension) * 0.6);
    const nonCoreLimit = (dimension: keyof Caps) =>
      Math.min(Math.ceil(available(dimension) * 0.1), dimension === 'lines' ? 500 : 3000);

    // 核心字段先使用自己的预留额度；未分配的 60% 余量只在核心字段之间平分，
    // 非核心字段不能借用，且总额受 10% 上限约束。
    const borrowers = eligible.filter(isCore);
    const share = (dimension: keyof Caps) => {
      const totalBase = eligible.reduce((sum, entry) => sum + base(entry, dimension), 0);
      return borrowers.length
        ? Math.floor(Math.max(0, coreReserve(dimension) - totalBase) / borrowers.length)
        : 0;
    };

    const quota = (dimension: keyof Caps) => {
      if (isRequestedCore) return Math.max(0, base(field, dimension) + share(dimension));
      return Math.max(0, Math.min(base(field, dimension), nonCoreLimit(dimension)));
    };

    return { key: field.key, lines: quota('lines'), tokens: quota('tokens') };
  }

  budgets(remaining: Remaining) {
    return this.fields.map((field, index) => ({
      ...field,
      path: this.plan[index]!.path,
      questionId: this.plan[index]!.questionId,
      priority: this.plan[index]!.priority,
      remaining: this.allowance(remaining, field.key),
    }));
  }

  charge(key: string | undefined, lines: number, tokens: number, newLines = 0) {
    const field = this.fields.find((entry) => entry.key === key);
    if (!field) return;
    field.lines += lines;
    field.tokens += tokens;
    field.newLines += newLines;
    if (field.status === 'pending') field.status = 'collecting';
  }

  noteWindow(window: RepositoryResumeTarget, restored = false, key?: string) {
    let fresh = 0;
    for (let line = window.start; line <= window.end; line++) {
      if (
        !this.windows.some(
          (prior) => prior.path === window.path && prior.start <= line && prior.end >= line,
        )
      )
        fresh++;
    }
    this.windows.push(window);
    if (restored) this.metrics.restoredWindows++;
    if (key) {
      const field = this.fields.find((entry) => entry.key === key);
      if (field && !field.windows.some((prior) => sameWindow(prior, window)))
        field.windows = [...field.windows, window].slice(-24);
    }
    return fresh;
  }

  alreadyRead(window: RepositoryResumeTarget) {
    return repositoryWindowCovered(window, this.windows);
  }
  unreadPart(window: RepositoryResumeTarget): RepositoryResumeTarget | undefined {
    let start: number | undefined;
    let end = window.end;
    for (let line = window.start; line <= window.end; line++) {
      const read = this.windows.some(
        (prior) => prior.path === window.path && prior.start <= line && prior.end >= line,
      );
      if (!read) start ??= line;
      else if (start !== undefined) {
        end = line - 1;
        break;
      }
    }
    return start === undefined ? undefined : { ...window, start, end };
  }

  savedSearch(query: string, path?: string) {
    return this.searches.get(searchKey(query, path));
  }

  observeSearch(query: string, path: string | undefined, output: string) {
    const line = output.split('\n', 2)[1];
    if (!line?.startsWith('# coverage: ')) return;
    const coverage = JSON.parse(line.slice('# coverage: '.length));
    const prior = this.savedSearch(query, path);
    const parsed = RepositorySearchCheckpointSchema.safeParse({
      query,
      ...(path ? { path } : {}),
      cursor: coverage.nextCursor,
      complete: coverage.complete,
      skipped: coverage.skippedTotal,
      skippedPaths: [
        ...new Set([
          ...(prior?.skippedPaths ?? []),
          ...(Array.isArray(coverage.skippedFiles)
            ? coverage.skippedFiles.flatMap((file: { path?: string }) =>
                file.path ? [file.path] : [],
              )
            : []),
        ]),
      ].slice(-40),
    });
    if (parsed.success) {
      const key = searchKey(query, path);
      this.searches.delete(key);
      this.searches.set(key, parsed.data);
      while (this.searches.size > 40) this.searches.delete(this.searches.keys().next().value!);
    }
  }

  observeDraft(
    answers: ReadonlyArray<{
      questionId: string;
      findingIndexes: number[];
      gap: string | null;
      gapAvailability: string;
    }>,
    outcome?: 'complete' | 'partial',
  ) {
    this.metrics.schemaPassedSections = this.metrics.requiredSections;
    this.metrics.answeredQuestions = 0;
    this.fields.forEach((field, index) => {
      const questionId = this.plan[index]!.questionId;
      if (!questionId) {
        field.status = 'answered';
        return;
      }
      const answer = answers.find((item) => item.questionId === questionId);
      field.status =
        answer && !answer.gap && answer.findingIndexes.length
          ? 'answered'
          : answer?.gapAvailability === 'not_in_repository'
            ? 'not_found'
            : 'unresolved';
      if (field.status === 'answered') this.metrics.answeredQuestions++;
    });
    if (outcome) this.metrics.delivery = outcome;
  }
}
