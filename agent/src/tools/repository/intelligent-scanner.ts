/**
 * Phase 1: 智能扫描与索引系统
 * 替代现有的被动型repo-scan，主动建立代码理解索引
 *
 * 核心改进：
 * 1. 快速符号提取（无需读文件内容）
 * 2. 任务相关性打分（知道哪些文件重要）
 * 3. 预算规划（token分配前知道消耗）
 * 4. 升级路径预规划（找不到时有备选方案）
 */

/** 研究问题的最小结构；宿主以 ResearchRequest.questions 提供。 */
export interface Question {
  id: string;
  question: string;
  severity?: 'core' | 'secondary' | 'noncritical';
}

/** 仓库类型分类 - 用于动态调整研究策略 */
export interface RepositoryClassification {
  type: 'full-app' | 'library' | 'scripts' | 'config' | 'docs' | 'data' | 'unknown';
  confidence: number; // 0-1
  indicators: {
    hasEntryPoint: boolean;
    hasArchitecture: boolean;
    hasDependencies: boolean;
    hasTests: boolean;
    codeToDocRatio: number;
    fileCount: number;
    primaryLanguage: string | null;
  };
}

// ============= 核心数据结构 =============

export interface FileSymbol {
  file: string;
  name: string;
  type: 'function' | 'class' | 'interface' | 'type' | 'variable' | 'export';
  line: number;
  exported: boolean;
  documentation?: string;
}

type HotSpotReason = 'entry_point' | 'config_file' | 'test_file' | 'high_fanout' | 'hub_file';

export interface HotSpot {
  path: string;
  score: number;
  reasons: string[];
  fileType: HotSpotReason;
}

export interface RepositoryIntelligence {
  // 快速索引（<2k tokens成本）
  codeGraph: {
    symbols: Map<string, FileSymbol[]>; // 文件 -> 其中的符号列表
    exports: Map<string, FileSymbol[]>; // 导出符号 -> 位置
    imports: Map<string, string[]>; // 文件依赖关系
    hotspots: HotSpot[]; // 关键文件评分
  };

  // 任务相关性
  relevanceScores: Map<string, number>; // 每个文件对当前问题的相关度 0-1

  // 预算计划
  budgetPlan: {
    totalEstimatedTokens: number;
    coreFiles: string[]; // 必读文件（20% 预算）
    primaryFiles: string[]; // 主要文件（40% 预算）
    optionalFiles: string[]; // 可选文件（30% 预算）
    fileTokenEstimates: Map<string, number>;
  };

  // 升级路径（当找不到文件时的备选方案）
  escalationPaths: EscalationPath[];

  metadata: {
    scannedAt: Date;
    totalFiles: number;
    totalSymbols: number;
    entryPoint?: string;
  };
}

export interface EscalationPath {
  questionId: string;
  primaryTarget?: string | undefined; // 首选文件
  alternativeLocations: string[]; // 备选位置列表
  relatedSymbols: string[]; // 相关符号
  searchKeywords: string[]; // 搜索关键词
}

export interface RelevanceResult {
  file: string;
  score: number;
  reasons: string[];
}

type IndexedFile = {
  path: string;
  exports?: Array<
    string | { name: string; type?: FileSymbol['type']; line?: number; doc?: string }
  >;
  imports?: string[];
  fanIn?: number;
};

export interface ScannerSnapshot {
  coverage?: { sampled_files?: number };
  file_index?: IndexedFile[];
  file_map?: Array<string | IndexedFile>;
  files?: Array<Pick<IndexedFile, 'path'>>;
  project_metadata?: { main?: string };
}

// ============= 智能扫描器 =============

export class IntelligentScanner {
  /**
   * 执行智能扫描
   * 返回一个索引结构，包含所有必要的导航信息
   */
  async scan(
    snapshotJson: ScannerSnapshot,
    questions: Question[],
    projectMetadata?: ScannerSnapshot['project_metadata'],
  ): Promise<RepositoryIntelligence> {
    const startTime = Date.now();

    // Step 1: 提取符号信息
    const codeGraph = await this.buildCodeGraph(snapshotJson, projectMetadata);

    // Step 2: 计算相关性
    const relevanceScores = this.calculateRelevance(codeGraph, questions);

    // Step 3: 规划预算
    const budgetPlan = this.planBudget(codeGraph, relevanceScores);

    // Step 4: 规划升级路径
    const escalationPaths = this.planEscalation(codeGraph, questions);

    const intelligence: RepositoryIntelligence = {
      codeGraph,
      relevanceScores,
      budgetPlan,
      escalationPaths,
      metadata: {
        scannedAt: new Date(),
        totalFiles: snapshotJson.coverage?.sampled_files ?? 0,
        totalSymbols: codeGraph.symbols.size,
        ...(projectMetadata?.main ? { entryPoint: projectMetadata.main } : {}),
      },
    };

    console.log(`[IntelligentScanner] Scan completed in ${Date.now() - startTime}ms`);
    return intelligence;
  }

  /**
   * 构建代码图
   */
  private async buildCodeGraph(
    snapshotJson: ScannerSnapshot,
    projectMetadata?: ScannerSnapshot['project_metadata'],
  ): Promise<RepositoryIntelligence['codeGraph']> {
    const symbols = new Map<string, FileSymbol[]>();
    const exports = new Map<string, FileSymbol[]>();
    const imports = new Map<string, string[]>();
    const hotspots: HotSpot[] = [];

    // 从file_index或file_map提取符号信息
    const files = snapshotJson.file_index ?? snapshotJson.file_map ?? [];

    for (const file of files) {
      if (typeof file === 'string' || !file.path) continue;

      const fileSymbols: FileSymbol[] = [];

      // 提取导出符号
      if (file.exports && Array.isArray(file.exports)) {
        for (const exp of file.exports) {
          const symbol: FileSymbol = {
            file: file.path,
            name: typeof exp === 'string' ? exp : exp.name,
            type: typeof exp === 'string' ? 'export' : (exp.type ?? 'export'),
            line: typeof exp === 'string' ? 0 : (exp.line ?? 0),
            exported: true,
            ...(typeof exp !== 'string' && exp.doc !== undefined ? { documentation: exp.doc } : {}),
          };
          fileSymbols.push(symbol);
          exports.set(symbol.name, [symbol]);
        }
      }

      // 提取导入关系
      if (file.imports && Array.isArray(file.imports)) {
        imports.set(file.path, file.imports);
      }

      if (fileSymbols.length > 0) {
        symbols.set(file.path, fileSymbols);
      }

      // 识别热点文件
      const hotspot = this.scoreHotSpot(file.path, file, projectMetadata);
      if (hotspot) {
        hotspots.push(hotspot);
      }
    }

    // 按分数排序热点
    hotspots.sort((a, b) => b.score - a.score);

    return { symbols, exports, imports, hotspots };
  }

  /**
   * 对文件进行热点评分
   */
  private scoreHotSpot(
    path: string,
    fileInfo: IndexedFile,
    projectMetadata?: ScannerSnapshot['project_metadata'],
  ): HotSpot | null {
    let score = 0;
    const reasons: HotSpotReason[] = [];

    // 规则1: 是入口文件
    if (projectMetadata?.main && path === projectMetadata.main) {
      score += 0.4;
      reasons.push('entry_point');
    }

    // 规则2: 是配置文件
    if (
      path.match(/^(package\.json|tsconfig|jest|vite|webpack|babel|\.env|app\.config|next\.config)/)
    ) {
      score += 0.3;
      reasons.push('config_file');
    }

    // 规则3: 是index/app文件
    if (path.match(/\/(index|app|main|server|client)\.(ts|js|tsx|jsx)$/)) {
      score += 0.25;
      reasons.push('hub_file');
    }

    // 规则4: 高扇出（被很多文件导入）
    if (fileInfo.fanIn && fileInfo.fanIn > 5) {
      score += 0.2;
      reasons.push('high_fanout');
    }

    // 规则5: 是测试文件
    if (path.match(/\.(test|spec)\.(ts|js|tsx|jsx)$/)) {
      score += 0.1;
      reasons.push('test_file');
    }

    const [fileType] = reasons;
    if (fileType && score > 0 && score <= 1) {
      return { path, score, reasons, fileType };
    }

    return null;
  }

  /**
   * 计算每个文件与问题的相关性
   */
  private calculateRelevance(
    codeGraph: RepositoryIntelligence['codeGraph'],
    questions: Question[],
  ): Map<string, number> {
    const relevanceScores = new Map<string, number>();

    // 提取问题关键词
    const keywords = this.extractKeywords(questions);

    for (const [file, symbols] of codeGraph.symbols.entries()) {
      let score = 0;

      // 1. 是热点文件
      const hotspot = codeGraph.hotspots.find((h) => h.path === file);
      if (hotspot) {
        score += hotspot.score * 0.4;
      }

      // 2. 文件路径匹配关键词
      for (const keyword of keywords) {
        if (file.toLowerCase().includes(keyword.toLowerCase())) {
          score += 0.3;
          break;
        }
      }

      // 3. 包含导出的核心符号
      const hasExports = symbols.some(
        (s) => s.exported && (s.type === 'function' || s.type === 'class'),
      );
      if (hasExports) {
        score += 0.2;
      }

      // 4. 符号名称匹配关键词
      for (const symbol of symbols) {
        for (const keyword of keywords) {
          if (symbol.name.toLowerCase().includes(keyword.toLowerCase())) {
            score += 0.15;
            break;
          }
        }
      }

      // 5. 被高分数文件导入
      for (const [other, deps] of codeGraph.imports.entries()) {
        if (deps.includes(file)) {
          const otherScore = relevanceScores.get(other) ?? 0;
          if (otherScore > 0.6) {
            score += 0.1;
            break;
          }
        }
      }

      relevanceScores.set(file, Math.min(score, 1.0));
    }

    return relevanceScores;
  }

  /**
   * 规划预算分配
   */
  private planBudget(
    codeGraph: RepositoryIntelligence['codeGraph'],
    relevanceScores: Map<string, number>,
  ): RepositoryIntelligence['budgetPlan'] {
    // 按相关性排序文件
    const sortedFiles = [...relevanceScores.entries()].sort((a, b) => b[1] - a[1]);

    const coreFiles: string[] = [];
    const primaryFiles: string[] = [];
    const optionalFiles: string[] = [];
    const fileTokenEstimates = new Map<string, number>();

    for (const [file, score] of sortedFiles) {
      // 核心文件: score > 0.7，最多15个
      if (score > 0.7 && coreFiles.length < 15) {
        coreFiles.push(file);
      }
      // 主要文件: 0.4 < score <= 0.7，最多25个
      else if (score > 0.4 && primaryFiles.length < 25) {
        primaryFiles.push(file);
      }
      // 可选文件: 0.1 < score <= 0.4，最多40个
      else if (score > 0.1 && optionalFiles.length < 40) {
        optionalFiles.push(file);
      }
    }

    // 预估token消耗（启发式：每行1.3个token）
    const linesPerFile = this.estimateLinesPerFile(codeGraph.symbols);
    for (const file of codeGraph.symbols.keys()) {
      const lines = linesPerFile.get(file) ?? 100;
      fileTokenEstimates.set(file, Math.ceil(lines * 1.3));
    }

    const totalEstimatedTokens = [...fileTokenEstimates.values()].reduce((a, b) => a + b, 0);

    return {
      totalEstimatedTokens,
      coreFiles,
      primaryFiles,
      optionalFiles,
      fileTokenEstimates,
    };
  }

  /**
   * 预估每个文件的行数
   */
  private estimateLinesPerFile(symbols: Map<string, FileSymbol[]>): Map<string, number> {
    const estimate = new Map<string, number>();

    for (const [file, syms] of symbols.entries()) {
      // 启发式: 每个导出符号估计50行代码
      const exportCount = syms.filter((s) => s.exported).length;
      const estimatedLines = Math.max(100, exportCount * 50);
      estimate.set(file, estimatedLines);
    }

    return estimate;
  }

  /**
   * 规划升级路径（找不到时的备选方案）
   */
  private planEscalation(
    codeGraph: RepositoryIntelligence['codeGraph'],
    questions: Question[],
  ): EscalationPath[] {
    const paths: EscalationPath[] = [];

    for (const question of questions) {
      const keywords = this.extractKeywordsFromQuestion(question);

      // 找主要目标文件
      const primaryTargetCandidates = [...codeGraph.symbols.entries()]
        .filter(([, symbols]) =>
          symbols.some((s) => keywords.some((k) => s.name.toLowerCase().includes(k.toLowerCase()))),
        )
        .sort((a, b) => b[1].length - a[1].length);

      const primaryTarget = primaryTargetCandidates[0]?.[0];

      // 找替代位置
      const alternativeLocations = primaryTargetCandidates.slice(1, 5).map(([file]) => file);

      // 相关符号
      const relatedSymbols = primaryTargetCandidates
        .flatMap(([, symbols]) => symbols)
        .filter((s) => keywords.some((k) => s.name.toLowerCase().includes(k.toLowerCase())))
        .slice(0, 10)
        .map((s) => s.name);

      paths.push({
        questionId: question.id,
        primaryTarget,
        alternativeLocations,
        relatedSymbols,
        searchKeywords: keywords,
      });
    }

    return paths;
  }

  /**
   * 从问题集合提取关键词
   */
  private extractKeywords(questions: Question[]): string[] {
    const keywords = new Set<string>();

    for (const question of questions) {
      const words = question.question
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 3 && !this.isStopword(w));

      words.forEach((w) => keywords.add(w));
    }

    return [...keywords];
  }

  /**
   * 从单个问题提取关键词
   */
  private extractKeywordsFromQuestion(question: Question): string[] {
    return question.question
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length > 3 && !this.isStopword(w));
  }

  /**
   * 判断是否为停用词
   */
  private isStopword(word: string): boolean {
    const stopwords = new Set([
      'that',
      'this',
      'what',
      'when',
      'where',
      'does',
      'how',
      'is',
      'are',
      'and',
      'the',
      'for',
      'with',
    ]);
    return stopwords.has(word);
  }
}

// ============= 仓库分类器 =============

/**
 * 识别仓库类型，用于动态调整研究策略
 *
 * 根据仓库结构特征判断：
 * - full-app: 完整应用（有入口、架构、依赖）
 * - library: 库/SDK（有依赖但结构简单）
 * - scripts: 脚本集合（代码文件少、无架构）
 * - config: 配置仓库（主要是配置文件）
 * - docs: 文档仓库（文档占比高）
 * - data: 数据集（主要是数据文件）
 * - unknown: 无法明确分类
 */
export function classifyRepository(snapshot: ScannerSnapshot): RepositoryClassification {
  const files = snapshot.files || [];
  const fileCount = files.length;

  if (fileCount === 0) {
    return {
      type: 'unknown',
      confidence: 0,
      indicators: {
        hasEntryPoint: false,
        hasArchitecture: false,
        hasDependencies: false,
        hasTests: false,
        codeToDocRatio: 0,
        fileCount: 0,
        primaryLanguage: null,
      },
    };
  }

  // 检测入口文件
  const hasEntryPoint = files.some((f) => {
    const basename = f.path.split('/').pop() || '';
    return /^(main|index|app|server|cli|__main__|mod)\.(py|js|ts|go|java|rs|rb|php)$/i.test(
      basename,
    );
  });

  // 检测架构（多个核心目录）
  const directories = new Set(
    files
      .map((f) => f.path.split('/').filter((p: string) => p.length > 0))
      .filter((parts: string[]) => parts.length > 1)
      .map((parts: string[]) => parts[0]),
  );
  const hasArchitecture =
    directories.size > 3 &&
    ['src', 'lib', 'pkg', 'modules', 'packages', 'components'].some((d) => directories.has(d));

  // 检测依赖管理
  const hasDependencies = files.some((f) => {
    const basename = f.path.split('/').pop() || '';
    return /^(package\.json|requirements\.txt|go\.mod|Cargo\.toml|pom\.xml|Gemfile|composer\.json|build\.gradle)$/i.test(
      basename,
    );
  });

  // 检测测试
  const hasTests = files.some((f) => /test|spec|__tests__|_test\.|\.test\.|_spec\./i.test(f.path));

  // 计算代码/文档比例
  const codeFiles = files.filter((f) =>
    /\.(py|js|ts|jsx|tsx|go|java|rs|cpp|c|rb|php|cs|swift|kt)$/i.test(f.path),
  );
  const docFiles = files.filter((f) => /\.(md|txt|rst|adoc)$/i.test(f.path));
  const codeToDocRatio = codeFiles.length / (docFiles.length || 1);

  // 检测主要语言
  const primaryLanguage = detectPrimaryLanguage(files);

  const indicators = {
    hasEntryPoint,
    hasArchitecture,
    hasDependencies,
    hasTests,
    codeToDocRatio,
    fileCount,
    primaryLanguage,
  };

  // 分类逻辑
  if (hasEntryPoint && hasArchitecture && hasDependencies) {
    return { type: 'full-app', confidence: 0.9, indicators };
  }

  if (codeToDocRatio < 0.3 && fileCount < 50) {
    return { type: 'docs', confidence: 0.8, indicators };
  }

  if (!hasEntryPoint && fileCount < 30 && codeToDocRatio > 0.5 && codeFiles.length > 0) {
    return { type: 'scripts', confidence: 0.7, indicators };
  }

  if (
    !hasEntryPoint &&
    files.some((f) => /\.(json|ya?ml|toml|ini|conf|xml)$/i.test(f.path)) &&
    codeToDocRatio < 0.5
  ) {
    return { type: 'config', confidence: 0.7, indicators };
  }

  if (hasDependencies && !hasArchitecture && fileCount < 100) {
    return { type: 'library', confidence: 0.6, indicators };
  }

  if (files.some((f) => /\.(csv|json|xml|parquet|arrow)$/i.test(f.path)) && !hasEntryPoint) {
    return { type: 'data', confidence: 0.6, indicators };
  }

  return { type: 'unknown', confidence: 0.3, indicators };
}

function detectPrimaryLanguage(files: Array<Pick<IndexedFile, 'path'>>): string | null {
  const extensionCounts = new Map<string, number>();

  for (const file of files) {
    const ext = file.path.split('.').pop()?.toLowerCase();
    if (ext && /^(py|js|ts|go|java|rs|cpp|c|rb|php|cs|swift|kt)$/i.test(ext)) {
      extensionCounts.set(ext, (extensionCounts.get(ext) || 0) + 1);
    }
  }

  if (extensionCounts.size === 0) return null;

  const sorted = [...extensionCounts.entries()].sort((a, b) => b[1] - a[1]);
  const firstEntry = sorted[0];
  return firstEntry ? firstEntry[0] : null;
}

// ============= 导出接口 =============

export function createIntelligentScanner(): IntelligentScanner {
  return new IntelligentScanner();
}
