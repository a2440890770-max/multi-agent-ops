import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AgentRunRequestSchema,
  ResearchExecutionCallbackSchema,
  validateResearchExtractionResult,
  validateSupervisorDecision,
  type AgentRunRequest,
  type ResearchContext,
  type ResearchExecutionCallback,
  type RepositoryResumeCheckpoint,
  REPOSITORY_TOOLS,
  buildContentHandoff,
  SUPERVISOR_PROMPT_VERSION,
  SUPERVISOR_TOOL_POLICY_VERSION,
} from '@multi-agent-ops/shared';
import {
  analyzeRepository,
  convertRepositoryResearch,
  type RepositoryDecision,
  type RepositoryModel,
} from './agents/research/repository.js';
import { runResearchWorkflow } from './agents/research/workflow.js';
import { RESEARCH_SOURCE_PROMPT_VERSION } from './agents/research/prompt.js';
import { loadResearchProcessingSkills } from './agents/research/processing-skills.js';
import { createResearchWebController } from './tools/research-web/controller.js';
import { readResearchWebConfig } from './tools/research-web/config.js';
import {
  RepositoryAnalysisError,
  repairRepositoryReport,
} from './agents/research/repository-diagnostics.js';
import { loadResearchAgentFixture } from './test-fixtures/research.js';
import { z } from 'zod';
import {
  queryStructured,
  StructuredModelExecutionError,
  type ModelRunMetadata,
} from './structured-model.js';

import { createRepositorySession } from './agents/research/dsh-session.js';
import {
  fieldSupportIssues,
  planFieldEvidence,
  type FieldEvidencePlan,
} from './tools/repository/field-coverage.js';
import { RepositoryResearchProgress } from './tools/repository/research-progress.js';

const execute = promisify(execFile);

async function fixture(t: TestContext, withReadme = false) {
  const root = await mkdtemp(join(tmpdir(), 'repo-research-test-'));
  const checkout = join(root, 'checkout');
  await mkdir(join(checkout, 'src'), { recursive: true });
  await writeFile(
    join(checkout, 'src/index.ts'),
    "import { answer } from './value.js';\nexport const getAnswer = () => answer;\n",
  );
  await writeFile(join(checkout, 'src/value.ts'), 'export const answer = 42;\n');
  await writeFile(
    join(checkout, 'package.json'),
    JSON.stringify({ scripts: { postinstall: 'touch SHOULD_NOT_RUN' } }),
  );
  if (withReadme)
    await writeFile(join(checkout, 'README.md'), '# Example\nAdvertises automated scheduling.\n');
  await execute('git', ['init', '--quiet', checkout]);
  await execute('git', ['-C', checkout, 'add', '.']);
  await execute('git', [
    '-C',
    checkout,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '--quiet',
    '-m',
    'fixture',
  ]);
  const c = loadResearchAgentFixture().context;
  c.execution = {
    taskId: randomUUID(),
    attemptId: randomUUID(),
    stepId: randomUUID(),
    inputSnapshotId: randomUUID(),
  };
  c.authorization.id = randomUUID();
  c.referenceMaterials = { sources: [], materials: [] };
  c.request.referenceIds = [];
  c.request.questions = [
    {
      id: 'architecture',
      question: '入口如何获取返回值？',
      severity: 'core',
      reason: '验证调用关系。',
    },
  ];
  c.runtimeContext.sourceMode = 'readme_only';
  c.runtimeContext.requiredSearchSites = [];
  c.runtimeContext.repositoryAnalysis = { depth: 'standard' };
  c.runtimeContext.toolPolicyVersion = 'research-repository-v5';
  const config = {
    ...readResearchWebConfig({}),
    root: join(root, 'registry'),
    maxSearchCalls: 0,
    maxFetchCalls: 0,
  };
  c.runtimeContext.limits = {
    ...c.runtimeContext.limits,
    timeoutMs: 30000,
    maxSearchCalls: 0,
    maxFetchCalls: 0,
    maxVideoCalls: 0,
  };
  const web = createResearchWebController({ config });
  t.after(async () => {
    await web.close();
    await rm(root, { recursive: true, force: true });
  });
  await web.bind(c);
  return { root, checkout, context: c, web };
}
function input(prompt: string): {
  repository: { commit: string };
  task: ResearchContext['request'];
  events: unknown[];
} {
  return JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
}
function report(prompt: string, paths = ['src/index.ts', 'src/value.ts']): RepositoryDecision {
  const data = input(prompt);
  return {
    action: 'report',
    stopReason: '已验证入口和返回值关系。',
    answers: data.task.questions.map((q) => ({
      questionId: q.id,
      findingIndexes: [0],
      gap: null,
      gapAvailability: 'actionable' as const,
    })),
    report: {
      schema_version: '1.0',
      repository: {
        url: 'https://github.com/owner/project',
        name: 'owner/project',
        commit: data.repository.commit,
        analyzed_at: new Date().toISOString(),
        mode: 'standard',
      },
      summary: { one_liner: '入口返回常量。', purpose: '演示模块调用。', target_users: '开发者' },
      tech_stack: [],
      architecture: { overview: '入口从值模块导入常量。', modules: [] },
      findings: [
        {
          claim: '入口从值模块取得返回值。',
          status: 'verified',
          rationale: '静态代码调用关系。',
          evidence: paths.map((path) => ({
            path,
            line_start: 1,
            line_end: 1,
            commit: data.repository.commit,
          })),
        },
      ],
      strengths: [],
      risks: [],
      unknowns: [],
      content_handoff: {
        audience: '开发者',
        positioning: {
          description: '入口返回模块中的常量。',
          problem: '演示模块调用。',
          inputs: null,
          outputs: '常量值',
          finding_indexes: [0],
        },
        highlights: [
          {
            title: '模块分工',
            mechanism: '入口导入值模块。',
            advantage: '值与入口分离。',
            readerValue: '便于理解调用关系。',
            finding_indexes: [0],
          },
        ],
        key_takeaways: ['入口从值模块取得返回值。'],
        reusable_ideas: [],
        do_not_claim: ['未实际运行项目或性能测试。'],
      },
      limitations: ['仅检查指定调用链。'],
    },
  };
}
function options(f: Awaited<ReturnType<typeof fixture>>, model: RepositoryModel) {
  return {
    context: f.context,
    web: f.web,
    instructions: 'Analyze source.',
    env: process.env,
    signal: new AbortController().signal,
    checkRun: async (signal: AbortSignal) => signal.throwIfAborted(),
    maxTurns: 8,
    strictEvidenceReport: true,
    onMetadata: () => {},
    model,
    localCheckout: f.checkout,
  };
}

test('字段计划由实际 Schema 决定必填性，优先选择核心问题匹配的路径', () => {
  const schema = z.toJSONSchema(
    z.strictObject({
      report: z.strictObject({
        findings: z.array(z.string()).min(2),
        risks: z.array(z.string()).optional(),
      }),
      answers: z.array(z.object({ questionId: z.string() })),
    }),
  );
  const plan = planFieldEvidence(
    schema,
    [
      { id: 'optional', severity: 'noncritical', question: '限制是什么？', reason: '范围' },
      { id: 'core', severity: 'core', question: 'transport 的入口在哪？', reason: '定位入口' },
    ],
    ['src/index.ts', { path: 'src/transport.ts' }, '.env', '../outside.ts'],
  );
  assert.equal(plan[0]?.questionId, 'core');
  assert.deepEqual(plan[0]?.candidatePaths, ['src/transport.ts', 'src/index.ts']);
  assert.equal(plan.find(({ key }) => key === 'risks')?.required, false);
  const findings = plan.find(({ key }) => key === 'findings');
  assert.equal(findings?.required, true);
  assert.equal(findings?.shape.minItems, 2);
});

test('技术栈和模块证据类型不足与证据引用非法分开判断', async (t) => {
  const f = await fixture(t, true);
  const commit = (await execute('git', ['-C', f.checkout, 'rev-parse', 'HEAD'])).stdout.trim();
  const decision = report(
    'fixture\n' +
      JSON.stringify({
        repository: { commit },
        task: f.context.request,
      }),
  );
  assert.equal(decision.action, 'report');
  const docs = [{ path: 'README.md', line_start: 1, line_end: 1, commit }];
  decision.report.tech_stack = [
    { technology: 'TypeScript', role: '实现', confidence: 'verified', evidence: docs },
  ];
  decision.report.architecture.modules = [
    { name: '入口', responsibility: '处理输入', evidence: [] },
  ];
  const failures = fieldSupportIssues(decision.report);
  assert.deepEqual(
    failures.map(({ path, code }) => [path, code]),
    [
      ['report.tech_stack.0.evidence', 'evidence_insufficient'],
      ['report.architecture.modules.0.evidence', 'evidence_insufficient'],
    ],
  );
  const source = [{ ...docs[0]!, path: 'src/index.ts' }];
  decision.report.tech_stack[0]!.evidence = source;
  decision.report.architecture.modules[0]!.evidence = source;
  assert.deepEqual(fieldSupportIssues(decision.report), []);
});

test('DSH 显式严格取证模式可在同一会话内修复报告', async (t) => {
  const f = await fixture(t);
  const { model: unused, ...base } = options(f, async () => {
    throw new Error('unused');
  });
  void unused;
  const commit = (await execute('git', ['-C', f.checkout, 'rev-parse', 'HEAD'])).stdout.trim();
  let runs = 0;
  const calls: { op: string; args: unknown }[] = [];
  const feedback: string[] = [];
  const metadata: ModelRunMetadata[] = [];
  const result = await analyzeRepository({
    ...base,
    env: { OPENCODE_API_KEY: 'offline' },
    onMetadata: (m) => metadata.push(m),
    sessionFactory: (config) =>
      createRepositorySession({
        ...config,
        harnessFactory: (launch) => ({
          async run(prompt) {
            runs++;
            assert.match(String(prompt), /repository_report/);
            assert.match(String(prompt), /字段取证计划/);
            assert.match(String(prompt), /"candidatePaths":\["src\/index.ts"/);
            assert.doesNotMatch(String(prompt), /Decision schema:/);
            const original = report(
              'fixture\n' + JSON.stringify({ repository: { commit }, task: f.context.request }),
              ['src/index.ts'],
            );
            assert.equal(original.action, 'report');
            if (original.action !== 'report') throw new Error('invalid fixture');
            const { target_users: targetUsers, ...incompleteSummary } = original.report.summary;
            const candidate = {
              ...original,
              report: {
                ...original.report,
                summary: incompleteSummary,
                content_handoff: {
                  ...original.report.content_handoff,
                  key_takeaways: [],
                  positioning: null,
                  highlights: [],
                },
              },
            };
            const operations = [
              { op: 'read', args: { path: 'src/index.ts', start: 1, end: 2 } },
              { op: 'tree', args: { path: 'src' } },
              { op: 'report', args: { submission: JSON.stringify(candidate) } },
              {
                op: 'repair',
                args: {
                  patches: JSON.stringify([
                    { path: 'report.summary.target_users', value: targetUsers },
                  ]),
                },
              },
              {
                op: 'repair',
                args: {
                  patches: JSON.stringify([
                    {
                      path: 'report.content_handoff.key_takeaways',
                      value: [original.report.findings[0]!.claim],
                    },
                  ]),
                },
              },
            ];
            for (const operation of operations) {
              calls.push(operation);
              const response = await fetch(launch!.env!.REPOSITORY_HOST_URL!, {
                method: 'POST',
                headers: { authorization: 'Bearer ' + launch!.env!.REPOSITORY_HOST_TOKEN },
                body: JSON.stringify(operation),
              });
              feedback.push(await response.text());
            }
            return {
              sessionId: 'test',
              finalResponse: '',
              finishReason: 'completed',
              events: [],
              notifications: [],
            };
          },
          async close() {},
        }),
      }),
  });
  assert.equal(runs, 1);
  // Directory listings are exploration, not metered reads: only the single read counts.
  assert.equal(result.readingBudget.readCalls, 1);
  assert.equal((await f.web.getRecords()).materials.length, 1);
  assert.match(feedback[0]!, /src\/index\.ts/);
  assert.match(feedback[1]!, /src/);
  assert.deepEqual(JSON.parse(JSON.parse(feedback[2]!).text).issues[0], {
    path: 'report.summary.target_users',
    code: 'missing_field',
    message: '缺少必填字段。',
  });
  assert.match(feedback[3]!, /handoff_required/);
  assert.deepEqual(JSON.parse(JSON.parse(feedback[4]!).text), { accepted: true });
  assert.deepEqual(
    calls.map((call) => call.op),
    ['read', 'tree', 'report', 'repair', 'repair'],
  );
  assert.equal(metadata.length, 1);
  assert.equal(metadata[0]!.structuredToolCalls, 5);
  const saved = await diagnostics(f);
  assert.equal(saved.outcome, 'completed');
  assert.equal(saved.modelRuns[0].phase, 'dsh');
  assert.equal(result.report.summary.target_users, '开发者');
});

test('DSH 默认按 Schema 接受完整报告，不要求登记引用来源', async (t) => {
  const f = await fixture(t);
  const { model: _model, ...base } = options(f, async () => {
    throw new Error('unused');
  });
  void _model;
  const commit = (await execute('git', ['-C', f.checkout, 'rev-parse', 'HEAD'])).stdout.trim();
  const outcome = await analyzeRepository({
    ...base,
    strictEvidenceReport: false,
    env: { OPENCODE_API_KEY: 'offline', REPOSITORY_GRAPHIFY_ENABLED: '0' },
    sessionFactory: (config) =>
      createRepositorySession({
        ...config,
        harnessFactory: (launch) => ({
          async run(prompt) {
            assert.match(String(prompt), /报告只做 Schema 校验/);
            const decision = report(
              'fixture\n' +
                JSON.stringify({
                  repository: { commit },
                  task: f.context.request,
                }),
              ['never-read.ts'],
            );
            assert.equal(decision.action, 'report');
            const response = await fetch(launch!.env!.REPOSITORY_HOST_URL!, {
              method: 'POST',
              headers: { authorization: 'Bearer ' + launch!.env!.REPOSITORY_HOST_TOKEN },
              body: JSON.stringify({
                op: 'report',
                args: { submission: JSON.stringify(decision) },
              }),
            });
            const body = (await response.json()) as { text: string };
            assert.deepEqual(JSON.parse(body.text), { accepted: true });
            return {
              sessionId: 'schema-only',
              finalResponse: '',
              finishReason: 'completed',
              events: [],
              notifications: [],
            };
          },
          async close() {},
        }),
      }),
  });
  assert.equal(outcome.delivery?.status, 'complete');
  assert.equal(outcome.report.findings[0]!.evidence[0]!.path, 'never-read.ts');
  assert.deepEqual((await f.web.getRecords()).materials, []);
});

test('数据库断点传入后仍拒绝复用不同 commit 或不匹配哈希的窗口', async (t) => {
  const f = await fixture(t);
  const captured: RepositoryResumeCheckpoint[] = [];
  let calls = 0;
  await analyzeRepository({
    ...options(f, async (prompt) =>
      ++calls === 1
        ? { action: 'read', path: 'src/index.ts', start: 1, end: 1 }
        : report(prompt, ['src/index.ts']),
    ),
    strictEvidenceReport: false,
    persistCheckpoint: async (checkpoint) => {
      captured.push(checkpoint);
    },
  });
  const checkpoint = captured.at(-1)!;
  assert.equal(checkpoint.windows.length, 1);
  for (const mismatch of ['commit', 'sha256']) {
    const context = structuredClone(f.context);
    context.execution.attemptId = randomUUID();
    context.authorization.id = randomUUID();
    const web = createResearchWebController({
      config: { ...f.web.config, root: join(f.root, mismatch) },
    });
    t.after(() => web.close());
    await web.bind(context);
    const resumeCheckpoint = structuredClone(checkpoint);
    if (mismatch === 'commit') resumeCheckpoint.commit = '0'.repeat(40);
    else resumeCheckpoint.windows[0]!.sha256 = '0'.repeat(64);
    await analyzeRepository({
      ...options(f, async (prompt) => {
        assert.doesNotMatch(JSON.stringify(input(prompt).events), /restore_checkpoint/);
        return report(prompt, []);
      }),
      context,
      web,
      resumeCheckpoint,
      strictEvidenceReport: false,
    });
    assert.deepEqual((await web.getRecords()).materials, []);
  }
});

test('DSH saves a verified partial report at the model limit and resumes the same commit', async (t) => {
  const f = await fixture(t);
  const path = 'src/large.ts';
  const filler = '// ' + 'a'.repeat(93) + '\r\n';
  const line = 12_001;
  await writeFile(
    join(f.checkout, path),
    filler.repeat(line - 1) + 'export const largeValue = 42;\r\n',
  );
  await execute('git', ['-C', f.checkout, 'add', path]);
  await execute('git', [
    '-C',
    f.checkout,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '-qm',
    'large source',
  ]);
  const commit = (await execute('git', ['-C', f.checkout, 'rev-parse', 'HEAD'])).stdout.trim();
  const { model: _, ...base } = options(f, async () => {
    throw new Error('unused');
  });
  void _;
  const makeReport = (context: ResearchContext) => {
    const decision = report(
      'fixture\n' + JSON.stringify({ repository: { commit }, task: context.request }),
      [path],
    );
    assert.equal(decision.action, 'report');
    decision.report.findings[0]!.claim = '模块导出常量。';
    decision.report.content_handoff.positioning = null;
    decision.report.content_handoff.highlights = [];
    decision.report.content_handoff.reusable_ideas = [];
    const wire: unknown = decision;
    Object.assign(decision.report.content_handoff, { key_takeaways: [0] });
    return { decision, wire };
  };
  const first = await analyzeRepository({
    ...base,
    env: { OPENCODE_API_KEY: 'offline', REPOSITORY_GRAPHIFY_ENABLED: '0' },
    sessionFactory: (config) =>
      createRepositorySession({
        ...config,
        harnessFactory: (launch) => ({
          async run(_, { onNotification } = {}) {
            const call = async (op: string, args: unknown) => {
              const response = await fetch(launch!.env!.REPOSITORY_HOST_URL!, {
                method: 'POST',
                headers: { authorization: 'Bearer ' + launch!.env!.REPOSITORY_HOST_TOKEN },
                body: JSON.stringify({ op, args }),
              });
              assert.equal(response.status, 200);
              return ((await response.json()) as { text: string }).text;
            };
            const read = await call('read', { path, symbol: 'largeValue', after: 0 });
            assert.match(read, /12001 \| export const largeValue = 42;/);
            const meta = JSON.parse(read.trimEnd().split('\n').at(-1)!);
            const coverage = JSON.parse(await call('status', {})).fieldCoverage;
            const beforeReport = coverage.find(
              (field: { questionId?: string }) =>
                field.questionId === f.context.request.questions[0]!.id,
            );
            assert.equal(beforeReport.status, 'collecting');
            assert.deepEqual(beforeReport.materialIds, []);
            const { decision, wire } = makeReport(f.context);
            Object.assign(decision.report.findings[0]!, {
              evidence: [{ evidence_id: meta.evidence_id, line_start: line, line_end: line }],
            });
            decision.answers[0]!.gap = '还需要定位入口。';
            decision.nextReads = [{ path: 'src/index.ts', start: 1, end: 2 }];
            const result = JSON.parse(await call('report', { submission: JSON.stringify(wire) }));
            assert.equal(result.issues[0].code, 'continue_research');
            assert.equal(result.fieldCoverage[0].status, 'insufficient');
            assert.equal(result.fieldCoverage[0].priority, 'core');
            assert.ok(result.fieldCoverage[0].nextPaths.includes('src/index.ts'));
            for (let seq = 1; seq <= base.maxTurns - 2; seq++)
              onNotification?.({
                method: 'session.event',
                params: { sessionId: 'fixture', event: { seq, type: 'step/start', data: {} } },
              } as never);
            assert.equal(
              JSON.parse(await call('read', decision.nextReads[0])).error,
              'FINALIZE_REPORT',
            );
            return {
              sessionId: 'fixture',
              finalResponse: '',
              finishReason: 'max-tokens',
              events: [],
              notifications: [],
            };
          },
          async close() {},
        }),
      }),
  });
  assert.equal(first.readingBudget.stopReason, 'model_turn_limit');
  const saved = await diagnostics(f);
  assert.equal(saved.fieldCoverage.fields[0].status, 'budget_blocked');
  assert.equal(saved.fieldCoverage.fields[0].canContinue, false);
  const proof = saved.fieldCoverage.windows.find(
    (window: { path: string }) => window.path === path,
  );
  assert.equal(proof.commit, commit);
  assert.match(proof.sha256, /^[a-f0-9]{64}$/);
  assert.equal(first.report.findings[0]!.evidence[0]!.line_start, line);
  assert.equal(first.report.content_handoff.key_takeaways[0], '模块导出常量。');
  const firstRecords = await f.web.getRecords();
  const extracted = convertRepositoryResearch(
    first,
    firstRecords.materials,
    firstRecords.sources,
    f.context.request.questions,
  );
  assert.equal(extracted.gaps[0]!.severity, 'core');

  const context = structuredClone(f.context);
  context.execution.attemptId = randomUUID();
  context.execution.stepId = randomUUID();
  context.authorization.id = randomUUID();
  context.request.questions[0]!.id = 'new-question-id';
  const web = createResearchWebController({ config: f.web.config });
  t.after(() => web.close());
  await web.bind(context);
  const resumed = await analyzeRepository({
    ...base,
    context,
    web,
    env: { OPENCODE_API_KEY: 'offline', REPOSITORY_GRAPHIFY_ENABLED: '0' },
    sessionFactory: (config) =>
      createRepositorySession({
        ...config,
        harnessFactory: () => ({
          async run(prompt) {
            assert.match(String(prompt), /new-question-id/);
            assert.match(String(prompt), /已验证续查状态/);
            assert.doesNotMatch(String(prompt), /export const largeValue/);
            return {
              sessionId: 'resumed',
              finalResponse: '',
              finishReason: 'completed',
              events: [],
              notifications: [],
            };
          },
          async close() {},
        }),
      }),
  });
  assert.equal(resumed.answers[0]!.questionId, 'new-question-id');
  assert.equal(resumed.report.findings[0]!.status, 'verified');
  assert.equal(resumed.readingBudget.linesReturned, 0);
  assert.equal((await web.getRecords()).materials[0]!.repositoryLocation!.path, path);
});

test('无 README 的仓库仍读取跨文件实现，保存 commit、行号、实测阅读预算和报告，不执行安装脚本', async (t) => {
  const f = await fixture(t);
  let turn = 0;
  const research = await analyzeRepository(
    options(f, async (prompt) => {
      if (turn++ < 2)
        return {
          action: 'read',
          path: turn === 1 ? 'src/index.ts' : 'src/value.ts',
          start: 1,
          end: 2,
        };
      return report(prompt);
    }),
  );
  const records = await f.web.getRecords();
  assert.equal(records.materials.length, 2);
  assert.equal(research.readingBudget.filesRead, 2);
  assert.equal(research.readingBudget.linesReturned, 3);
  const converted = convertRepositoryResearch(
    research,
    records.materials,
    records.sources,
    f.context.request.questions,
  );
  assert.equal(converted.claims[0]!.evidenceIds.length, 2);
  assert.equal(converted.claims[0]!.verificationStatus, 'verified');
  assert.deepEqual(converted.analysis.contentHandoff.positioning!.claimIds, [
    converted.claims[0]!.id,
  ]);
  assert.equal(converted.analysis.contentHandoff.highlights![0]!.readerValue, '便于理解调用关系。');
  const unsupported = structuredClone(research);
  unsupported.report.content_handoff.highlights![0]!.finding_indexes = [999];
  assert.throws(
    () =>
      convertRepositoryResearch(
        unsupported,
        records.materials,
        records.sources,
        f.context.request.questions,
      ),
    /unknown finding/,
  );
  const fabricated = structuredClone(research);
  fabricated.report.content_handoff.key_takeaways = ['没有来源的新结论'];
  assert.throws(
    () =>
      convertRepositoryResearch(
        fabricated,
        records.materials,
        records.sources,
        f.context.request.questions,
      ),
    /known finding/,
  );
  assert.ok(
    converted.evidence.every(
      (e) => e.locator.kind === 'repository' && e.locator.commit === research.snapshot.commit,
    ),
  );
  const dirs = await readdir(join(f.web.config.root, 'repository-reports'));
  const saved = JSON.parse(
    await readFile(join(f.web.config.root, 'repository-reports', dirs[0]!, 'report.json'), 'utf8'),
  );
  assert.equal(saved.reading_budget.files_read, 2);
  assert.match(
    await readFile(join(f.web.config.root, 'repository-reports', dirs[0]!, 'report.md'), 'utf8'),
    /42|入口/,
  );
  await assert.rejects(readFile(join(f.checkout, 'SHOULD_NOT_RUN')));
});

test('DSH 仓库工具默认持续取证超过旧分段额度，调用方 Skill 文本不进入任务', async (t) => {
  const f = await fixture(t);
  const paths = Array.from({ length: 9 }, (_, index) => `src/part-${index}.ts`);
  for (const path of paths) await writeFile(join(f.checkout, path), 'export const value = 42;\n');
  let turn = 0;
  const research = await analyzeRepository({
    ...options(f, async (prompt) => {
      assert.doesNotMatch(
        prompt,
        /FORBIDDEN_SKILL_TEXT|skill-reference|GitHub Repository Analyzer/,
      );
      if (turn < paths.length) return { action: 'read', path: paths[turn++]!, start: 1, end: 1 };
      const decision = report(prompt, [paths[0]!]);
      if (decision.action !== 'report') throw new Error('fixture');
      decision.report.findings[0]!.claim = '模块导出常量。';
      decision.report.content_handoff.key_takeaways = ['模块导出常量。'];
      return decision;
    }),
    instructions: 'FORBIDDEN_SKILL_TEXT',
    maxTurns: 12,
  });
  assert.equal(research.readingBudget.filesRead, 9);
  assert.equal(research.readingBudget.expansions, 0);
  // 授权未给 readingLimits 时执行侧仍按后端默认上限工作，不能退化成“不限”。
  assert.equal((await diagnostics(f)).budget.hard.files, 24);
});

test('报告不能引用存在但未读取的文件；纠正后才接受', async (t) => {
  const f = await fixture(t);
  let turn = 0;
  const research = await analyzeRepository(
    options(f, async (prompt) => {
      if (++turn === 1) return { action: 'read', path: 'src/index.ts', start: 1, end: 2 };
      if (turn === 2) return report(prompt);
      assert.match(JSON.stringify(input(prompt).events), /Unread evidence/);
      assert.match(
        JSON.stringify(input(prompt).events),
        /"read":\{"path":"src\/value.ts","start":1,"end":1\}/,
      );
      const corrected = report(prompt, ['src/index.ts']);
      if (corrected.action !== 'report') throw new Error('fixture');
      return {
        action: 'repair',
        patches: [
          { path: 'report.findings.0.evidence', value: corrected.report.findings[0]!.evidence },
        ],
      };
    }),
  );
  assert.equal(turn, 3);
  assert.equal(research.readingBudget.filesRead, 1);
});

test('硬预算拒绝继续读取，保留失败记录并要求基于已读证据结束报告', async (t) => {
  const f = await fixture(t);
  f.context.runtimeContext.repositoryAnalysis!.readingLimits = {
    maxFiles: 1,
    maxLines: 1,
    maxEstimatedTokens: 500,
    maxMinutes: 1,
  };
  // A context is frozen at bind; use a new controller for this authorization.
  const web = createResearchWebController({
    config: { ...f.web.config, root: join(f.root, 'limited') },
  });
  t.after(() => web.close());
  await web.bind(f.context);
  let turn = 0;
  const research = await analyzeRepository({
    ...options(f, async (prompt) => {
      if (++turn === 1) return { action: 'read', path: 'src/index.ts', start: 1, end: 1 };
      if (turn === 2) return { action: 'read', path: 'src/value.ts', start: 1, end: 1 };
      assert.equal(JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)).phase, 'report');
      return report(prompt, ['src/index.ts']);
    }),
    web,
  });
  assert.equal(research.readingBudget.filesRead, 1);
  assert.equal((await web.getRecords()).toolAttempts.at(-1)!.status, 'failed');
});

function request(c: ResearchContext, root: string): AgentRunRequest {
  const { root: _root, ...webConfig } = readResearchWebConfig({ RESEARCH_WEB_ROOT: root });
  void _root;
  return AgentRunRequestSchema.parse({
    protocolVersion: 1,
    runId: randomUUID(),
    lease: { executorId: randomUUID(), claimToken: randomUUID(), generation: 1 },
    context: {
      schemaVersion: '2.0',
      execution: { ...c.execution, stepId: randomUUID() },
      sourceMode: 'readme_only',
      trigger: 'project_selected',
      hotList: null,
      selectedProject: c.selectedProject,
      task: { title: '仓库分析', originalRequest: '分析项目架构。', referenceInputs: [] },
      clarifications: [],
      accountContext: {
        accountId: null,
        description: null,
        defaultAudience: null,
        defaultTone: null,
        prohibitions: [],
      },
      memoryContext: [],
      researchContext: {
        authorizationId: c.authorization.id,
        authorizationUsed: false,
        acceptedResultIds: [],
        inputs: {
          stepId: c.execution.stepId,
          mode: 'initial',
          contentContext: c.contentContext,
          referenceMaterials: c.referenceMaterials,
          supplementScope: null,
          runtimeContext: c.runtimeContext,
        },
      },
      runtimePolicy: {
        stage: 'D9',
        allowedSubagents: [],
        configVersion: 1,
        promptVersion: SUPERVISOR_PROMPT_VERSION,
        toolPolicyVersion: SUPERVISOR_TOOL_POLICY_VERSION,
      },
      contextSelection: { includedRefs: [], omitted: [] },
    },
    limits: {
      timeoutMs: 30000,
      maxTurns: 8,
      maxBudgetUsd: null,
      maxOutputTokens: 16384,
      maxOutputAttempts: 3,
    },
    maxTotalTokens: null,
    acceptedResearchResults: [],
    research: {
      webConfig,
      scope: {
        schemaVersion: '1.0',
        taskId: c.execution.taskId,
        attemptId: c.execution.attemptId,
        generation: 1,
        selection: c.selectedProject,
        mode: 'initial',
        baseResult: null,
        taskInput: {
          title: '仓库分析',
          originalRequest: '分析项目架构。',
          referenceInputs: [],
          inputRevision: 1,
          clarifications: [],
          sha256: 'a'.repeat(64),
        },
        researchMethod: {
          repositoryExecutor: 'dsh',
          promptVersion: RESEARCH_SOURCE_PROMPT_VERSION,
          toolPolicyVersion: c.runtimeContext.toolPolicyVersion,
          configVersion: 1,
          skills: loadResearchProcessingSkills().map((s) => ({
            ...s.metadata,
            contentSha256: s.contentSha256,
          })),
          limits: c.runtimeContext.limits,
        },
        sourcePlan: {
          repositoryAnalysis: c.runtimeContext.repositoryAnalysis,
          mode: 'readme_only',
          records: [],
          readmeSourceId: null,
          skipSourceIds: [],
          continueWithAvailable: false,
        },
        supplementScope: null,
        submissionId: null,
        submissionRecordCount: 0,
        materialRefs: [],
        sources: {
          repositoryUrl: c.selectedProject.repositoryUrl,
          requiredSearchSites: [],
          officialSites: [],
        },
        tools: REPOSITORY_TOOLS,
        budget: {
          taskId: c.execution.taskId,
          maxCostMicrosCny: null,
          maxCalls: 50,
          maxTokens: null,
          pricing: {
            version: 'offline',
            inputMicrosCnyPerMillion: 0,
            outputMicrosCnyPerMillion: 0,
          },
        },
      },
    },
  });
}

test('正式资料工作流委派仓库执行器：无 README 仍进入 Content，保留分析并拒绝篡改证据', async (t) => {
  const f = await fixture(t);
  const callbacks: ResearchExecutionCallback[] = [];
  let turn = 0;
  const req = request(f.context, f.root);
  const result = await runResearchWorkflow({
    request: req,
    env: { ...process.env, RESEARCH_WEB_ROOT: join(f.root, 'workflow') },
    signal: new AbortController().signal,
    checkRun: async () => {},
    callback: async (v) => {
      callbacks.push(ResearchExecutionCallbackSchema.parse(v));
      return { accepted: true, execute: true };
    },
    repositoryLocalCheckout: f.checkout,
    repositoryModel: async (prompt) => {
      assert.match(prompt, /研究指定仓库并回答每个任务问题/);
      assert.doesNotMatch(prompt, /GitHub Repository Analyzer|skill-reference|reading-budget.mjs/);
      if (turn++ < 2)
        return {
          action: 'read',
          path: turn === 1 ? 'src/index.ts' : 'src/value.ts',
          start: 1,
          end: 2,
        };
      return report(prompt);
    },
  });
  assert.equal(result.output.decision, 'ready_for_content', JSON.stringify(result));
  const analyzed = validateResearchExtractionResult(result.researchResults.at(-1));
  assert.equal(analyzed.extraction.repositoryAnalysis!.readingBudget.filesRead, 2);
  if (result.output.decision !== 'ready_for_content') throw new Error('expected ready');
  analyzed.extraction.repositoryAnalysis!.snapshot.projectMetadata = {
    stars: 50800,
    primaryLanguage: 'TypeScript',
    sourceUrl: 'https://api.github.com/repos/owner/project',
    capturedAt: new Date().toISOString(),
    missingReason: null,
  };
  const handoff = buildContentHandoff(analyzed, result.output.contentBrief);
  assert.equal(handoff.highlights[0]!.title, '模块分工');
  assert.equal(handoff.positioning!.outputs, '常量值');
  assert.equal(handoff.projectMetadata.stars, 50800);
  assert.equal(handoff.projectMetadata.primaryLanguage, 'TypeScript');
  assert.ok(!('materials' in handoff));
  validateSupervisorDecision(result.output, req.context, result.researchResults);
  const modified = structuredClone(analyzed);
  const e = modified.extraction.evidence[0]!;
  assert.equal(e.locator.kind, 'repository');
  if (e.locator.kind === 'repository') e.locator.lineEnd += 10;
  assert.throws(() => validateResearchExtractionResult(modified), /REPOSITORY_EVIDENCE_INVALID/);
  assert.ok(callbacks.some((c) => c.operation === 'registry' && c.snapshot.repositorySnapshot));
  assert.equal(result.metadata.researchDispatched, true);
});

test('模型分析失败仍保存已经读取的源码，返回可重试分析状态', async (t) => {
  const f = await fixture(t);
  const req = request(f.context, f.root);
  const callbacks: ResearchExecutionCallback[] = [];
  let turn = 0;
  const result = await runResearchWorkflow({
    request: req,
    env: { ...process.env, RESEARCH_WEB_ROOT: join(f.root, 'failed') },
    signal: new AbortController().signal,
    checkRun: async () => {},
    callback: async (v) => {
      callbacks.push(ResearchExecutionCallbackSchema.parse(v));
      return { accepted: true, execute: true };
    },
    repositoryLocalCheckout: f.checkout,
    repositoryModel: async () => {
      if (turn++ === 0) return { action: 'read', path: 'src/index.ts', start: 1, end: 2 };
      throw new Error('offline model failure');
    },
  });
  assert.equal(result.output.decision, 'analysis_failed');
  assert.equal(result.researchResults.at(-1)!.materials.length, 1);
  assert.ok(callbacks.some((c) => c.operation === 'analysis_failure'));
  assert.ok(result.researchResults.at(-1)!.warnings.some((w) => w.code === 'ANALYSIS_FAILED'));
});

for (const readSource of [true, false]) {
  test(`DSH 没有提交报告时${readSource ? '使用已读源码交接 Content' : '没有源码则等待重试'}`, async (t) => {
    const f = await fixture(t);
    const req = request(f.context, f.root);
    const result = await runResearchWorkflow({
      request: req,
      env: {
        OPENCODE_API_KEY: 'offline',
        REPOSITORY_GRAPHIFY_ENABLED: '0',
        RESEARCH_WEB_ROOT: join(f.root, 'interrupted'),
      },
      signal: new AbortController().signal,
      checkRun: async () => {},
      callback: async () => ({ accepted: true, execute: true }),
      repositoryLocalCheckout: f.checkout,
      repositorySessionFactory: (config) =>
        createRepositorySession({
          ...config,
          harnessFactory: (launch) => ({
            async run() {
              if (readSource) {
                const response = await fetch(launch!.env!.REPOSITORY_HOST_URL!, {
                  method: 'POST',
                  headers: { authorization: 'Bearer ' + launch!.env!.REPOSITORY_HOST_TOKEN },
                  body: JSON.stringify({
                    op: 'read',
                    args: { path: 'src/index.ts', start: 1, end: 2 },
                  }),
                });
                assert.equal(response.status, 200);
                assert.match(await response.text(), /export const getAnswer/);
              }
              throw new Error('offline model transport interrupted');
            },
            async close() {},
          }),
        }),
    });
    assert.equal(result.output.decision, readSource ? 'ready_for_content' : 'retry_research');
    const analyzed = validateResearchExtractionResult(result.researchResults.at(-1));
    assert.ok(analyzed.extraction.gaps.length);
    assert.ok(analyzed.extraction.questions.every((question) => question.status === 'unanswered'));
    if (result.output.decision === 'ready_for_content') {
      validateSupervisorDecision(result.output, req.context, result.researchResults);
      const handoff = buildContentHandoff(analyzed, result.output.contentBrief);
      assert.equal(handoff.claims.length, 1);
      assert.equal(handoff.evidence[0]!.excerpt, analyzed.materials[0]!.content);
      assert.deepEqual(
        handoff.gaps.map((gap) => gap.severity),
        analyzed.extraction.gaps.map((gap) => gap.severity),
      );
    } else {
      assert.equal(analyzed.extraction.claims.length, 0);
    }
  });
}

test('全部问题仅有研究缺口时允许空交接，并由正常工作流阻止 Content', async (t) => {
  const f = await fixture(t);
  let turn = 0;
  const result = await runResearchWorkflow({
    request: request(f.context, f.root),
    env: { ...process.env, RESEARCH_WEB_ROOT: join(f.root, 'only-gaps') },
    signal: new AbortController().signal,
    checkRun: async () => {},
    callback: async () => ({ accepted: true, execute: true }),
    repositoryLocalCheckout: f.checkout,
    repositoryModel: async (prompt) => {
      if (turn++ === 0) return { action: 'read', path: 'src/index.ts', start: 1, end: 2 };
      const decision = report(String(prompt), ['src/index.ts']);
      if (decision.action !== 'report') throw new Error('fixture');
      decision.report.findings = [
        { claim: '尚未取得足够证据回答研究问题。', status: 'unknown', rationale: '', evidence: [] },
      ];
      decision.report.content_handoff = {
        audience: '开发者',
        key_takeaways: [],
        reusable_ideas: [],
        do_not_claim: ['尚未验证入口到输出的调用关系。'],
        positioning: null,
        highlights: [],
      };
      decision.answers = decision.answers.map((answer) => ({
        ...answer,
        findingIndexes: [],
        gap: '尚未读取值模块及其他实现，无法回答本问题。',
      }));
      return decision;
    },
  });
  assert.equal(
    result.output.decision,
    'retry_research',
    JSON.stringify(result.researchResults.at(-1)?.warnings),
  );
  const analyzed = validateResearchExtractionResult(result.researchResults.at(-1));
  assert.equal(turn, 2);
  assert.equal(analyzed.extraction.status, 'partial');
  assert.equal(analyzed.extraction.claims.length, 0);
  assert.equal(analyzed.extraction.gaps.length, analyzed.extraction.questions.length);
  assert.equal(analyzed.extraction.repositoryAnalysis!.contentHandoff.keyTakeaways.length, 0);
  assert.ok(
    analyzed.extraction.sections.every((section) => section.status === 'insufficient_evidence'),
  );
});

for (const core of [true, false]) {
  test(`未解${core ? '核心' : '非核心'}问题自动接受缺口并交接 Content（缺口保留为排除项）`, async (t) => {
    const f = await fixture(t);
    const req = request(f.context, f.root);
    let turn = 0;
    const result = await runResearchWorkflow({
      request: req,
      env: { ...process.env, RESEARCH_WEB_ROOT: join(f.root, 'gaps') },
      signal: new AbortController().signal,
      checkRun: async () => {},
      callback: async () => ({ accepted: true, execute: true }),
      repositoryLocalCheckout: f.checkout,
      repositoryModel: async (prompt) => {
        if (turn++ < 2)
          return {
            action: 'read',
            path: turn === 1 ? 'src/index.ts' : 'src/value.ts',
            start: 1,
            end: 2,
          };
        const decision = report(prompt);
        if (decision.action !== 'report') throw new Error('fixture');
        const question = input(prompt).task.questions.find((q) =>
          core ? q.severity === 'core' : q.severity === 'noncritical',
        )!;
        const a = decision.answers.find((a) => a.questionId === question.id)!;
        a.findingIndexes = [];
        a.gap = '尚未检查该问题所需的错误处理路径。';
        return decision;
      },
    });
    const analyzed = validateResearchExtractionResult(result.researchResults.at(-1));
    assert.equal(analyzed.extraction.status, 'partial');
    assert.equal(
      result.output.decision,
      'ready_for_content',
      JSON.stringify(result.researchResults.at(-1)?.warnings),
    );
    if (result.output.decision !== 'ready_for_content') assert.fail('expected gap handoff');
    assert.equal(
      result.output.contentBrief.exclusions.some(
        (exclusion) => exclusion.researchGapId === analyzed.extraction.gaps[0]!.id,
      ),
      true,
    );
    validateSupervisorDecision(result.output, req.context, result.researchResults);
  });
}

test('仓库内不可得的核心缺口转为内容生成补充，不再阻塞交接', async (t) => {
  const f = await fixture(t);
  const req = request(f.context, f.root);
  let turn = 0;
  const result = await runResearchWorkflow({
    request: req,
    env: { ...process.env, RESEARCH_WEB_ROOT: join(f.root, 'gaps') },
    signal: new AbortController().signal,
    checkRun: async () => {},
    callback: async () => ({ accepted: true, execute: true }),
    repositoryLocalCheckout: f.checkout,
    repositoryModel: async (prompt) => {
      if (turn++ < 2)
        return {
          action: 'read',
          path: turn === 1 ? 'src/index.ts' : 'src/value.ts',
          start: 1,
          end: 2,
        };
      const decision = report(prompt);
      if (decision.action !== 'report') throw new Error('fixture');
      const question = input(prompt).task.questions.find((q) => q.severity === 'core')!;
      const a = decision.answers.find((a) => a.questionId === question.id)!;
      a.findingIndexes = [];
      a.gap = 'README 宣称的 1.0 冻结规范属于宣传声明，仓库内没有可验证的构建产物。';
      a.gapAvailability = 'not_in_repository';
      return decision;
    },
  });
  const analyzed = validateResearchExtractionResult(result.researchResults.at(-1));
  const gap = analyzed.extraction.gaps.find((g) => g.questionIds.length === 1)!;
  assert.equal(analyzed.extraction.status, 'partial');
  assert.equal(gap.severity, 'core');
  assert.equal(gap.availability, 'not_in_repository');
  assert.equal(result.output.decision, 'ready_for_content');
  if (result.output.decision !== 'ready_for_content') assert.fail('expected gap handoff');
  assert.ok(
    result.output.contentBrief.exclusions.some((exclusion) => exclusion.researchGapId === gap.id),
  );
  validateSupervisorDecision(result.output, req.context, result.researchResults);
});

test('两个核心缺口因额度耗尽转为生成补充，拒绝暂停或重试', async (t) => {
  const f = await fixture(t);
  f.context.runtimeContext.repositoryAnalysis!.readingLimits = {
    maxFiles: 6,
    maxLines: 1,
    maxEstimatedTokens: 4000,
    maxMinutes: 25,
  };
  const req = request(f.context, f.root);
  const callbacks: ResearchExecutionCallback[] = [];
  let turn = 0;
  const result = await runResearchWorkflow({
    request: req,
    env: { ...process.env, RESEARCH_WEB_ROOT: join(f.root, 'budget-pause') },
    signal: new AbortController().signal,
    checkRun: async () => {},
    callback: async (value) => {
      callbacks.push(value);
      return { accepted: true, execute: true };
    },
    repositoryLocalCheckout: f.checkout,
    repositoryModel: async (prompt) => {
      if (++turn === 1) return { action: 'read', path: 'src/index.ts', start: 1, end: 1 };
      const decision = report(prompt, ['src/index.ts']);
      if (decision.action !== 'report') throw new Error('fixture');
      const coreIds = new Set(
        input(prompt)
          .task.questions.filter((q) => q.severity === 'core')
          .map((q) => q.id),
      );
      for (const answer of decision.answers)
        if (coreIds.has(answer.questionId)) {
          answer.gap = '当前源码窗口仅支持部分结论。';
        }
      return decision;
    },
  });
  const latest = validateResearchExtractionResult(result.researchResults.at(-1));
  assert.equal(latest.extraction.status, 'partial');
  assert.deepEqual(
    latest.extraction.gaps.map(({ severity, availability }) => [severity, availability]),
    [
      ['core', 'budget_exhausted'],
      ['core', 'budget_exhausted'],
    ],
  );
  assert.equal(callbacks.filter((value) => value.operation === 'result').length, 1);
  assert.equal(callbacks.filter((value) => value.operation === 'analysis_failure').length, 0);
  const { output } = result;
  assert.equal(output.decision, 'ready_for_content', JSON.stringify(latest.warnings));
  if (output.decision !== 'ready_for_content') assert.fail('expected gap handoff');
  assert.equal(output.contentBrief.exclusions.length, latest.extraction.gaps.length);
  validateSupervisorDecision(output, req.context, result.researchResults);

  const { decision: _decision, contentBrief: _brief, ...common } = output;
  void _decision;
  void _brief;
  assert.throws(
    () =>
      validateSupervisorDecision(
        { ...common, decision: 'research_paused', reasonCode: 'RESEARCH_BUDGET_EXHAUSTED' },
        req.context,
        result.researchResults,
      ),
    { code: 'SUPERVISOR_RESEARCH_BUDGET_NOT_EXHAUSTED' },
  );
  assert.throws(
    () =>
      validateSupervisorDecision(
        { ...common, decision: 'retry_research' },
        req.context,
        result.researchResults,
      ),
    { code: 'SUPERVISOR_RESEARCH_RETRY_REQUIRED' },
  );
});

test('文档声明不能提升为源码验证，推断保留理由，未知不变为正向事实', async (t) => {
  const f = await fixture(t, true);
  let turn = 0;
  const paths = ['src/index.ts', 'src/value.ts', 'README.md'];
  const research = await analyzeRepository(
    options(f, async (prompt) => {
      if (++turn <= 3) return { action: 'read', path: paths[turn - 1]!, start: 1, end: 2 };
      if (turn > 4) {
        assert.match(JSON.stringify(input(prompt).events), /verified claim requires code/);
        return {
          action: 'repair',
          patches: [{ path: 'report.findings.1.status', value: 'claimed' }],
        };
      }
      const decision = report(prompt);
      if (decision.action !== 'report') throw new Error('fixture');
      const commit = input(prompt).repository.commit;
      decision.report.findings.push(
        {
          claim: '项目文档宣称自动调度。',
          status: turn === 4 ? 'verified' : 'claimed',
          rationale: '',
          evidence: [{ path: 'README.md', line_start: 2, line_end: 2, commit }],
        },
        {
          claim: '将值模块单独维护可能便于复用。',
          status: 'inferred',
          rationale: '基于模块边界推断，未验证实际复用场景。',
          evidence: [{ path: 'src/value.ts', line_start: 1, line_end: 1, commit }],
        },
        {
          claim: '未知部署错误恢复行为。',
          status: 'unknown',
          rationale: '未检查部署路径。',
          evidence: [],
        },
      );
      if (turn > 4)
        assert.match(JSON.stringify(input(prompt).events), /verified claim requires code/);
      return decision;
    }),
  );
  assert.equal(turn, 5);
  const records = await f.web.getRecords();
  const converted = convertRepositoryResearch(
    research,
    records.materials,
    records.sources,
    f.context.request.questions,
  );
  assert.deepEqual(
    converted.claims.map((c) => c.verificationStatus),
    ['verified', 'claimed', 'inferred'],
  );
  assert.equal(converted.claims[2]!.kind, 'inference');
  assert.match(converted.claims[2]!.rationale!, /未验证/);
  assert.ok(converted.analysis.unknowns.includes('未知部署错误恢复行为。'));
  assert.equal(converted.analysis.contentHandoff.keyTakeaways.length, 1); // Other research findings are not automatically writing highlights.
});

test('相邻读取窗口可以共同支持引用，缺失行或不同 commit 仍被拒绝', async (t) => {
  const f = await fixture(t);
  let turn = 0;
  const research = await analyzeRepository(
    options(f, async (prompt) => {
      if (++turn <= 2) return { action: 'read', path: 'src/index.ts', start: turn, end: turn };
      const decision = report(prompt, ['src/index.ts']);
      if (decision.action !== 'report') throw new Error('fixture');
      decision.report.findings[0]!.evidence[0]!.line_end = 2;
      return decision;
    }),
  );
  const records = await f.web.getRecords();
  const converted = convertRepositoryResearch(
    research,
    records.materials,
    records.sources,
    f.context.request.questions,
  );
  assert.equal(converted.claims[0]!.evidenceIds.length, 2);
  assert.deepEqual(
    converted.evidence.map(
      (e) => e.locator.kind === 'repository' && [e.locator.lineStart, e.locator.lineEnd],
    ),
    [
      [1, 1],
      [2, 2],
    ],
  );
  assert.throws(
    () =>
      convertRepositoryResearch(
        research,
        records.materials.slice(0, 1),
        records.sources,
        f.context.request.questions,
      ),
    /Unread evidence/,
  );
  const changed = structuredClone(records.materials);
  changed[1]!.repositoryLocation!.commit = 'f'.repeat(40);
  assert.throws(
    () =>
      convertRepositoryResearch(research, changed, records.sources, f.context.request.questions),
    /Unread evidence/,
  );
});

test('显式读取上限返回数值和建议范围，缩小窗口后可继续读取', async (t) => {
  const f = await fixture(t);
  await writeFile(
    join(f.checkout, 'README.md'),
    Array.from({ length: 40 }, () => 'a'.repeat(700)).join('\n') + '\n',
  );
  f.context.runtimeContext.repositoryAnalysis!.readingLimits = {
    maxFiles: 20,
    maxLines: 2400,
    maxEstimatedTokens: 1000,
    maxMinutes: 25,
  };
  let turn = 0;
  const research = await analyzeRepository(
    options(f, async (prompt) => {
      turn++;
      if (turn === 1) return { action: 'read', path: 'README.md', start: 1, end: 40 };
      if (turn === 3) return { action: 'read', path: 'README.md', start: 1, end: 2 };
      if (turn === 2) {
        const data = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
        const failure = data.events.at(-1).error;
        assert.equal(failure.code, 'REPOSITORY_HARD_LIMIT');
        assert.equal(failure.limit, 1000);
        assert.equal(failure.used, 0);
        assert.ok(failure.requested > failure.remaining);
        assert.ok(failure.suggestedEnd > 0 && failure.suggestedEnd < 40);
        return {
          action: 'expand',
          question: 'README 的定位声明是什么？',
          reason: '已确认文件范围，需要读取其定位说明。',
        };
      }
      if (turn === 4) return { action: 'read', path: 'src/index.ts', start: 1, end: 2 };
      return report(prompt, ['src/index.ts']);
    }),
  );
  assert.equal(research.readingBudget.expansions, 0);
  const records = await f.web.getRecords();
  assert.equal(records.toolAttempts.filter((c) => c.query === 'README.md:1-40').length, 1);
  assert.equal(
    records.toolAttempts.find((c) => c.status === 'failed')!.errorCode,
    'REPOSITORY_HARD_LIMIT',
  );
  assert.ok(records.materials.some((m) => m.repositoryLocation?.path === 'README.md'));
});

test('额度耗尽的缺口保留核心级别以便续查', async (t) => {
  const f = await fixture(t);
  await writeFile(
    join(f.checkout, 'README.md'),
    Array.from({ length: 40 }, () => 'a'.repeat(700)).join('\n') + '\n',
  );
  f.context.runtimeContext.repositoryAnalysis!.readingLimits = {
    maxFiles: 6,
    maxLines: 600,
    maxEstimatedTokens: 120,
    maxMinutes: 25,
  };
  let turn = 0;
  const research = await analyzeRepository(
    options(f, async (prompt) => {
      turn++;
      if (turn === 1) return { action: 'read', path: 'src/index.ts', start: 1, end: 1 };
      if (turn === 2) return { action: 'read', path: 'README.md', start: 1, end: 40 };
      const data = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
      assert.equal(data.events.at(-1).error.code, 'REPOSITORY_HARD_LIMIT');
      const decision = report(prompt, ['src/index.ts']);
      if (decision.action !== 'report') throw new Error('fixture');
      decision.answers = decision.answers.map((a) => ({
        ...a,
        gap: 'README 的定位声明尚未读完。',
        gapAvailability: 'actionable' as const,
      }));
      return decision;
    }),
  );
  assert.equal(research.readingBudget.exhausted, true);
  const records = await f.web.getRecords();
  const converted = convertRepositoryResearch(
    research,
    records.materials,
    records.sources,
    f.context.request.questions,
  );
  const gap = converted.gaps[0]!;
  assert.equal(gap.availability, 'budget_exhausted');
  assert.equal(gap.severity, 'core');
});

test('条件未改变的重复失败读取不会再次执行，保留诊断并转入报告', async (t) => {
  const f = await fixture(t);
  let turn = 0;
  await analyzeRepository(
    options(f, async (prompt) => {
      if (++turn === 1) return { action: 'read', path: 'src/index.ts', start: 1, end: 2 };
      if (turn <= 3) return { action: 'read', path: 'missing.ts', start: 1, end: 2 };
      assert.match(prompt, /自主选择 tree\/search\/read/);
      assert.match(prompt, /REPOSITORY_SOURCE_NOT_FOUND/);
      return report(prompt, ['src/index.ts']);
    }),
  );
  const records = await f.web.getRecords();
  assert.equal(records.toolAttempts.filter((c) => c.query === 'missing.ts:1-2').length, 1);
  const [key] = await readdir(join(f.web.config.root, 'repository-reports'));
  const saved = JSON.parse(
    await readFile(join(f.web.config.root, 'repository-reports', key!, 'diagnostics.json'), 'utf8'),
  );
  assert.equal(saved.outcome, 'completed');
  assert.ok(saved.events.some((e: { repeated?: boolean }) => e.repeated));
});

test('报告逐字段修正，已验证结论及索引保持不变，诊断保留每次校验原因', async (t) => {
  const f = await fixture(t);
  let turn = 0;
  let original: unknown;
  const research = await analyzeRepository(
    options(f, async (prompt) => {
      if (++turn === 1) return { action: 'read', path: 'src/index.ts', start: 1, end: 2 };
      const data = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
      if (turn === 2) {
        const decision = report(prompt, ['src/index.ts']);
        if (decision.action !== 'report') throw new Error('fixture');
        original = structuredClone(decision.report.findings);
        decision.report.content_handoff.key_takeaways = ['未关联的文案'];
        decision.report.tech_stack = [
          {
            technology: 'TypeScript',
            role: '实现语言',
            confidence: 'verified',
            evidence: [
              { path: 'src/value.ts', line_start: 1, line_end: 1, commit: data.repository.commit },
            ],
          },
        ];
        return decision;
      }
      assert.deepEqual(data.candidate.report.findings, original);
      assert.deepEqual(
        data.issues.map((issue: { path: string }) => issue.path),
        ['report.tech_stack.0.evidence.0', 'report.content_handoff.key_takeaways.0'],
      );
      return {
        action: 'repair',
        patches: [
          {
            path: 'report.tech_stack.0.evidence.0',
            value: data.candidate.report.findings[0].evidence[0],
          },
          {
            path: 'report.content_handoff.key_takeaways.0',
            value: data.candidate.report.findings[0].claim,
          },
        ],
      };
    }),
  );
  assert.equal(turn, 3);
  assert.deepEqual(research.report.findings, original);
  const [key] = await readdir(join(f.web.config.root, 'repository-reports'));
  const saved = JSON.parse(
    await readFile(join(f.web.config.root, 'repository-reports', key!, 'diagnostics.json'), 'utf8'),
  );
  assert.equal(saved.reportAttempts, 2);
  assert.equal(
    saved.events.filter((e: { operation?: string }) => e.operation === 'report_validation').length,
    1,
  );
  assert.deepEqual(saved.candidate.report.findings, original);
});

test('报告修正不能改写已通过的相邻字段，补丁失败时原候选不变', () => {
  const candidate = { report: { findings: [{ claim: '保留结论', rationale: '待修正' }] } };
  const issues = [
    { path: 'report.findings.0.rationale', code: 'rationale_required', message: '说明推理依据' },
  ];
  assert.throws(
    () =>
      repairRepositoryReport(
        candidate,
        [{ path: 'report.findings.0', value: { claim: '篡改结论' } }],
        issues,
      ),
    /只能修改/,
  );
  assert.equal(candidate.report.findings[0]!.claim, '保留结论');
});

test('修正次数耗尽保存候选及字段级诊断，并用明确失败类型返回', async (t) => {
  const f = await fixture(t);
  let turn = 0;
  let failure: RepositoryAnalysisError | undefined;
  await assert.rejects(
    analyzeRepository({
      ...options(f, async (prompt) => {
        if (++turn === 1) return { action: 'read', path: 'src/index.ts', start: 1, end: 2 };
        if (turn === 2) return report(prompt);
        return { action: 'repair', patches: [{ path: 'report.findings.0.evidence', value: [] }] };
      }),
      maxTurns: 4,
    }),
    (error: unknown) => {
      assert.ok(error instanceof RepositoryAnalysisError);
      failure = error;
      return true;
    },
  );
  assert.equal(turn, 4);
  assert.equal(failure!.diagnostic.reason, 'report_invalid');
  assert.equal(failure!.diagnostic.reportAttempts, 3);
  assert.equal(failure!.diagnostic.issues[0]!.path, 'report.findings.0.evidence');
  const saved = JSON.parse(
    await readFile(join(f.web.config.root, failure!.diagnostic.diagnosticKey), 'utf8'),
  );
  assert.equal(saved.outcome, 'failed');
  assert.ok(saved.candidate.report.findings.length);
  assert.equal(saved.issues[0].code, 'evidence_required');
});

test('跨窗口证据通过正式工作流和完整提取契约校验', async (t) => {
  const f = await fixture(t);
  let turn = 0;
  const result = await runResearchWorkflow({
    request: request(f.context, f.root),
    env: { ...process.env, RESEARCH_WEB_ROOT: join(f.root, 'workflow') },
    signal: new AbortController().signal,
    checkRun: async () => {},
    callback: async (value) => {
      ResearchExecutionCallbackSchema.parse(value);
      return { accepted: true, execute: true };
    },
    repositoryLocalCheckout: f.checkout,
    repositoryModel: async (prompt) => {
      if (++turn <= 2) return { action: 'read', path: 'src/index.ts', start: turn, end: turn };
      const decision = report(prompt, ['src/index.ts']);
      if (decision.action !== 'report') throw new Error('fixture');
      decision.report.findings[0]!.evidence[0]!.line_end = 2;
      return decision;
    },
  });
  assert.equal(result.output.decision, 'ready_for_content');
  const accepted = validateResearchExtractionResult(result.researchResults[0]);
  assert.equal(accepted.extraction.evidence.length, 2);
  assert.equal(accepted.extraction.claims[0]!.evidenceIds.length, 2);
});

test('报告不带引用或引用未登记来源也按 Schema 保存，不把无证报告交给 Content', async (t) => {
  const f = await fixture(t);
  const callbacks: ResearchExecutionCallback[] = [];
  let turn = 0;
  const result = await runResearchWorkflow({
    request: request(f.context, f.root),
    env: { ...process.env, RESEARCH_WEB_ROOT: join(f.root, 'workflow') },
    signal: new AbortController().signal,
    checkRun: async () => {},
    callback: async (value) => {
      callbacks.push(ResearchExecutionCallbackSchema.parse(value));
      return { accepted: true, execute: true };
    },
    repositoryLocalCheckout: f.checkout,
    repositoryModel: async (prompt) => {
      if (++turn === 1) return { action: 'read', path: 'src/index.ts', start: 1, end: 2 };
      const decision = report(prompt);
      assert.equal(decision.action, 'report');
      delete (decision.report.findings[0]! as Partial<(typeof decision.report.findings)[number]>)
        .evidence;
      decision.report.tech_stack = [
        {
          technology: 'fixture',
          role: '未核验的说明',
          confidence: 'verified',
          evidence: [
            { path: 'never-read.ts', line_start: 20, line_end: 21, commit: '0'.repeat(40) },
          ],
        },
      ];
      return decision;
    },
  });
  assert.equal(turn, 2);
  assert.equal(result.output.decision, 'retry_research');
  assert.ok(!callbacks.some((c) => c.operation === 'analysis_failure'));
  const saved = callbacks.find((c) => c.operation === 'result');
  assert.ok(saved?.operation === 'result');
  assert.equal(saved.repositoryDelivery?.status, 'complete');
  assert.deepEqual(saved.repositoryDelivery?.decision.report.findings[0]?.evidence, []);
  assert.equal(
    saved.repositoryDelivery?.decision.report.tech_stack[0]?.evidence[0]?.path,
    'never-read.ts',
  );
  assert.equal(
    validateResearchExtractionResult(result.researchResults[0]).extraction.claims.length,
    0,
  );
  assert.ok(result.researchResults[0]!.materials.length);
});

const modelMetadata = (subtype: string): ModelRunMetadata => ({
  model: 'deepseek-v4.1-flash',
  sessionId: null,
  initializedModel: 'deepseek-v4.1-flash',
  resultSubtype: subtype,
  resultIsError: subtype !== 'success',
  apiErrorStatus: null,
  turns: subtype === 'success' ? 1 : 4,
  structuredToolCalls: 0,
  sdkReportedModelNames: ['deepseek-v4.1-flash'],
  stopReasons: subtype === 'success' ? ['end_turn'] : ['max_tokens'],
  modelUsage: [{ model: 'deepseek-v4.1-flash', inputTokens: 100, outputTokens: 10 }],
});
async function diagnostics(f: Awaited<ReturnType<typeof fixture>>) {
  const [key] = await readdir(join(f.web.config.root, 'repository-reports'));
  return JSON.parse(
    await readFile(join(f.web.config.root, 'repository-reports', key!, 'diagnostics.json'), 'utf8'),
  );
}

test('生产宿主的全部仓库脚本采用显式出口，覆盖继承旧代理并保留本机回调绕过', async (t) => {
  const f = await fixture(t);
  const bin = join(f.root, 'bin');
  const log = join(f.root, 'git-env.jsonl');
  await mkdir(bin);
  const git = join(bin, 'git');
  await writeFile(
    git,
    `#!${process.execPath}
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
const keys = ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy','NO_PROXY','no_proxy','NODE_USE_ENV_PROXY'];
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(Object.fromEntries(keys.map(k=>[k,process.env[k]])))+'\\n');
process.stdout.write(execFileSync('git',process.argv.slice(2),{env:{...process.env,PATH:${JSON.stringify(process.env.PATH)}},encoding:'utf8'}));
`,
  );
  await chmod(git, 0o700);
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    AGENT_EGRESS_PROXY: 'http://127.0.0.1:19002',
    HTTP_PROXY: 'http://127.0.0.1:19001',
    HTTPS_PROXY: 'http://127.0.0.1:19001',
    ALL_PROXY: 'socks5://127.0.0.1:19001',
    http_proxy: 'http://127.0.0.1:19001',
    https_proxy: 'http://127.0.0.1:19001',
    all_proxy: 'socks5://127.0.0.1:19001',
    NO_PROXY: 'localhost,127.0.0.1,github.com,api.github.com,example.org',
    no_proxy: '*,localhost,127.0.0.1',
  };
  let turn = 0;
  await analyzeRepository({
    ...options(f, async (prompt) => {
      if (++turn === 1) return { action: 'read', path: 'src/index.ts', start: 1, end: 2 };
      return report(prompt, ['src/index.ts']);
    }),
    env,
  });
  const calls = (await readFile(log, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.ok(calls.length >= 3); // scan, budgeted read and strict report validation all invoke Git.
  for (const call of calls) {
    for (const key of [
      'HTTP_PROXY',
      'HTTPS_PROXY',
      'ALL_PROXY',
      'http_proxy',
      'https_proxy',
      'all_proxy',
    ])
      assert.equal(call[key], env.AGENT_EGRESS_PROXY);
    assert.equal(call.NO_PROXY, 'localhost,127.0.0.1,example.org');
    assert.equal(call.no_proxy, 'localhost,127.0.0.1');
    assert.equal(call.NODE_USE_ENV_PROXY, '1');
  }
  assert.equal(env.https_proxy, 'http://127.0.0.1:19001');
});

test('克隆失败保留扫描阶段及安全根因，零源码时不声称资料或候选报告已保存', async (t) => {
  const f = await fixture(t);
  const bin = join(f.root, 'bin');
  await mkdir(bin);
  const git = join(bin, 'git');
  await writeFile(
    git,
    `#!${process.execPath}
process.stderr.write('fatal: Failed to connect to 127.0.0.1 port 19002 after 0 ms: private-proxy-password\\n');
process.exit(128);
`,
  );
  await chmod(git, 0o700);
  const callbacks: ResearchExecutionCallback[] = [];
  const result = await runResearchWorkflow({
    request: request(f.context, f.root),
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      AGENT_EGRESS_PROXY: 'http://127.0.0.1:19002',
      RESEARCH_WEB_ROOT: f.web.config.root,
    },
    signal: new AbortController().signal,
    checkRun: async () => {},
    callback: async (value) => {
      callbacks.push(ResearchExecutionCallbackSchema.parse(value));
      return { accepted: true, execute: true };
    },
    repositoryModel: async () => {
      throw new Error('扫描失败不能调用模型');
    },
  });
  assert.equal(result.output.decision, 'analysis_failed');
  const failure = callbacks.find((c) => c.operation === 'analysis_failure');
  assert.ok(failure?.operation === 'analysis_failure');
  assert.equal(failure.failure.stage, 'repository_scan');
  assert.equal(failure.failure.code, 'REPOSITORY_SCAN_FAILED');
  const diagnostic = failure.failure.repository!;
  assert.equal(diagnostic.reason, 'scan_failed');
  assert.equal(diagnostic.scanFailure!.code, 'REPOSITORY_PROXY_CONNECTION_FAILED');
  assert.equal(diagnostic.scanFailure!.exitCode, 1);
  const saved = JSON.parse(
    await readFile(join(f.web.config.root, diagnostic.diagnosticKey), 'utf8'),
  );
  assert.equal(saved.turns, 0);
  assert.equal(saved.candidate, null);
  assert.deepEqual(saved.scanFailure, diagnostic.scanFailure);
  const registry = callbacks.filter((c) => c.operation === 'registry').at(-1)!;
  assert.ok(registry.operation === 'registry');
  assert.equal(registry.snapshot.calls.at(-1)!.errorCode, 'REPOSITORY_PROXY_CONNECTION_FAILED');
  assert.equal(result.researchResults[0]!.materials.length, 0);
  const warning = result.researchResults[0]!.warnings.find((w) => w.code === 'ANALYSIS_FAILED')!;
  assert.match(warning.message, /本轮尚未取得仓库源码，模型分析未开始/);
  assert.doesNotMatch(warning.message, /资料已保存|原文已保存|候选报告/);
  assert.doesNotMatch(JSON.stringify([saved, callbacks, result]), /private-proxy-password/);
});

test('生产模型路径分离动作和报告，SDK 内部耗尽后在总轮次内保留取证并恢复交付', async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const metadata: ModelRunMetadata[] = [];
  const structuredQuery: typeof queryStructured = async (prompt, schema, config) => {
    calls++;
    const json = JSON.stringify(z.toJSONSchema(schema));
    const m = modelMetadata(calls === 3 ? 'error_max_turns' : 'success');
    config?.onMetadata?.(m);
    if (calls <= 2) {
      assert.equal(config?.maxOutputTokens, 2048);
      assert.ok(!json.includes('findings'));
      assert.ok(!json.includes('patches'));
      return {
        data: schema.parse(
          calls === 1
            ? { action: 'read', path: 'src/index.ts', start: 1, end: 2 }
            : { action: 'prepare_report' },
        ),
        metadata: m,
      };
    }
    assert.equal(config?.maxOutputTokens, 16384);
    assert.ok(json.includes('findings'));
    assert.ok(!json.includes('prepare_report'));
    assert.ok(!json.includes('patches'));
    if (calls === 3) throw new StructuredModelExecutionError('error_max_turns');
    assert.match(prompt, /model_recovery/);
    return { data: schema.parse(report(prompt, ['src/index.ts'])), metadata: m };
  };
  const { model: _model, ...base } = options(f, async () => {
    throw new Error('unused');
  });
  void _model;
  const result = await analyzeRepository({
    ...base,
    structuredQuery,
    onMetadata: (m) => metadata.push(m),
  });
  assert.equal(calls, 4);
  assert.equal(result.readingBudget.readCalls, 1);
  assert.equal(metadata.length, 4);
  assert.equal((await f.web.getRecords()).materials.length, 1);
  const saved = await diagnostics(f);
  assert.equal(saved.outcome, 'completed');
  assert.equal(saved.modelRecoveries, 1);
  assert.equal(saved.modelRuns[2].metadata.resultSubtype, 'error_max_turns');
  assert.equal(saved.modelRuns[2].phase, 'report');
  assert.equal(saved.reportAttempts, 1);
});

test('局部修正的 SDK 失败后保留完整候选及已验证结论，再次只修错误字段', async (t) => {
  const f = await fixture(t);
  let calls = 0;
  let original: unknown;
  await analyzeRepository(
    options(f, async (prompt) => {
      calls++;
      if (calls === 1) return { action: 'read', path: 'src/index.ts', start: 1, end: 2 };
      if (calls === 2) {
        const decision = report(prompt, ['src/index.ts']);
        if (decision.action !== 'report') throw new Error('fixture');
        original = structuredClone(decision.report.findings);
        decision.report.content_handoff.key_takeaways = ['wrong'];
        return decision;
      }
      if (calls === 3)
        throw new StructuredModelExecutionError('error_max_structured_output_retries');
      const state = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
      assert.deepEqual(state.candidate.report.findings, original);
      assert.equal(JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)).phase, 'repair');
      return {
        action: 'repair',
        patches: [
          {
            path: 'report.content_handoff.key_takeaways.0',
            value: state.candidate.report.findings[0].claim,
          },
        ],
      };
    }),
  );
  const saved = await diagnostics(f);
  assert.equal(saved.reportAttempts, 2);
  assert.equal(saved.modelRecoveries, 1);
  assert.deepEqual(saved.candidate.report.findings, original);
});

test('SDK 失败恢复最多一次，耗尽后明确停止，已读材料和失败诊断仍在', async (t) => {
  const f = await fixture(t);
  let calls = 0;
  await assert.rejects(
    analyzeRepository(
      options(f, async () => {
        if (++calls === 1) return { action: 'read', path: 'src/index.ts', start: 1, end: 2 };
        throw new StructuredModelExecutionError('error_max_turns');
      }),
    ),
    StructuredModelExecutionError,
  );
  assert.equal(calls, 3);
  assert.equal((await f.web.getRecords()).materials.length, 1);
  const saved = await diagnostics(f);
  assert.equal(saved.outcome, 'failed');
  assert.equal(saved.modelRecoveries, 1);
  assert.equal(saved.reportAttempts, 0);
  assert.equal(
    saved.events.filter((e: { operation: string }) => e.operation === 'model_failure').length,
    2,
  );
});

for (const subtype of ['error_during_execution', 'error_max_budget_usd'] as const) {
  test(`不自动恢复 ${subtype}，不额外消耗提供商请求`, async (t) => {
    const f = await fixture(t);
    let calls = 0;
    await assert.rejects(
      analyzeRepository(
        options(f, async () => {
          calls++;
          throw new StructuredModelExecutionError(subtype);
        }),
      ),
      StructuredModelExecutionError,
    );
    assert.equal(calls, 1);
    assert.equal((await diagnostics(f)).modelRecoveries, 0);
  });
}

test('仓库模型失败警告区分执行与校验，不显示 0/0 分块', async (t) => {
  const f = await fixture(t);
  const result = await runResearchWorkflow({
    request: request(f.context, f.root),
    env: { ...process.env, RESEARCH_WEB_ROOT: join(f.root, 'sdk-failed') },
    signal: new AbortController().signal,
    checkRun: async () => {},
    callback: async () => ({ accepted: true, execute: true }),
    repositoryLocalCheckout: f.checkout,
    repositoryModel: async () => {
      throw new StructuredModelExecutionError('error_max_turns');
    },
  });
  assert.equal(result.output.decision, 'analysis_failed');
  const warning = result.researchResults
    .at(-1)!
    .warnings.find((w) => w.code === 'ANALYSIS_FAILED')!;
  assert.match(warning.message, /模型执行未完成/);
  assert.match(warning.message, /error_max_turns/);
  assert.ok(!warning.message.includes('0/0'));
  assert.ok(!warning.message.includes('结构化输出无效'));
});

test('最后一轮 SDK 失败不能突破总轮次上限', async (t) => {
  const f = await fixture(t);
  let calls = 0;
  await assert.rejects(
    analyzeRepository({
      ...options(f, async () => {
        calls++;
        throw new StructuredModelExecutionError('error_max_turns');
      }),
      maxTurns: 1,
    }),
    StructuredModelExecutionError,
  );
  assert.equal(calls, 1);
  assert.equal((await diagnostics(f)).modelRecoveries, 0);
});

test('执行中取消不触发恢复，也不发起第二次模型调用', async (t) => {
  const f = await fixture(t);
  const controller = new AbortController();
  const reason = new Error('user cancellation');
  let calls = 0;
  await assert.rejects(
    analyzeRepository({
      ...options(f, async () => {
        calls++;
        controller.abort(reason);
        throw new StructuredModelExecutionError('error_max_turns');
      }),
      signal: controller.signal,
    }),
    (e) => e === reason,
  );
  assert.equal(calls, 1);
  assert.equal((await diagnostics(f)).modelRecoveries, 0);
});

test('内部轮次耗尽同时伴随提供商余额或认证错误时不启动恢复', async (t) => {
  const f = await fixture(t);
  const { model: _model, ...base } = options(f, async () => {
    throw new Error('unused');
  });
  void _model;
  let calls = 0;
  const structuredQuery: typeof queryStructured = async (_prompt, _schema, config) => {
    calls++;
    config?.onMetadata?.({
      ...modelMetadata('error_max_turns'),
      apiErrorStatus: 402,
      assistantErrors: ['billing_error'],
    });
    throw new StructuredModelExecutionError('error_max_turns');
  };
  await assert.rejects(
    analyzeRepository({ ...base, structuredQuery }),
    StructuredModelExecutionError,
  );
  assert.equal(calls, 1);
  assert.equal((await diagnostics(f)).modelRecoveries, 0);
});

test('搜索超过大小上限的文件时返回文件名与原因，提示改用按行读取', async (t) => {
  const f = await fixture(t);
  const big = 'export const HUGE_NEEDLE = 1;\n' + 'x'.repeat(540_000);
  await writeFile(join(f.checkout, 'src/huge.ts'), big);
  let turn = 0;
  await analyzeRepository(
    options(f, async (prompt) => {
      const data = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
      turn++;
      if (turn === 1) return { action: 'search', query: 'HUGE_NEEDLE', path: 'src' };
      if (turn === 2) {
        const output = data.events.at(-1).output as string;
        assert.match(output, /# skipped: 1 file/);
        assert.match(output, /src\/huge\.ts: file too large to scan/);
        assert.match(output, /Use repository_read with start\/end line ranges/);
        const coverage = JSON.parse(
          output
            .split('\n')
            .find((line: string) => line.startsWith('# coverage: '))!
            .slice(12),
        );
        assert.deepEqual(coverage.skippedFiles, [
          {
            path: 'src/huge.ts',
            reason: 'file_too_large',
            sizeBytes: Buffer.byteLength(big),
            limitBytes: 512 * 1024,
          },
        ]);
        return { action: 'read', path: 'src/index.ts', start: 1, end: 1 };
      }
      return report(prompt, ['src/index.ts']);
    }),
  );
});

test('正式仓库宿主传递目录和分页游标，按未读行继续并登记完整证据', async (t) => {
  const f = await fixture(t);
  await writeFile(
    join(f.checkout, 'src/search.ts'),
    Array.from({ length: 14 }, (_, i) => `export const navigation_marker_${i} = true;`).join('\n') +
      '\n',
  );
  let turn = 0;
  const research = await analyzeRepository(
    options(f, async (prompt) => {
      const data = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
      turn++;
      if (turn === 1) return { action: 'search', query: 'navigation_marker', path: 'src' };
      if (turn === 2) {
        const coverage = JSON.parse(
          data.events
            .at(-1)
            .output.split('\n')
            .find((line: string) => line.startsWith('# coverage: '))
            .slice(12),
        );
        assert.equal(coverage.scope, 'src');
        assert.equal(coverage.complete, false);
        assert.ok(coverage.nextCursor);
        return {
          action: 'search',
          query: 'navigation_marker',
          path: 'src',
          cursor: coverage.nextCursor,
        };
      }
      if (turn === 3) {
        assert.match(data.events.at(-1).output, /navigation_marker_13/);
        return { action: 'read', path: 'src/index.ts', start: 1, end: 1 };
      }
      if (turn === 4) {
        const next = data.budget.read_progress.find(
          (c: { path: string }) => c.path === 'src/index.ts',
        );
        assert.deepEqual(next.ranges, [[1, 1]]);
        assert.deepEqual(next.nextUnread, { start: 2, end: 2 });
        return {
          action: 'read',
          path: 'src/index.ts',
          start: next.nextUnread.start,
          end: next.nextUnread.end,
        };
      }
      const decision = report(prompt, ['src/index.ts']);
      if (decision.action !== 'report') throw new Error('fixture');
      decision.report.findings[0]!.evidence[0]!.line_end = 2;
      return decision;
    }),
  );
  const records = await f.web.getRecords();
  assert.equal(records.toolAttempts.filter((c) => c.toolName === 'RepositorySearch').length, 2);
  assert.equal(records.materials.length, 2); // Search results remain clues, not fabricated evidence.
  const converted = convertRepositoryResearch(
    research,
    records.materials,
    records.sources,
    f.context.request.questions,
  );
  assert.equal(converted.evidence.length, 2);
  assert.ok(converted.evidence.some((e) => e.excerpt.includes('getAnswer')));
  const saved = await diagnostics(f);
  assert.equal(saved.outcome, 'completed');
  assert.equal(saved.budget.hard.tokens, 32_000);
});

function progressPlan(): FieldEvidencePlan[] {
  const rule = {
    purpose: '测试字段',
    sources: ['implementation'] as const,
    minimum: '至少一处实现证据。',
    ifUnknown: '保留缺口。',
  };
  return [
    {
      key: 'question.0',
      path: 'report.summary',
      required: true,
      questionId: 'q0',
      shape: { type: 'string' },
      rule,
      candidatePaths: ['src/index.ts'],
      priority: 'core',
    },
    {
      key: 'question.1',
      path: 'report.architecture',
      required: true,
      questionId: 'q1',
      shape: { type: 'object' },
      rule,
      candidatePaths: ['src/value.ts'],
      priority: 'core',
    },
  ] as unknown as FieldEvidencePlan[];
}

test('字段预算累计扣减，核心字段不能透支其他字段额度', () => {
  const tracker = new RepositoryResearchProgress(progressPlan(), { lines: 100, tokens: 1000 });
  assert.deepEqual(tracker.allowance({ lines: 100, tokens: 1000 }, 'question.0'), {
    key: 'question.0',
    lines: 50,
    tokens: 500,
  });
  tracker.charge('question.0', 50, 500, 50);
  assert.deepEqual(tracker.allowance({ lines: 50, tokens: 500 }, 'question.0'), {
    key: 'question.0',
    lines: 0,
    tokens: 0,
  });
  assert.deepEqual(tracker.allowance({ lines: 50, tokens: 500 }, 'question.1'), {
    key: 'question.1',
    lines: 50,
    tokens: 500,
  });
});

test('断点恢复按字段窗口粒度进行，未命中的窗口不恢复字段进度', () => {
  const window = { path: 'src/index.ts', start: 1, end: 2 };
  const tracker = new RepositoryResearchProgress(progressPlan(), { lines: 100, tokens: 1000 });
  tracker.noteWindow(window, false, 'question.0');
  tracker.charge('question.0', 2, 20, 2);
  const saved = tracker.snapshot();

  const partial = new RepositoryResearchProgress(progressPlan(), { lines: 100, tokens: 1000 });
  partial.restore(saved, [window], false);
  const restored = partial.snapshot().fields;
  assert.equal(restored.find((field) => field.key === 'question.0')!.status, 'collecting');
  assert.deepEqual(restored.find((field) => field.key === 'question.0')!.windows, [window]);
  assert.deepEqual(
    {
      lines: restored.find((field) => field.key === 'question.0')!.lines,
      tokens: restored.find((field) => field.key === 'question.0')!.tokens,
    },
    { lines: 2, tokens: 20 },
  );
  assert.equal(restored.find((field) => field.key === 'question.1')!.status, 'pending');

  const dropped = new RepositoryResearchProgress(progressPlan(), { lines: 100, tokens: 1000 });
  dropped.restore(saved, [], false);
  const pending = dropped.snapshot().fields.find((field) => field.key === 'question.0')!;
  assert.equal(pending.status, 'pending');
  assert.deepEqual(pending.windows, []);
});

test('研究汇总指标使用真实计数计算比率，零分母返回 null', () => {
  const tracker = new RepositoryResearchProgress(progressPlan(), { lines: 100, tokens: 1000 });
  assert.equal(tracker.summary().followupSuccessRate, null);
  Object.assign(tracker.metrics, {
    readRequests: 4,
    repeatedReads: 1,
    followupReads: 2,
    productiveFollowupReads: 1,
    repairs: 2,
    successfulRepairs: 1,
    requiredSections: 2,
  });
  tracker.observeDraft(
    [
      { questionId: 'q0', findingIndexes: [0], gap: null, gapAvailability: 'actionable' },
      {
        questionId: 'q1',
        findingIndexes: [],
        gap: '仓库内没有对应实现。',
        gapAvailability: 'not_in_repository',
      },
    ],
    'partial',
  );
  assert.deepEqual(tracker.summary(), {
    followupSuccessRate: 0.5,
    repeatedReadRate: 0.25,
    fieldCoverage: 1,
    questionAnswerRate: 0.5,
    repairSuccessRate: 0.5,
    schemaPassRate: 1,
  });
});

test('重试研究先读取用户确认的新取证目标，并汇总补读与重复读取指标', async (t) => {
  const f = await fixture(t);
  const { model: unused, ...base } = options(f, async () => {
    throw new Error('unused');
  });
  void unused;
  const env = { OPENCODE_API_KEY: 'offline', REPOSITORY_GRAPHIFY_ENABLED: '0' };
  const commit = (await execute('git', ['-C', f.checkout, 'rev-parse', 'HEAD'])).stdout.trim();
  const captured: RepositoryResumeCheckpoint[] = [];
  const call = async (
    launch: { env?: Record<string, string | undefined> },
    op: string,
    args: unknown,
  ) => {
    const response = await fetch(launch.env!.REPOSITORY_HOST_URL!, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + launch.env!.REPOSITORY_HOST_TOKEN },
      body: JSON.stringify({ op, args }),
    });
    assert.equal(response.status, 200);
    return ((await response.json()) as { text: string }).text;
  };
  const first = await analyzeRepository({
    ...base,
    strictEvidenceReport: false,
    env,
    persistCheckpoint: async (checkpoint) => {
      captured.push(checkpoint);
    },
    sessionFactory: (config) =>
      createRepositorySession({
        ...config,
        harnessFactory: (launch) => ({
          async run() {
            await call(launch!, 'read', { path: 'src/index.ts', start: 1, end: 2 });
            const decision = report(
              'fixture\n' + JSON.stringify({ repository: { commit }, task: f.context.request }),
              ['src/index.ts'],
            );
            assert.equal(decision.action, 'report');
            await call(launch!, 'report', { submission: JSON.stringify(decision) });
            return {
              sessionId: 'first',
              finalResponse: '',
              finishReason: 'completed',
              events: [],
              notifications: [],
            };
          },
          async close() {},
        }),
      }),
  });
  assert.equal(
    first.delivery?.status,
    'complete',
    JSON.stringify({ delivery: first.delivery, answers: first.answers }),
  );
  const checkpoint = captured.at(-1)!;
  assert.ok(checkpoint.progress);

  const context = structuredClone(f.context);
  context.execution.attemptId = randomUUID();
  context.execution.stepId = randomUUID();
  context.authorization.id = randomUUID();
  const web = createResearchWebController({
    config: { ...f.web.config, root: join(f.root, 'target-resume') },
  });
  t.after(() => web.close());
  await web.bind(context);
  const target = { path: 'src/value.ts', start: 1, end: 1 };
  let promptSeen = '';
  const resumed = await analyzeRepository({
    ...base,
    context,
    web,
    env,
    strictEvidenceReport: false,
    resumeCheckpoint: structuredClone(checkpoint),
    resumeTarget: target,
    sessionFactory: (config) =>
      createRepositorySession({
        ...config,
        harnessFactory: (launch) => ({
          async run(prompt) {
            promptSeen = String(prompt);
            const decision = report(
              'fixture\n' + JSON.stringify({ repository: { commit }, task: context.request }),
              [target.path],
            );
            await call(launch!, 'report', { submission: JSON.stringify(decision) });
            return {
              sessionId: 'resumed',
              finalResponse: '',
              finishReason: 'completed',
              events: [],
              notifications: [],
            };
          },
          async close() {},
        }),
      }),
  });
  assert.match(promptSeen, /"confirmedTarget":\{"path":"src\/value\.ts"/);
  assert.equal(resumed.metrics?.readRequests, 1);
  assert.equal(resumed.metrics?.followupReads, 1);
  assert.equal(resumed.metrics?.productiveFollowupReads, 1);
  assert.equal(resumed.metrics?.repeatedReads, 0);
  assert.equal(resumed.summary?.followupSuccessRate, 1);
  assert.equal(resumed.summary?.repeatedReadRate, 0);
  const records = await web.getRecords();
  const value = records.materials.find(
    (material) => material.repositoryLocation?.path === target.path,
  );
  assert.match(value?.content ?? '', /42/);
  const dirs = await readdir(join(web.config.root, 'repository-reports'));
  const saved = JSON.parse(
    await readFile(
      join(web.config.root, 'repository-reports', dirs[0]!, 'diagnostics.json'),
      'utf8',
    ),
  );
  assert.equal(saved.researchProgress.summary.followupSuccessRate, 1);
  assert.ok(
    saved.events.some(
      (event: { operation?: string }) => event.operation === 'confirmed_target_read',
    ),
  );
});
