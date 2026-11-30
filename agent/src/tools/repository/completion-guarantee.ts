/**
 * Phase 3: 强制完成机制
 * 替代现有的被动型检查，主动保证完成度
 *
 * 核心改进：
 * 1. 核心问题守护 - 拒绝过早提交
 * 2. 预算保护 - 为核心问题锁定60%预算
 * 3. 进度强制推进 - 在关键点检查完成度
 * 4. 升级路径 - 多次尝试找证据，5次后才放弃
 * 5. 仓库类型感知 - 根据仓库类型动态调整问题要求
 */

import type {
  RepositoryIntelligence,
  EscalationPath,
  RepositoryClassification,
} from './intelligent-scanner.js';
import type { RepositoryReportDecision } from './analysis.js';

// ============= 完成度结构 =============

export interface CompletionRequirement {
  questionId: string;
  question: string;
  severity: 'core' | 'secondary';
  minimumEvidenceRequired: EvidenceRequirement[];
  gapAvailability: 'actionable' | 'not_in_repository';
}

export interface EvidenceRequirement {
  type: 'code' | 'type_definition' | 'test' | 'config' | 'documentation';
  targetSymbol?: string;
  targetFile?: string;
  verified: boolean;
}

export interface CompletionStatus {
  total: number;
  completed: number;
  partial: number;
  incomplete: number;
  coreCompletionRate: number; // 核心问题完成率
  canSubmit: boolean; // 是否允许提交
  reasons: string[]; // 不能提交的原因
}

export interface ReportValidation {
  status: 'approved' | 'rejected' | 'retry_required';
  issues: ValidationIssue[];
  nextSteps?: string[];
  budget?: BudgetStatus;
}

export interface ValidationIssue {
  questionId: string;
  code: string;
  message: string;
  escalationPath?: string;
}

export interface BudgetStatus {
  total: number;
  used: number;
  remaining: number;
  coreReserve: number;
  emergencyPool: number;
  coreUsed: number;
  coreRemaining: number;
}

// ============= 强制完成系统 =============

export class CompletionGuaranteeSystem {
  private intelligence: RepositoryIntelligence;
  private requirements: Map<string, CompletionRequirement>;
  private budget: CompletionBudgetGuardian;
  private attempts: Map<string, number> = new Map();
  private maxRetries = 5;
  private classification: RepositoryClassification;

  constructor(
    intelligence: RepositoryIntelligence,
    questions: Array<{ id: string; question: string; severity: 'core' | 'secondary' }>,
    totalBudget: number,
    classification: RepositoryClassification,
  ) {
    this.intelligence = intelligence;
    this.classification = classification;

    // 根据仓库分类调整问题严重性
    const adjustedQuestions = this.adjustQuestionSeverity(questions, classification);

    this.requirements = this.buildRequirements(adjustedQuestions);
    this.budget = new CompletionBudgetGuardian(totalBudget, adjustedQuestions);
  }

  /**
   * 验证报告并决定是否允许提交
   * 这是整个系统的关键守门人
   */
  async validateReport(
    draft: RepositoryReportDecision,
    coreEvidence: Map<string, string>,
    readingBudget: { exhausted: boolean; stopReason: string | undefined },
  ): Promise<ReportValidation> {
    console.log('[CompletionGuarantee] Starting report validation...');

    const issues: ValidationIssue[] = [];

    // Step 1: 检查所有核心问题是否有证据
    for (const [qId, req] of this.requirements.entries()) {
      if (req.severity !== 'core') continue;

      const answer = draft.answers.find((a) => a.questionId === qId);
      if (!answer) {
        issues.push({
          questionId: qId,
          code: 'missing_answer',
          message: `核心问题 ${qId} 未在报告中出现`,
        });
        continue;
      }

      // 检查是否有足够的证据
      const hasEvidence =
        answer.findingIndexes.length > 0 ||
        draft.report.findings.some(
          (f, idx) => answer.findingIndexes.includes(idx) && f.status !== 'unknown',
        );

      if (!hasEvidence && !answer.gap) {
        issues.push({
          questionId: qId,
          code: 'no_evidence',
          message: `核心问题 ${qId} 无证据且未标记缺口`,
        });
      }

      // 如果缺口标记为actionable但预算还有，拒绝提交
      if (answer.gap && answer.gapAvailability === 'actionable' && !readingBudget.exhausted) {
        const attemptCount = (this.attempts.get(qId) ?? 0) + 1;
        this.attempts.set(qId, attemptCount);

        if (attemptCount < this.maxRetries) {
          issues.push({
            questionId: qId,
            code: 'continue_research',
            message: `核心问题 ${qId} 仍有可补齐的缺口，预算充足，不允许现在提交（第${attemptCount}/${this.maxRetries}次尝试）`,
          });
        } else {
          // 5次后放弃
          console.log(
            `[CompletionGuarantee] Core question ${qId} attempted ${attemptCount} times, accepting`,
          );
        }
      }
    }

    // Step 2: 检查预算保护
    if (this.budget.coreReserveExhausted()) {
      console.warn('[CompletionGuarantee] Core reserve budget exhausted');
    }

    // Step 3: 确定返回状态
    if (issues.some((i) => i.code === 'continue_research')) {
      const escalations = issues
        .filter((i) => i.code === 'continue_research')
        .map((i) => this.planEscalation(i.questionId));

      return {
        status: 'retry_required',
        issues,
        nextSteps: escalations.map(
          (e) => `尝试读取 ${e.primaryTarget} 中的 ${e.relatedSymbols.join(', ')}`,
        ),
        budget: this.budget.getStatus(),
      };
    }

    if (issues.length > 0) {
      return {
        status: 'rejected',
        issues,
        budget: this.budget.getStatus(),
      };
    }

    console.log('[CompletionGuarantee] Report validation passed');
    return {
      status: 'approved',
      issues: [],
    };
  }

  /**
   * 检查完成度
   */
  checkCompletion(draft: RepositoryReportDecision): CompletionStatus {
    const requirements = [...this.requirements.values()];
    let completed = 0;
    let partial = 0;
    let incomplete = 0;

    for (const req of requirements) {
      const answer = draft.answers.find((a) => a.questionId === req.questionId);

      if (!answer) {
        incomplete++;
      } else if (answer.findingIndexes.length > 0) {
        if (req.severity === 'core') {
          completed++;
        } else {
          partial++;
        }
      } else if (answer.gap && answer.gapAvailability === 'not_in_repository') {
        completed++; // 已明确标记为不可得
      } else {
        incomplete++;
      }
    }

    const coreQuestions = requirements.filter((r) => r.severity === 'core');
    const coreCompleted = coreQuestions.filter((r) => {
      const answer = draft.answers.find((a) => a.questionId === r.questionId);
      return (
        (answer?.findingIndexes.length ?? 0) > 0 || answer?.gapAvailability === 'not_in_repository'
      );
    }).length;

    const coreCompletionRate = coreQuestions.length > 0 ? coreCompleted / coreQuestions.length : 0;

    const reasons: string[] = [];
    if (coreCompletionRate < 1) {
      reasons.push(`核心问题完成率仅 ${(coreCompletionRate * 100).toFixed(0)}%`);
    }

    return {
      total: requirements.length,
      completed,
      partial,
      incomplete,
      coreCompletionRate,
      canSubmit: coreCompletionRate === 1 && incomplete === 0,
      reasons,
    };
  }

  /**
   * 获取当前的尝试次数（用于强制退出逻辑）
   */
  getAttemptCount(): number {
    // 返回所有核心问题中最大的尝试次数
    const coreCounts = [...this.requirements.values()]
      .filter((r) => r.severity === 'core')
      .map((r) => this.attempts.get(r.questionId) || 0);

    return coreCounts.length > 0 ? Math.max(...coreCounts) : 0;
  }

  /**
   * 规划升级策略（当某个缺口找不到时）
   */
  private planEscalation(questionId: string): EscalationPath {
    const escalation = this.intelligence.escalationPaths.find((p) => p.questionId === questionId);
    if (escalation) {
      return escalation;
    }

    // fallback
    return {
      questionId,
      alternativeLocations: this.intelligence.budgetPlan.coreFiles,
      relatedSymbols: [],
      searchKeywords: [],
    };
  }

  /**
   * 构建完成度要求
   */
  private buildRequirements(
    questions: Array<{ id: string; question: string; severity: 'core' | 'secondary' }>,
  ): Map<string, CompletionRequirement> {
    const requirements = new Map<string, CompletionRequirement>();

    for (const q of questions) {
      const req: CompletionRequirement = {
        questionId: q.id,
        question: q.question,
        severity: q.severity,
        minimumEvidenceRequired: this.inferEvidenceRequirements(q.question),
        gapAvailability: 'actionable',
      };

      requirements.set(q.id, req);
    }

    return requirements;
  }

  /**
   * 根据仓库类型调整问题严重性
   * 核心思想：某些问题对某些仓库类型来说本来就不适用
   */
  private adjustQuestionSeverity(
    questions: Array<{ id: string; question: string; severity: 'core' | 'secondary' }>,
    classification: RepositoryClassification,
  ): Array<{ id: string; question: string; severity: 'core' | 'secondary' }> {
    return questions.map((q) => {
      const questionText = q.question;
      const type = classification.type;

      // 脚本集/配置仓库：降级"架构"相关问题
      if (type === 'scripts' || type === 'config') {
        if (
          questionText.includes('核心工作流程') ||
          questionText.includes('架构') ||
          questionText.includes('模块') ||
          questionText.includes('调用关系')
        ) {
          console.log(
            `[QuestionAdjustment] Downgrading question "${q.id}" from ${q.severity} to secondary (repo type: ${type})`,
          );
          return { ...q, severity: 'secondary' };
        }
      }

      // 文档仓库：降级所有"源码"相关问题
      if (type === 'docs') {
        if (
          questionText.includes('源码') ||
          questionText.includes('实现') ||
          questionText.includes('工程取舍')
        ) {
          console.log(
            `[QuestionAdjustment] Downgrading question "${q.id}" from ${q.severity} to secondary (repo type: ${type})`,
          );
          return { ...q, severity: 'secondary' };
        }
      }

      // 库：某些问题不适用
      if (type === 'library') {
        if (questionText.includes('输入和输出是什么')) {
          console.log(
            `[QuestionAdjustment] Downgrading question "${q.id}" from ${q.severity} to secondary (repo type: ${type})`,
          );
          return { ...q, severity: 'secondary' };
        }
      }

      // 数据仓库：降级"流程"相关问题
      if (type === 'data') {
        if (questionText.includes('工作流程') || questionText.includes('实现')) {
          console.log(
            `[QuestionAdjustment] Downgrading question "${q.id}" from ${q.severity} to secondary (repo type: ${type})`,
          );
          return { ...q, severity: 'secondary' };
        }
      }

      return q;
    });
  }

  /**
   * 推断问题需要什么类型的证据
   */
  private inferEvidenceRequirements(question: string): EvidenceRequirement[] {
    const requirements: EvidenceRequirement[] = [];

    // 简单启发式规则
    if (question.toLowerCase().includes('type') || question.includes('interface')) {
      requirements.push({ type: 'type_definition', verified: false });
    }

    if (question.toLowerCase().includes('test') || question.includes('behavior')) {
      requirements.push({ type: 'test', verified: false });
    }

    if (question.toLowerCase().includes('config') || question.includes('configure')) {
      requirements.push({ type: 'config', verified: false });
    }

    if (question.toLowerCase().includes('how') || question.includes('implement')) {
      requirements.push({ type: 'code', verified: false });
    }

    if (requirements.length === 0) {
      requirements.push({ type: 'code', verified: false });
    }

    return requirements;
  }
}

// ============= 预算守护 =============

export class CompletionBudgetGuardian {
  private total: number;
  private used = 0;
  private coreReserve: number;
  private emergencyPool: number;
  private fieldBudgets: Map<string, number> = new Map();
  private coreUsed = 0;

  constructor(total: number, questions: Array<{ id: string; severity: 'core' | 'secondary' }>) {
    this.total = total;
    this.coreReserve = total * 0.6; // 60%预留给核心问题
    this.emergencyPool = total * 0.1; // 10%应急池

    // 为每个核心问题分配预算
    const coreQuestions = questions.filter((q) => q.severity === 'core');
    const perCoreQuestion = this.coreReserve / Math.max(1, coreQuestions.length);

    for (const q of coreQuestions) {
      this.fieldBudgets.set(`core_${q.id}`, perCoreQuestion);
    }

    // 为其他字段分配
    this.fieldBudgets.set('tech_stack', (total - this.coreReserve) * 0.3);
    this.fieldBudgets.set('architecture', (total - this.coreReserve) * 0.4);
    this.fieldBudgets.set('findings', (total - this.coreReserve) * 0.3);
  }

  /**
   * 请求预算
   */
  requestBudget(field: string, amount: number): boolean {
    // 是核心问题的预算？
    if (field.startsWith('core_')) {
      const available = this.fieldBudgets.get(field) ?? 0;
      if (available >= amount) {
        this.fieldBudgets.set(field, available - amount);
        this.used += amount;
        this.coreUsed += amount;
        return true;
      }

      // 尝试从应急池借用
      if (this.emergencyPool >= amount) {
        this.emergencyPool -= amount;
        this.used += amount;
        this.coreUsed += amount;
        return true;
      }

      return false;
    }

    // 其他字段
    const available = this.fieldBudgets.get(field) ?? 0;
    if (available >= amount) {
      this.fieldBudgets.set(field, available - amount);
      this.used += amount;
      return true;
    }

    return false;
  }

  /**
   * 核心预算是否已耗尽
   */
  coreReserveExhausted(): boolean {
    const coreBudgetUsed = [...this.fieldBudgets.entries()]
      .filter(([key]) => key.startsWith('core_'))
      .reduce((sum, [, amount]) => sum + amount, 0);

    return coreBudgetUsed <= 0 && this.emergencyPool <= 0;
  }

  /**
   * 获取预算状态
   */
  getStatus(): BudgetStatus {
    return {
      total: this.total,
      used: this.used,
      remaining: this.total - this.used,
      coreReserve: this.coreReserve,
      emergencyPool: this.emergencyPool,
      coreUsed: this.coreUsed,
      coreRemaining: this.coreReserve - this.coreUsed + this.emergencyPool,
    };
  }

  get remaining(): number {
    return this.total - this.used;
  }
}

// ============= 进度强制推进 =============

export class ProgressEnforcer {
  private checkpoints = [0.2, 0.4, 0.6, 0.8];
  private requiredProgressByCheckpoint: Map<number, CompletionRequirement[]> = new Map();
  private timeoutByCheckpoint: Map<number, number> = new Map();

  constructor(requirements: Map<string, CompletionRequirement>) {
    // 在20%, 40%, 60%, 80%进度点，核心问题应该有所推进
    for (const checkpoint of this.checkpoints) {
      const coreCount = [...requirements.values()].filter((r) => r.severity === 'core').length;
      const requiredAtCheckpoint = Math.ceil(coreCount * checkpoint);

      this.requiredProgressByCheckpoint.set(
        checkpoint,
        [...requirements.values()]
          .filter((r) => r.severity === 'core')
          .slice(0, requiredAtCheckpoint),
      );

      // 每个阶段的时间上限（单位：分钟）
      this.timeoutByCheckpoint.set(checkpoint, Math.ceil(30 * checkpoint));
    }
  }

  /**
   * 检查某个检查点是否满足进度要求
   */
  checkProgress(checkpoint: number, completed: CompletionRequirement[]): boolean {
    const required = this.requiredProgressByCheckpoint.get(checkpoint);
    if (!required) return true;

    const completedIds = new Set(completed.map((c) => c.questionId));
    return required.every((r) => completedIds.has(r.questionId));
  }

  /**
   * 获取下一个检查点
   */
  getNextCheckpoint(progress: number): number | null {
    for (const cp of this.checkpoints) {
      if (progress < cp) {
        return cp;
      }
    }
    return null;
  }
}

// ============= 导出接口 =============

export function createCompletionGuarantee(
  intelligence: RepositoryIntelligence,
  questions: Array<{ id: string; question: string; severity: 'core' | 'secondary' }>,
  totalBudget: number,
  classification: RepositoryClassification,
): CompletionGuaranteeSystem {
  return new CompletionGuaranteeSystem(intelligence, questions, totalBudget, classification);
}
