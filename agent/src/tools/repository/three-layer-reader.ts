/**
 * Phase 2: 三层读取策略
 * 替代现有的盲目顺序读取，实施精准的分层读取
 *
 * 核心改进：
 * 1. Layer 1: 骨架理解（快速了解整体架构，消耗10%预算）
 * 2. Layer 2: 核心路径深入（精准读取关键代码，消耗60%预算）
 * 3. Layer 3: 按需补全（填补缺口，消耗30%预算）
 */

import type { RepositoryIntelligence } from './intelligent-scanner.js';

// ============= 读取结果结构 =============

export interface ProjectSkeleton {
  architecture: string;
  entryPoints: string[];
  coreConcepts: Map<string, SymbolSignature>;
  mainDependencies: string[];
  keyPatternsIdentified: string[];
}

export interface SymbolSignature {
  name: string;
  file: string;
  type: string;
  signature: string; // 函数签名或类定义
  line: number;
  documentation?: string;
}

export interface CoreEvidence {
  questionId: string;
  primaryEvidence: string;
  supplemental: string[];
  calledFunctions: string[];
  relatedTypes: string[];
}

export interface EvidenceGap {
  questionId: string;
  keywords: string[];
  suspectedLocation?: string;
  suspectedSymbol?: string;
  severity: 'core' | 'secondary';
  canBeFound: boolean;
  triedPaths: string[];
}

export interface ReadRequest {
  path: string;
  start: number;
  end: number;
  symbol?: string;
  priority: 'must_read' | 'should_read' | 'optional';
  reason: string;
}

// ============= 三层读取器 =============

export class ThreeLayerReader {
  private intelligence: RepositoryIntelligence;
  private budget: BudgetAllocation;
  private readHistory: Map<string, string> = new Map();
  private attempts: Map<string, number> = new Map();

  constructor(intelligence: RepositoryIntelligence, totalBudget: number) {
    this.intelligence = intelligence;
    this.budget = new BudgetAllocation(totalBudget);
  }

  /**
   * Layer 1: 骨架理解（10%预算）
   * 快速了解项目整体结构，不深入细节
   */
  async skeletonRead(
    readFunction: (req: ReadRequest) => Promise<string>,
  ): Promise<ProjectSkeleton> {
    console.log('[ThreeLayerReader] Starting skeleton read (Layer 1)...');

    const skeleton: ProjectSkeleton = {
      architecture: '',
      entryPoints: [],
      coreConcepts: new Map(),
      mainDependencies: [],
      keyPatternsIdentified: [],
    };

    const layerBudget = this.budget.allocateForLayer('skeleton');

    // 读取入口文件头部
    const entryPoint =
      this.intelligence.metadata.entryPoint || this.intelligence.budgetPlan.coreFiles[0];

    if (entryPoint && layerBudget.remaining > 100) {
      try {
        const content = await readFunction({
          path: entryPoint,
          start: 1,
          end: 50, // 只读前50行
          priority: 'must_read',
          reason: 'entry_point_skeleton',
        });

        skeleton.entryPoints.push(entryPoint);
        this.readHistory.set(entryPoint, content);
      } catch (error) {
        console.warn(`[ThreeLayerReader] Failed to read entry point: ${error}`);
      }
    }

    // 读取每个核心文件的签名
    for (const file of this.intelligence.budgetPlan.coreFiles.slice(0, 5)) {
      if (layerBudget.remaining < 200) break;

      try {
        const content = await readFunction({
          path: file,
          start: 1,
          end: 30, // 只读前30行
          priority: 'should_read',
          reason: 'core_file_signature',
        });

        // 提取函数/类定义
        const signatures = this.extractSignatures(file, content);
        for (const sig of signatures) {
          skeleton.coreConcepts.set(sig.name, sig);
        }

        this.readHistory.set(file, content);
      } catch (error) {
        console.warn(`[ThreeLayerReader] Failed to read ${file}: ${error}`);
      }
    }

    skeleton.architecture = this.inferArchitecture(skeleton.coreConcepts);
    skeleton.mainDependencies = this.identifyMainDependencies();

    console.log(
      `[ThreeLayerReader] Skeleton read completed. Budget used: ${layerBudget.consumed}/${layerBudget.total}`,
    );
    return skeleton;
  }

  /**
   * Layer 2: 核心路径深入（60%预算）
   * 精准读取每个问题的关键代码
   */
  async corePathDive(
    skeleton: ProjectSkeleton,
    questions: Array<{ id: string; question: string }>,
    readFunction: (req: ReadRequest) => Promise<string>,
  ): Promise<Map<string, CoreEvidence>> {
    console.log('[ThreeLayerReader] Starting core path dive (Layer 2)...');

    const evidence = new Map<string, CoreEvidence>();
    const layerBudget = this.budget.allocateForLayer('core_dive');

    for (const question of questions) {
      if (layerBudget.remaining < 1000) break;

      const escalation = this.intelligence.escalationPaths.find(
        (p) => p.questionId === question.id,
      );
      if (!escalation) continue;

      let primaryEvidence = '';
      const supplemental: string[] = [];
      const calledFunctions: string[] = [];

      // 1. 尝试读取主要目标
      if (escalation.primaryTarget) {
        try {
          const content = await this.readTargetFile(
            escalation.primaryTarget,
            escalation.relatedSymbols,
            readFunction,
          );

          primaryEvidence = content;
          this.readHistory.set(escalation.primaryTarget, content);

          // 2. 追踪调用链（最多3层）
          const calls = this.extractFunctionCalls(content);
          for (const call of calls.slice(0, 3)) {
            if (layerBudget.remaining < 500) break;

            try {
              const callImpl = await this.readTargetSymbol(call, readFunction);
              supplemental.push(callImpl);
              calledFunctions.push(call);
            } catch (error) {
              console.debug(`[ThreeLayerReader] Failed to read call ${call}: ${error}`);
            }
          }
        } catch (error) {
          console.warn(`[ThreeLayerReader] Failed to read primary target: ${error}`);
        }
      }

      if (primaryEvidence) {
        evidence.set(question.id, {
          questionId: question.id,
          primaryEvidence,
          supplemental,
          calledFunctions,
          relatedTypes: this.extractRelatedTypes(primaryEvidence),
        });
      }
    }

    console.log(
      `[ThreeLayerReader] Core dive completed. Evidence found: ${evidence.size} questions. Budget used: ${layerBudget.consumed}/${layerBudget.total}`,
    );
    return evidence;
  }

  /**
   * Layer 3: 按需补全（30%预算）
   * 针对性地填补缺口
   */
  async fillGaps(
    gaps: EvidenceGap[],
    readFunction: (req: ReadRequest) => Promise<string>,
  ): Promise<Map<string, string>> {
    console.log('[ThreeLayerReader] Starting gap filling (Layer 3)...');

    const supplement = new Map<string, string>();
    const layerBudget = this.budget.allocateForLayer('fill_gaps');

    for (const gap of gaps) {
      if (layerBudget.remaining < 500) break;
      if (gap.severity !== 'core') continue; // 只补核心缺口

      // 追踪已尝试的路径
      const attemptCount = (this.attempts.get(gap.questionId) ?? 0) + 1;
      this.attempts.set(gap.questionId, attemptCount);

      if (attemptCount > 3) {
        console.debug(`[ThreeLayerReader] Gap ${gap.questionId} attempted 3 times, skipping`);
        continue;
      }

      // 尝试多种定位方法
      let content: string | null = null;

      // 方法1: 直接读取怀疑的符号
      if (gap.suspectedSymbol && !content) {
        try {
          content = await this.readTargetSymbol(gap.suspectedSymbol, readFunction);
          gap.triedPaths.push(`symbol:${gap.suspectedSymbol}`);
        } catch (error) {
          console.debug(
            `[ThreeLayerReader] Failed to read symbol ${gap.suspectedSymbol}: ${error}`,
          );
        }
      }

      // 方法2: 读取怀疑的文件
      if (gap.suspectedLocation && !content) {
        try {
          content = await this.readTargetFile(gap.suspectedLocation, gap.keywords, readFunction);
          gap.triedPaths.push(`file:${gap.suspectedLocation}`);
        } catch (error) {
          console.debug(
            `[ThreeLayerReader] Failed to read file ${gap.suspectedLocation}: ${error}`,
          );
        }
      }

      // 方法3: 搜索备选位置
      if (!content) {
        for (const altLocation of this.intelligence.escalationPaths.find(
          (p) => p.questionId === gap.questionId,
        )?.alternativeLocations ?? []) {
          if (layerBudget.remaining < 300) break;

          try {
            content = await this.readTargetFile(altLocation, gap.keywords, readFunction);
            gap.triedPaths.push(`alt:${altLocation}`);
            break;
          } catch (error) {
            console.debug(`[ThreeLayerReader] Failed to read alt ${altLocation}: ${error}`);
          }
        }
      }

      if (content) {
        supplement.set(gap.questionId, content);
        gap.canBeFound = false; // 已找到
      } else {
        gap.canBeFound = false; // 无法找到
      }
    }

    console.log(
      `[ThreeLayerReader] Gap filling completed. Gaps filled: ${supplement.size}. Budget used: ${layerBudget.consumed}/${layerBudget.total}`,
    );
    return supplement;
  }

  // ============= 辅助方法 =============

  private async readTargetFile(
    file: string,
    keywords: string[],
    readFunction: (req: ReadRequest) => Promise<string>,
  ): Promise<string> {
    if (this.readHistory.has(file)) {
      return this.readHistory.get(file)!;
    }

    const content = await readFunction({
      path: file,
      start: 1,
      end: 300, // 最多读300行
      priority: 'should_read',
      reason: `reading_for_${keywords.join('_')}`,
    });

    this.readHistory.set(file, content);
    return content;
  }

  private async readTargetSymbol(
    symbol: string,
    readFunction: (req: ReadRequest) => Promise<string>,
  ): Promise<string> {
    const location = this.intelligence.codeGraph.exports.get(symbol)?.[0];
    if (!location) {
      throw new Error(`Symbol ${symbol} not found in exports`);
    }

    return await readFunction({
      path: location.file,
      start: Math.max(1, location.line - 10),
      end: location.line + 100,
      symbol,
      priority: 'must_read',
      reason: `reading_symbol_${symbol}`,
    });
  }

  private extractSignatures(file: string, content: string): SymbolSignature[] {
    const signatures: SymbolSignature[] = [];
    const lines = content.split('\n');

    // 简单的正则匹配（实际应用中应使用AST）
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;

      // 匹配函数定义
      const funcMatch = line.match(/^export\s+(?:async\s+)?function\s+(\w+)\s*\((.*?)\)/);
      if (funcMatch) {
        signatures.push({
          name: funcMatch[1]!,
          file,
          type: 'function',
          signature: `function ${funcMatch[1]!}(${funcMatch[2] ?? ''})`,
          line: i + 1,
          documentation: this.extractDocumentation(lines, i),
        });
      }

      // 匹配类定义
      const classMatch = line.match(/^export\s+class\s+(\w+)/);
      if (classMatch) {
        signatures.push({
          name: classMatch[1]!,
          file,
          type: 'class',
          signature: `class ${classMatch[1]!}`,
          line: i + 1,
          documentation: this.extractDocumentation(lines, i),
        });
      }
    }

    return signatures;
  }

  private extractDocumentation(lines: string[], lineIndex: number): string {
    // 向上查找JSDoc注释
    let doc = '';
    for (let i = lineIndex - 1; i >= Math.max(0, lineIndex - 5); i--) {
      if (lines[i]!.includes('*/')) {
        const endIdx = i;
        for (let j = i - 1; j >= 0; j--) {
          if (lines[j]!.includes('/*')) {
            doc = lines.slice(j, endIdx + 1).join('\n');
            break;
          }
        }
        break;
      }
    }
    return doc;
  }

  private extractFunctionCalls(content: string): string[] {
    const calls = new Set<string>();
    // 简单的正则匹配（实际应用中应使用AST）
    const regex = /\b([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(/g;
    let match;
    while ((match = regex.exec(content)) !== null) {
      calls.add(match[1]!);
    }
    return [...calls].slice(0, 10); // 最多10个
  }

  private extractRelatedTypes(content: string): string[] {
    const types = new Set<string>();
    // 匹配类型引用
    const regex = /:\s*([A-Z][a-zA-Z0-9_$<>[\], ]*)/g;
    let match;
    while ((match = regex.exec(content)) !== null) {
      types.add(match[1]!);
    }
    return [...types].slice(0, 5); // 最多5个
  }

  private inferArchitecture(coreConcepts: Map<string, SymbolSignature>): string {
    if (coreConcepts.size === 0) return 'Unknown architecture';

    const concepts = [...coreConcepts.values()];
    const classes = concepts.filter((c) => c.type === 'class').map((c) => c.name);
    const functions = concepts.filter((c) => c.type === 'function').map((c) => c.name);

    return `Architecture inferred: ${classes.length} main classes (${classes.join(', ')}), ${functions.length} key functions`;
  }

  private identifyMainDependencies(): string[] {
    // 从导入图识别主要依赖
    return [];
  }
}

// ============= 预算管理 =============

export interface LayerBudget {
  total: number;
  consumed: number;
  remaining: number;
}

export class BudgetAllocation {
  private total: number;
  private coreReserve: number;
  private layers: Map<string, LayerBudget> = new Map();
  private queueBudget: number;

  constructor(total: number) {
    this.total = total;
    this.coreReserve = total * 0.6; // 60%为核心预留

    // 初始化各层预算
    this.layers.set('skeleton', { total: total * 0.1, consumed: 0, remaining: total * 0.1 });
    this.layers.set('core_dive', { total: total * 0.6, consumed: 0, remaining: total * 0.6 });
    this.layers.set('fill_gaps', { total: total * 0.3, consumed: 0, remaining: total * 0.3 });
    this.queueBudget = total * 0.1; // 应急预留
  }

  allocateForLayer(layer: string): LayerBudget {
    return this.layers.get(layer) ?? { total: 0, consumed: 0, remaining: 0 };
  }

  get remaining(): number {
    let total = 0;
    for (const budget of this.layers.values()) {
      total += budget.remaining;
    }
    return total + this.queueBudget;
  }
}

// ============= 导出接口 =============

export function createThreeLayerReader(
  intelligence: RepositoryIntelligence,
  totalBudget: number,
): ThreeLayerReader {
  return new ThreeLayerReader(intelligence, totalBudget);
}
