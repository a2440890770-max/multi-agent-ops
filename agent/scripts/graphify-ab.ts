/** Explicit live-model benchmark. Never used by npm test or the business executor. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, readdir, access } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { loadEnvFile } from 'node:process';
import { analyzeRepository, convertRepositoryResearch } from '../src/tools/repository/analysis.js';
import { createResearchWebController } from '../src/tools/research-web/controller.js';
import { readResearchWebConfig } from '../src/tools/research-web/config.js';
import { createEgressEnvironment } from '../src/egress-environment.js';
import { readAgentModelConfig } from '../src/model-config.js';
import { loadResearchAgentFixture } from '../src/test-fixtures/research.js';
import type { ModelRunMetadata } from '../src/structured-model.js';
import type { ResearchContext } from '@multi-agent-ops/shared';

try {
  loadEnvFile(resolve('.env'));
} catch {
  /* Existing environment is sufficient. */
}
const execute = promisify(execFile);
const out = resolve(process.argv[2] || 'artifacts/diagnostics/graphify-ab-2026-11-18');
const repeats = Number(process.env.GRAPHIFY_AB_REPEATS || '1');
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 3)
  throw new Error('Repeats must be 1..3');
readAgentModelConfig(process.env); // Fail before cloning if live credentials are absent.
const python = process.env.REPOSITORY_GRAPHIFY_PYTHON || 'python3';
await execute(python, [
  '-I',
  '-c',
  'import importlib.metadata as m; assert m.version("graphifyy") == "0.9.105"',
]);
await mkdir(out, { recursive: true });
const repoUrl = 'https://github.com/ag-ui-protocol/ag-ui';
const commit = '344d21fcc1bc276a1168546ae7c8ccaba96a3545';
const checkout = resolve(process.env.GRAPHIFY_AB_CHECKOUT || join(out, 'checkout'));
const gitEnv = {
  ...createEgressEnvironment(process.env, [repoUrl]),
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};
try {
  await access(join(checkout, '.git'));
} catch {
  await mkdir(checkout, { recursive: true });
  await execute('git', ['init', '--quiet', checkout]);
  await execute('git', ['-C', checkout, 'remote', 'add', 'origin', repoUrl]);
}
try {
  await execute('git', ['-C', checkout, 'cat-file', '-e', commit]);
} catch {
  await execute('git', ['-C', checkout, 'fetch', '--quiet', '--depth=1', 'origin', commit], {
    env: gitEnv,
    timeout: 180000,
  });
}
if (
  (
    await execute('git', ['-C', checkout, 'status', '--porcelain', '--untracked-files=all'])
  ).stdout.trim()
) {
  throw new Error('Benchmark checkout must be clean; use a dedicated checkout directory.');
}
await execute('git', ['-C', checkout, 'checkout', '--quiet', '--detach', commit], {
  env: gitEnv,
  timeout: 180000,
});
const actual = (await execute('git', ['-C', checkout, 'rev-parse', 'HEAD'])).stdout.trim();
if (actual !== commit) throw new Error('Benchmark commit mismatch');

const base = loadResearchAgentFixture().context;
base.selectedProject.name = 'ag-ui-protocol/ag-ui';
base.selectedProject.repositoryUrl = repoUrl;
base.request = {
  topic: 'ag-ui-protocol/ag-ui',
  objective: '基于源码解释项目定位、真实工作流程与工程边界，交给内容团队。',
  questions: [
    {
      id: 'purpose',
      question: '项目解决什么问题、面向谁，输入和输出是什么？',
      severity: 'core',
      reason: '确定项目定位。',
    },
    {
      id: 'workflow',
      question:
        'TypeScript 客户端从 runAgent 到 HttpAgent 的请求、事件解码、状态更新和订阅通知如何连接？请追踪真实调用关系。',
      severity: 'core',
      reason: '验证此前未读完的核心实现调用链。',
    },
    {
      id: 'limits',
      question: '有哪些源码可支持的工程取舍、错误处理边界，以及不能仅凭仓库认定的宣传结论？',
      severity: 'noncritical',
      reason: '保留条件与未知。',
    },
  ],
  referenceIds: [],
  scope: {
    inclusions: ['当前仓库 README、依赖、源码及测试（只读）'],
    exclusions: ['执行项目代码', '外部网页研究'],
  },
};
base.referenceMaterials = { sources: [], materials: [] };
base.runtimeContext.sourceMode = 'readme_only';
base.runtimeContext.requiredSearchSites = [];
base.runtimeContext.repositoryAnalysis = {
  depth: 'standard',
  readingLimits: { maxFiles: 24, maxLines: 4000, maxEstimatedTokens: 32000, maxMinutes: 15 },
};
base.runtimeContext.toolPolicyVersion = 'research-repository-v5';
base.runtimeContext.limits = {
  ...base.runtimeContext.limits,
  timeoutMs: 900000,
  maxSearchCalls: 0,
  maxFetchCalls: 0,
  maxVideoCalls: 0,
};
const protocol = {
  schemaVersion: '1.0',
  repoUrl,
  commit,
  model: readAgentModelConfig(process.env).model,
  effort: 'high',
  maxModelRequests: 32,
  maxReportAttempts: 3,
  timeoutMs: 900000,
  readingLimits: base.runtimeContext.repositoryAnalysis.readingLimits,
  request: base.request,
  requestSha256: createHash('sha256').update(JSON.stringify(base.request)).digest('hex'),
  repeats,
  order: 'A,B then B,A on alternating repetitions; sequential, isolated DSH sessions',
  A: 'DSH without Graphify',
  B: 'DSH with code-only Graphify index and loaded skill',
  limitations: [
    'Small paired sample; model sampling and provider caching are uncontrolled.',
    'Accepted reports and self-reported gaps require manual semantic review.',
    'Source-output estimates are distinct from cumulative API usage.',
  ],
};
await writeFile(join(out, 'protocol.json'), JSON.stringify(protocol, null, 2));
const results: Record<string, unknown>[] = [];
for (let repetition = 1; repetition <= repeats; repetition++) {
  for (const variant of (repetition % 2 ? ['A', 'B'] : ['B', 'A']).filter(
    (v) =>
      !process.env.GRAPHIFY_AB_VARIANTS || process.env.GRAPHIFY_AB_VARIANTS.split(',').includes(v),
  )) {
    const label = `${repetition}-${variant}`;
    console.log(JSON.stringify({ event: 'start', label, time: new Date().toISOString() }));
    const context = structuredClone(base) as ResearchContext;
    context.execution = {
      taskId: randomUUID(),
      attemptId: randomUUID(),
      stepId: randomUUID(),
      inputSnapshotId: randomUUID(),
    };
    context.authorization.id = randomUUID();
    const root = join(out, label);
    const env = { ...process.env, REPOSITORY_GRAPHIFY_ENABLED: variant === 'B' ? '1' : '0' };
    const web = createResearchWebController({
      config: { ...readResearchWebConfig(env), root, maxSearchCalls: 0, maxFetchCalls: 0 },
      env,
    });
    await web.bind(context);
    const started = Date.now();
    let metadata: ModelRunMetadata | undefined;
    let row: Record<string, unknown>;
    try {
      const research = await analyzeRepository({
        strictEvidenceReport: true,
        context,
        web,
        env,
        signal: AbortSignal.timeout(900000),
        checkRun: async () => {},
        maxTurns: 32,
        maxReportAttempts: 3,
        localCheckout: checkout,
        onMetadata(value) {
          metadata = value;
        },
      });
      row = {
        accepted: true,
        answers: research.answers,
        readingBudget: research.readingBudget,
        findings: research.report.findings.length,
        verifiedFindings: research.report.findings.filter((f) => f.status === 'verified').length,
      };
      // Host acceptance is independent from benchmark-only postprocessing.
      await writeFile(join(root, 'accepted.json'), JSON.stringify({ research }, null, 2));
      try {
        const records = await web.getRecords();
        const extraction = convertRepositoryResearch(
          research,
          records.materials,
          records.sources,
          context.request.questions,
        );
        await writeFile(
          join(root, 'accepted.json'),
          JSON.stringify({ research, extraction }, null, 2),
        );
      } catch (error) {
        row.postprocessingError = error instanceof Error ? error.message : String(error);
      }
    } catch (error) {
      row = { accepted: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      await web.close();
    }
    const reports = await readdir(join(root, 'repository-reports')).catch(() => []);
    let diagnostics: Record<string, unknown> = {};
    if (reports[0])
      diagnostics = JSON.parse(
        await readFile(join(root, 'repository-reports', reports[0], 'diagnostics.json'), 'utf8'),
      );
    row = {
      label,
      variant,
      repetition,
      durationMs: Date.now() - started,
      ...row,
      metadata,
      graphify: diagnostics.graphify,
      reportAttempts: diagnostics.reportAttempts,
      operations: (diagnostics.events as { operation: string }[] | undefined)?.reduce<
        Record<string, number>
      >((counts, e) => {
        counts[e.operation] = (counts[e.operation] || 0) + 1;
        return counts;
      }, {}),
    };
    results.push(row);
    await writeFile(join(out, 'results.json'), JSON.stringify({ protocol, results }, null, 2));
    console.log(
      JSON.stringify({
        event: 'finished',
        label,
        accepted: row.accepted,
        durationMs: row.durationMs,
        graphify: row.graphify,
        metadata,
      }),
    );
  }
}
console.log(JSON.stringify({ event: 'complete', result: join(out, 'results.json') }));
