import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { projectMediaFixture } from '../agent/src/test-fixtures/project-media.ts';
import assert from 'node:assert/strict';
import { before, beforeEach, after, test } from 'node:test';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import pg from 'pg';
import { createApp } from '../backend/src/app.ts';
import { AuthService } from '../backend/src/auth.ts';
import { hashPassword } from '../backend/src/password.ts';
import { createBusinessDatabase } from '../backend/src/database.ts';
import { TaskService } from '../backend/src/task-service.ts';
import { AgentTaskExecutor } from '../backend/src/agent-task-executor.ts';
import { AgentClient } from '../backend/src/agent-client.ts';
import { startRepositoryResumeWorker } from '../backend/src/repository-resume-worker.ts';
import {
  readAgentConfiguration,
  readAgentExecutionLimits,
} from '../backend/src/agent-execution-config.ts';
import {
  ResearchExecutionService,
  researchPayloadHash,
} from '../backend/src/research-execution-service.ts';
import { createAgentService } from '../agent/src/service.ts';
import { runEditorialSupervisor } from '../agent/src/agents/supervisor/editorial-runtime.ts';
import {
  createOfflineEditorialQuery,
  offlineReview,
} from '../agent/src/test-fixtures/editorial.ts';
import { runSupervisor } from '../agent/src/agents/supervisor/runtime.ts';
import { ResearchWebError } from '../agent/src/tools/research-web/config.ts';
import { parseGithubHot, GITHUB_HOT_API_URL } from '../agent/src/integrations/xxapi/github-hot.ts';
import { validateResearchResult, RESEARCH_PRODUCTION_MEDIA_TOOLS } from '../shared/src/index.ts';
import { runMigrations } from './migrations.mjs';
import { BrowserPublicationService } from '../backend/src/publishing/publication-service.ts';
import { BrowserPublicationWorker } from '../backend/src/publishing/publication-worker.ts';
import { PublicationAssetStore } from '../backend/src/publishing/asset-store.ts';
import { DatabaseBrowserSessionStore } from '../backend/src/publishing/browser-session-store.ts';
import sharp from 'sharp';

// Real local HTTP and PostgreSQL; only the SDK stream, public DNS and original web reader are fixtures.
const raw = process.env.RESEARCH_TEST_ADMIN_URL;
const temporalAddress = process.env.RESEARCH_TEST_TEMPORAL_ADDRESS;
if (!raw || !['127.0.0.1', 'localhost'].includes(new URL(raw).hostname))
  throw new Error('需要显式本机隔离 RESEARCH_TEST_ADMIN_URL。');
const adminUrl = new URL(raw),
  suffix = randomBytes(6).toString('hex');
const dbName = `research_run_test_${suffix}`,
  roleName = `research_run_app_${suffix}`;
const admin = new pg.Client({ connectionString: adminUrl.href, connectionTimeoutMillis: 5000 });
const token = randomBytes(32).toString('hex'),
  origin = 'http://127.0.0.1:5173';
const configuration = readAgentConfiguration({
  TASK_RESEARCH_ENABLED: 'true',
  TASK_WEB_REQUEST_MICROS_CNY: '5000',
  TASK_MODEL_PRICING_VERSION: 'offline-peak-v1',
  TASK_MODEL_INPUT_MICROS_CNY_PER_MILLION: '2000000',
  TASK_MODEL_OUTPUT_MICROS_CNY_PER_MILLION: '8000000',
  AGENT_SESSION_MAX_BUDGET_USD: '0.10',
});
// These cases exercise historical README/media authorizations. Repository execution has its own integration coverage.
configuration.research.policy.skills = configuration.research.policy.skills.filter(
  (s) => s.name !== 'github-repository-analyzer',
);
configuration.maxSessionTokens = 12000; // Legacy snapshot field: ignored even when the session returns high usage.
let client,
  database,
  app,
  agent,
  executor,
  identity,
  backendBase,
  directory,
  dbCreated = false,
  roleCreated = false;
let projectVideoFetches = [],
  projectVideoFail = false,
  projectAnalysisChunks = [];
let sdkCalls = 0,
  hotCalls = 0,
  researchDispatches = 0,
  deniedFetches = 0,
  corrections = 0;
let editorialMode = 'pass',
  editorialContexts = [];
let browserPublications,
  publicationSession,
  publicationLoggedIn = true;
let captureRepositoryAuthor, onRepositoryRead;
let scenario = 'ready',
  held = false,
  observedSignal,
  callbacks = [],
  rejections = [],
  dnsChecks = 0,
  guardedRefunds = 0,
  parallelStarted = Promise.withResolvers(),
  parallelRelease = Promise.withResolvers();
const bodyText = '项目可以整理输入文本。项目文档说明了维护方式。';
const hash = (value) => createHash('sha256').update(value).digest('hex');
const common = {
  summary: '离线 Supervisor 决定',
  basisRefs: ['task.originalRequest'],
  defaultsUsed: [],
  warnings: [],
};

async function hook(options, event, values) {
  let output = {};
  for (const group of options.hooks?.[event] ?? [])
    for (const callback of group.hooks)
      output = await callback(
        { hook_event_name: event, session_id: 'offline-sdk-session', cwd: options.cwd, ...values },
        values.tool_use_id,
        { signal: options.abortController.signal },
      );
  return output;
}
function collectionFor(_context, records) {
  if (scenario === 'empty-manifest' || scenario === 'no-materials')
    return { schemaVersion: '2.0', materialIds: [] };
  if (scenario === 'subset-manifest')
    return { schemaVersion: '2.0', materialIds: records.materials.slice(0, 1).map((m) => m.id) };
  return { schemaVersion: '2.0', materialIds: records.materials.map((m) => m.id) };
}
async function* sdk(context, runOptions, options) {
  sdkCalls++;
  yield { type: 'system', subtype: 'init', session_id: 'offline-sdk-session' };
  let decision;
  if (!context.selectedProject)
    decision = { ...common, decision: 'awaiting_selection', hotListSnapshotId: context.hotList.id };
  else if (scenario === 'clarify' && !context.clarifications.some((q) => q.answer))
    decision = {
      ...common,
      decision: 'needs_clarification',
      questions: [{ kind: 'missing_requirement', question: '请明确受众', reason: '要求仍不充分' }],
    };
  else {
    const previous = runOptions.acceptedResearchResults?.at(-1);
    const questions =
      context.researchContext.inputs.mode === 'supplement'
        ? previous.request.questions
            .filter((q) =>
              context.researchContext.inputs.supplementScope.questionIds.includes(q.id),
            )
            .map(({ id, question, severity, reason }) => ({ id, question, severity, reason }))
        : [
            {
              id: 'question-feature',
              question: '项目功能及维护方式是什么？',
              severity: 'core',
              reason: '介绍核心信息',
            },
          ];
    const request = {
      topic: context.selectedProject.name,
      objective: '核对当前项目',
      questions,
      scope: { inclusions: [context.selectedProject.name], exclusions: ['其他项目'] },
      referenceIds: [],
    };
    const dispatchId = `dispatch-${randomUUID()}`,
      agentId = `research-${randomUUID()}`;
    const pre = await hook(options, 'PreToolUse', {
      tool_name: 'Agent',
      tool_use_id: dispatchId,
      tool_input: {
        subagent_type: 'research',
        description: '项目研究',
        prompt: JSON.stringify(request),
        run_in_background: false,
      },
    });
    assert.equal(
      pre.hookSpecificOutput?.permissionDecision,
      'allow',
      JSON.stringify(rejections.map((e) => e.message)),
    );
    researchDispatches++;
    await hook(options, 'SubagentStart', { agent_id: agentId, agent_type: 'research' });
    const runTool = async (name, input, response) => {
      const id = randomUUID();
      const allowed = await hook(options, 'PreToolUse', {
        agent_id: agentId,
        tool_name: name,
        tool_use_id: id,
        tool_input: input,
      });
      assert.equal(
        allowed.hookSpecificOutput?.permissionDecision,
        'allow',
        JSON.stringify(rejections.map((e) => e.message)),
      );
      return hook(options, 'PostToolUse', {
        agent_id: agentId,
        tool_name: name,
        tool_use_id: id,
        tool_input: input,
        tool_response: response,
      });
    };
    if (scenario === 'held') {
      held = true;
      observedSignal = runOptions.signal;
      await new Promise((_resolve, reject) =>
        runOptions.signal.addEventListener('abort', () => reject(new Error('cancelled offline')), {
          once: true,
        }),
      );
    }
    for (const domain of ['bilibili.com', 'xiaohongshu.com', 'douyin.com'])
      await runTool(
        'WebSearch',
        { query: `${context.selectedProject.name} site:${domain}`, allowed_domains: [domain] },
        {
          results:
            scenario === 'video' && domain === 'bilibili.com'
              ? [
                  {
                    content: [{ title: '项目视频', url: 'https://www.bilibili.com/video/BV1test' }],
                  },
                ]
              : [],
        },
      );
    if (scenario === 'video') {
      // Fixed media transport records; the separate native-hook test executes all three SDK handlers.
      const web = runOptions.research.webTools;
      const sourceId = (await web.getFollowUp()).sources[0].sourceId;
      const now = new Date().toISOString();
      const results = [
        {
          schemaVersion: '1.0',
          status: 'succeeded',
          sourceId,
          videoAssetId: 'video-offline',
          platform: 'bilibili',
          durationSeconds: 2,
          sizeBytes: 10,
          width: 720,
          height: 480,
          container: 'mp4',
          hasAudio: true,
          sha256: 'a'.repeat(64),
          fetchedAt: now,
          reused: false,
        },
        {
          schemaVersion: '1.0',
          status: 'succeeded',
          sourceId,
          videoAssetId: 'video-offline',
          audioAssetId: 'audio-offline',
          selectedAudioStreamIndex: 0,
          format: 'wav',
          codec: 'pcm_s16le',
          sampleRateHz: 16000,
          channels: 1,
          durationSeconds: 2,
          sizeBytes: 10,
          sourceTimeOffsetSeconds: -0.25,
          sha256: 'b'.repeat(64),
          extractedAt: now,
          reused: false,
        },
        {
          schemaVersion: '1.0',
          status: 'succeeded',
          sourceId,
          videoAssetId: 'video-offline',
          audioAssetId: 'audio-offline',
          transcriptAssetId: 'transcript-offline',
          engine: 'whisper.cpp',
          engineVersion: '1.9.5',
          modelSha256: 'c'.repeat(64),
          requestedLanguage: 'auto',
          detectedLanguage: 'zh',
          inputScope: 'entire_audio',
          durationSeconds: 2,
          sourceTimeOffsetSeconds: -0.25,
          text: '原语言视频正文。',
          segments: [
            {
              id: 'segment-video',
              text: '原语言视频正文。',
              audioStartSeconds: 0,
              audioEndSeconds: 2,
              videoStartSeconds: -0.25,
              videoEndSeconds: 1.75,
            },
          ],
          empty: false,
          warnings: [
            { code: 'ASR_UNVERIFIED', message: '自动转写未经人工核实。' },
            { code: 'TIMESTAMPS_ESTIMATED', message: '时间为估计值。' },
          ],
          transcribedAt: now,
          reused: false,
        },
      ];
      for (const [i, result] of results.entries()) {
        const toolUseId = randomUUID();
        await web.beginMedia({
          toolUseId,
          toolName: RESEARCH_PRODUCTION_MEDIA_TOOLS[i],
          sourceId,
          timeoutMs: 600000,
        });
        await web.completeMedia(toolUseId, result);
      }
    }
    const fetch = (url) =>
      runTool(
        'WebFetch',
        { url, prompt: '读取原文' },
        { code: scenario === 'no-materials' ? 503 : 200, url, result: 'SDK 处理结果只作线索' },
      );
    if (scenario === 'dns-recover' || scenario === 'private-address-recover') {
      const denied = await hook(options, 'PreToolUse', {
        agent_id: agentId,
        tool_name: 'WebFetch',
        tool_use_id: randomUUID(),
        tool_input: { url: context.selectedProject.repositoryUrl, prompt: '读取原文' },
      });
      assert.equal(denied.hookSpecificOutput?.permissionDecision, 'deny');
      assert.match(
        denied.hookSpecificOutput.permissionDecisionReason,
        /DNS_LOOKUP_FAILED|PRIVATE_ADDRESS_DENIED/,
      );
    }
    await fetch(context.selectedProject.repositoryUrl);
    if (scenario === 'parallel-success' || scenario === 'parallel-failure') {
      const url = context.selectedProject.repositoryUrl;
      const slow = runTool(
        'WebFetch',
        { url, prompt: '慢网页', offset: 1 },
        { code: 200, url, result: '慢网页线索' },
      );
      const settled = Promise.allSettled([slow]);
      await parallelStarted.promise;
      try {
        await runTool(
          'WebFetch',
          { url, prompt: '快网页', offset: 2 },
          { code: 200, url, result: '快网页线索' },
        );
        const state = await runOptions.research.webTools.getSnapshot();
        const running = state.calls.find((c) => c.status === 'running');
        assert.ok(running);
        assert.deepEqual(running.materialIds, []);
        assert.ok(state.materials.every((m) => m.toolUseId !== running.toolUseId));
      } finally {
        parallelRelease.resolve();
        await settled;
      }
      await slow;
    }
    // A discovered external documentation link must be separately authorized every round.
    const external = 'https://example.com/docs/';
    const externalId = randomUUID();
    const permit = await hook(options, 'PreToolUse', {
      agent_id: agentId,
      tool_name: 'WebFetch',
      tool_use_id: externalId,
      tool_input: { url: external, prompt: '读取说明' },
    });
    if (permit.hookSpecificOutput?.permissionDecision === 'allow')
      await hook(options, 'PostToolUse', {
        agent_id: agentId,
        tool_name: 'WebFetch',
        tool_use_id: externalId,
        tool_response: { code: 200, url: external, result: '文档线索' },
      });
    else deniedFetches++;
    const researchContext = JSON.parse(
      pre.hookSpecificOutput.updatedInput.prompt.split('\n').slice(1).join('\n'),
    ).researchContext;
    const records = await runOptions.research.webTools.getRecords();
    const report = collectionFor(
      researchContext,
      records,
      scenario === 'partial' && researchContext.authorization.mode === 'initial',
    );
    if (scenario === 'repair' || scenario === 'invalid') {
      const rejected = await hook(options, 'SubagentStop', {
        agent_id: agentId,
        agent_type: 'research',
        stop_hook_active: false,
        last_assistant_message: 'invalid report',
      });
      assert.equal(rejected.decision, 'block');
      corrections++;
      const forbidden = await hook(options, 'PreToolUse', {
        agent_id: agentId,
        tool_name: 'WebSearch',
        tool_use_id: randomUUID(),
        tool_input: { query: 'fixture site:douyin.com', allowed_domains: ['douyin.com'] },
      });
      assert.equal(forbidden.hookSpecificOutput?.permissionDecision, 'deny');
      if (scenario === 'invalid') {
        await hook(options, 'SubagentStop', {
          agent_id: agentId,
          agent_type: 'research',
          stop_hook_active: true,
          last_assistant_message: 'invalid again',
        });
        const exhausted = await hook(options, 'SubagentStop', {
          agent_id: agentId,
          agent_type: 'research',
          stop_hook_active: true,
          last_assistant_message: 'still invalid',
        });
        assert.equal(exhausted.continue, false);
        throw new Error('no usable report');
      }
    }
    const stopped = await hook(options, 'SubagentStop', {
      agent_id: agentId,
      agent_type: 'research',
      stop_hook_active: false,
      last_assistant_message: JSON.stringify(report),
    });
    assert.notEqual(stopped.continue, false, JSON.stringify(rejections.map((e) => e.message)));
    assert.notEqual(stopped.decision, 'block');
    const accepted = await hook(options, 'PostToolUse', {
      tool_name: 'Agent',
      tool_use_id: dispatchId,
      tool_response: {
        status: 'completed',
        agentId,
        content: [{ type: 'text', text: JSON.stringify(report) }],
      },
    });
    assert.notEqual(accepted.continue, false, JSON.stringify(rejections.map((e) => e.message)));
    const result = accepted.hookSpecificOutput.updatedToolOutput.researchResult;
    if (scenario === 'supervisor-fail') throw new Error('failure after adopted Research');
    decision = { ...common, decision: 'ready_for_extraction', researchResultId: result.id };
  }
  const final = await hook(options, 'PreToolUse', {
    tool_name: 'StructuredOutput',
    tool_use_id: randomUUID(),
    tool_input: decision,
  });
  assert.equal(final.hookSpecificOutput?.permissionDecision, 'allow');
  yield {
    type: 'result',
    subtype: 'success',
    is_error: false,
    session_id: 'offline-sdk-session',
    num_turns: 3,
    total_cost_usd: 0.001,
    modelUsage: {
      'deepseek-v4.1-flash': {
        inputTokens: scenario === 'high-usage' ? 600000 : 100,
        outputTokens: 50,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
    },
    structured_output: decision,
  };
}

before(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE "${dbName}"`);
  dbCreated = true;
  const target = new URL(adminUrl);
  target.pathname = `/${dbName}`;
  client = new pg.Client({ connectionString: target.href, connectionTimeoutMillis: 5000 });
  await client.connect();
  await runMigrations(client, 'migrate');
  const password = randomBytes(24).toString('hex');
  await admin.query(
    `CREATE ROLE "${roleName}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${password}'`,
  );
  roleCreated = true;
  await client.query(`GRANT USAGE ON SCHEMA public TO "${roleName}"`);
  await client.query(
    `GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO "${roleName}"`,
  );
  target.username = roleName;
  target.password = password;
  database = createBusinessDatabase(target.href);
  directory = await mkdtemp(join(tmpdir(), 'research-execution-offline-'));
});
async function close() {
  if (executor) {
    await executor.stop();
    executor = undefined;
  }
  if (agent) {
    await agent.close();
    agent = undefined;
  }
  if (app) {
    await app.close();
    app = undefined;
  }
}
beforeEach(async () => {
  await close();
  await client.query('TRUNCATE teams,tasks,idempotency_records CASCADE');
  sdkCalls = 0;
  projectVideoFetches = [];
  projectVideoFail = false;
  projectAnalysisChunks = [];
  hotCalls = 0;
  researchDispatches = 0;
  deniedFetches = 0;
  corrections = 0;
  scenario = 'ready';
  editorialMode = 'pass';
  editorialContexts = [];
  publicationLoggedIn = true;
  publicationSession = randomUUID();
  captureRepositoryAuthor = undefined;
  onRepositoryRead = undefined;
  held = false;
  callbacks = [];
  rejections = [];
  dnsChecks = 0;
  guardedRefunds = 0;
  parallelStarted = Promise.withResolvers();
  parallelRelease = Promise.withResolvers();
  const teamId = (
    await client.query("INSERT INTO teams(name) VALUES ('offline execution') RETURNING id")
  ).rows[0].id;
  await client.query(
    "INSERT INTO members(team_id,login,password_hash,display_name,role) VALUES ($1,'research.runner',$2,'离线验收','admin')",
    [teamId, await hashPassword('offline-research-password')],
  );
  const memberId = (await client.query('SELECT id FROM members WHERE team_id=$1', [teamId])).rows[0]
    .id;
  const accountId = (
    await client.query(
      "INSERT INTO accounts(team_id,platform,platform_account_id,display_name,registration_version,manual_publish_enabled,registered_by,registered_at) VALUES ($1,'douyin','fixture_owner','离线图文账号',1,true,$2,now()) RETURNING id",
      [teamId, memberId],
    )
  ).rows[0].id;
  await client.query(
    "INSERT INTO config_versions(account_id,version,profile,tone,forbidden_topics,rules,model_ref,prompt_version,tool_version,change_reason,updated_by) VALUES ($1,1,'项目解读','清晰','[]','[]','offline','offline','offline','test',$2)",
    [accountId, memberId],
  );
  await client.query('UPDATE accounts SET current_config_version=1 WHERE id=$1', [accountId]);
  browserPublications = new BrowserPublicationService(
    database.db,
    new PublicationAssetStore(join(directory, randomUUID())),
    {
      get: async () => ({
        sessionId: publicationSession,
        loginStatus: publicationLoggedIn ? 'logged_in' : 'awaiting_login',
        browserState: 'open',
        bindingMatches: true,
      }),
      withPublicationPage: async (_account, action) =>
        action({
          isClosed: () => false,
          url: () => 'http://127.0.0.1:1',
          locator: () => ({ count: async () => 0 }),
        }),
      fencePublication: async () => {},
      withFencedPublication: async (account, sessionId, release) => {
        await browserPublications.browsers.fencePublication(account, sessionId);
        return release();
      },
    },
  );
  const research = new ResearchExecutionService(
    database.db,
    (error) => rejections.push(error),
    async (input) => {
      if (captureRepositoryAuthor)
        await browserPublications.prepareRepositoryAuthorAsset(input, captureRepositoryAuthor);
    },
  );
  app = createApp({
    browserPublications,
    logging: false,
    auth: new AuthService(
      database.db,
      { secret: randomBytes(32), trustedOrigins: [origin], secureCookie: false },
      { accountAttempts: 100, ipAttempts: 100 },
    ),
    tasks: new TaskService(database.db, () => new Date(), {
      executorMode: 'agent',
      agentConfiguration: configuration,
      researchPolicy: configuration.research.policy,
      repositoryTemporalRecovery: Boolean(temporalAddress),
      executionLimits: readAgentExecutionLimits({}),
    }),
    agentRuns: {
      serviceToken: token,
      checkRun: (body) => executor.checkRun(body),
      editorialCallback: (body) => executor.stageEditorial(body),
      researchCallback: async (body) => {
        callbacks.push(structuredClone(body));
        const result = await research.handle(body);
        if (
          scenario === 'refund-guards' &&
          result.accepted &&
          body.operation === 'registry' &&
          body.snapshot.calls.some((c) => c.toolName === 'WebFetch' && c.status === 'running')
        ) {
          for (const change of [
            { status: 'failed', errorCode: 'DNS_LOOKUP_FAILED' },
            { status: 'succeeded', errorCode: null },
            { status: 'denied', errorCode: 'SDK_HTTP_500' },
            { status: 'denied', errorCode: 'DNS_LOOKUP_FAILED', sourceId: 'forged-source' },
          ]) {
            const forged = structuredClone(body);
            forged.registryRevision++;
            const call = forged.snapshot.calls.find(
              (c) => c.toolName === 'WebFetch' && c.status === 'running',
            );
            Object.assign(call, change, {
              countsTowardLimit: false,
              finishedAt: new Date().toISOString(),
            });
            forged.snapshotHash = researchPayloadHash(forged.snapshot);
            assert.equal((await research.handle(forged)).accepted, false);
            guardedRefunds++;
          }
        }
        return result;
      },
    },
    checkDatabase: async () => ({ status: 'ready', database: 'connected' }),
    checkAgent: async () => {
      throw new Error('not used');
    },
  });
  backendBase = await app.listen({ port: 0, host: '127.0.0.1' });
  agent = createAgentService({
    serviceToken: token,
    backendBaseUrl: backendBase,
    env: { OPENCODE_API_KEY: 'offline-never-sent', RESEARCH_WEB_ROOT: directory },
    repositoryLocalCheckout: join(directory, 'repository-checkout'),
    repositoryModel: async (prompt) => {
      const data = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
      const budgetPause = scenario.startsWith('repository-budget-');
      if (!data.events.length)
        return { action: 'read', path: 'src/index.ts', start: 1, end: budgetPause ? 1 : 80 };
      onRepositoryRead?.();
      if (data.candidate)
        return {
          action: 'repair',
          patches: [{ path: data.issues[0].path, value: '无证据关联的交接文案。' }],
        };
      const decision = {
        action: 'report',
        stopReason: 'Transport fixture completed.',
        answers: data.task.questions.map((q) => ({
          questionId: q.id,
          findingIndexes: [0],
          gap: budgetPause && q.severity === 'core' ? '当前仅登记一个有限源码窗口。' : null,
          gapAvailability: 'actionable',
        })),
        report: {
          schema_version: '1.0',
          repository: {
            url: data.repository.repositoryUrl,
            name: 'owner/project',
            commit: data.repository.commit,
            analyzed_at: new Date().toISOString(),
            mode: data.repository.depth,
          },
          summary: {
            one_liner: '源码导出常量。',
            purpose: '验证仓库分析链路。',
            target_users: '开发者',
          },
          tech_stack: [],
          architecture: { overview: '单模块导出常量。', modules: [] },
          findings: [
            {
              claim: '入口导出数值常量。',
              status: 'verified',
              rationale: '静态源码证据。',
              evidence: [
                {
                  path: 'src/index.ts',
                  line_start: 1,
                  line_end: 1,
                  commit: data.repository.commit,
                },
              ],
            },
          ],
          strengths: [],
          risks: [],
          unknowns: [],
          content_handoff: {
            audience: '开发者',
            positioning: {
              description: '导出常量的示例项目。',
              problem: '演示模块导出。',
              inputs: null,
              outputs: '数值常量',
              finding_indexes: [0],
            },
            highlights: [],
            key_takeaways: ['入口导出数值常量。'],
            reusable_ideas: [],
            do_not_claim: ['未执行目标代码。'],
          },
          limitations: ['离线传输验收。'],
        },
      };
      if (scenario === 'repository-no-citations' || scenario === 'repository-budget-pause')
        delete decision.report.findings[0].evidence;
      return decision;
    },
    researchWeb: {
      checkPublicAddress: async () => {
        if (
          (scenario === 'dns-recover' || scenario === 'private-address-recover') &&
          ++dnsChecks === 1
        )
          throw scenario === 'dns-recover'
            ? new Error('offline DNS failure')
            : new ResearchWebError('PRIVATE_ADDRESS_DENIED');
      },
      readOriginal: async (url, options) => {
        if (scenario === 'readme-fail') throw new ResearchWebError('NO_TEXT');
        if (scenario === 'parallel-success' || scenario === 'parallel-failure') {
          if (options.offset === 1) {
            parallelStarted.resolve();
            await parallelRelease.promise;
          } else if (options.offset === 2 && scenario === 'parallel-failure')
            throw new ResearchWebError('NO_TEXT');
        }
        return {
          finalUrl: url,
          redirects: [],
          text:
            scenario === 'analysis-middle-fail' || scenario === 'analysis-middle-ready'
              ? bodyText.repeat(1400)
              : bodyText,
          truncated: false,
          responseSha256: hash(bodyText),
          links: ['https://example.com/docs/'],
          mediaKind: 'text',
        };
      },
    },
    projectMediaServices: (execution) =>
      projectMediaFixture(execution, {
        root: directory,
        ...(scenario === 'long-video'
          ? {
              lines: Array.from(
                { length: 4000 },
                (_, i) => `第${i}段视频原文：项目使用方式、优势与局限。${'原文'.repeat(35)}`,
              ),
            }
          : {}),
        platform: (sourceId) =>
          projectVideoFetches.indexOf(sourceId) === 1 ? 'xiaohongshu' : 'bilibili',
        fail: (sourceId) => projectVideoFail && projectVideoFetches.indexOf(sourceId) === 0,
        onFetch: (sourceId) => projectVideoFetches.push(sourceId),
      }),
    projectAnalysis: async (text, role, signal, kind) => {
      if (scenario === 'analysis-fail') throw new Error('offline analysis failure');
      if (scenario === 'analysis-hold') {
        held = true;
        observedSignal = signal;
        await new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        );
      }
      projectAnalysisChunks.push({ length: text.length, role, kind });
      if (scenario === 'analysis-middle-fail' && projectAnalysisChunks.length === 2)
        throw new Error('private-model-failure');
      const observation = {
        statement: text.slice(0, 100),
        quote: text.slice(0, 100),
        kind: 'fact',
        limitations: [],
      };
      if (kind === 'readme')
        return {
          schemaVersion: '2.0',
          summary: '所选 README 的技术分析',
          overview: { purpose: observation, targetUsers: null, inputs: null, outputs: null },
          workflow: [],
          mechanisms: [{ ...observation, statement: 'README 描述的核心处理过程' }],
          tradeoffs: [],
          useCases: [],
          observations: [],
          unknowns: [
            { question: '当前片段没有说明失败后如何处理', impact: '不应在文案中承诺自动恢复' },
          ],
        };
      return {
        summary: '所选资料的项目分析',
        observations: [observation],
      };
    },
    acquireHotList: async () => {
      hotCalls++;
      return parseGithubHot({
        provider: 'xxapi',
        requestUrl: GITHUB_HOT_API_URL,
        fetchedAt: new Date().toISOString(),
        data: {
          code: 200,
          data: [{ title: 'fixture', desc: '固定候选', url: 'https://github.com/example/fixture' }],
        },
      });
    },
    runEditorial: (request, options) =>
      runEditorialSupervisor(request, {
        ...options,
        query: createOfflineEditorialQuery({
          mode:
            editorialMode === 'balance_revision'
              ? 'exhaust'
              : editorialMode === 'review_failure'
                ? request.kind === 'review'
                  ? 'failure'
                  : 'pass'
                : editorialMode,
          onContext: (context) => editorialContexts.push(context),
          beforeResult: async (sdk, childId) => {
            if (
              editorialMode === 'balance_revision' &&
              request.kind === 'content' &&
              request.context.revision?.reviewContext.content.revisionRound === 1
            ) {
              await hook(sdk, 'PostToolUseFailure', {
                tool_name: 'Agent',
                tool_use_id: 'dispatch-editorial',
                error: 'API Error: 402 Insufficient Balance private-provider-detail',
              });
            }
            if (request.kind === 'review' && editorialMode.startsWith('reference_')) {
              const invalid = offlineReview(request.context);
              invalid.basisRefs = ['douyin-policy'];
              invalid.summary = 'private-rejected-review-body';
              const attempts =
                editorialMode === 'reference_exhaust' ? request.limits.maxOutputAttempts : 1;
              for (let i = 0; i < attempts; i++) {
                const rejected = await hook(sdk, 'SubagentStop', {
                  agent_id: childId,
                  last_assistant_message: JSON.stringify(invalid),
                });
                if (rejected.decision === 'block') {
                  assert.ok(rejected.reason.includes('basisRefs.0'));
                  assert.ok(rejected.reason.includes('douyin-policy'));
                  corrections++;
                }
              }
            }
            if (editorialMode === 'hold_review' && request.kind === 'review') {
              held = true;
              observedSignal = options.signal;
              await new Promise((_resolve, reject) =>
                options.signal.addEventListener(
                  'abort',
                  () => reject(new Error('offline stopped')),
                  { once: true },
                ),
              );
            }
          },
        }),
      }),
    run: (context, options) =>
      runSupervisor(context, {
        ...options,
        query: ({ options: sdkOptions }) => {
          const stream = (async function* () {
            try {
              yield* sdk(context, options, sdkOptions);
            } catch (error) {
              rejections.push(error);
              throw error;
            }
          })();
          return Object.assign(stream, { close() {} });
        },
      }),
  });
  agent.server.listen(0, '127.0.0.1');
  await once(agent.server, 'listening');
  executor = new AgentTaskExecutor(
    database.db,
    new AgentClient({
      baseUrl: `http://127.0.0.1:${agent.server.address().port}`,
      serviceToken: token,
    }),
    { pollMs: 10, heartbeatMs: 50, leaseMs: 2000 },
  );
  const login = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { origin, 'idempotency-key': randomUUID() },
    payload: { login: 'research.runner', password: 'offline-research-password' },
  });
  assert.equal(login.statusCode, 200, login.body);
  identity = {
    cookie: login.headers['set-cookie'].split(';')[0],
    'x-csrf-token': login.json().data.csrfToken,
  };
  executor.start();
});
after(async () => {
  await close();
  if (database) await database.close();
  if (client) await client.end();
  if (dbCreated) await admin.query(`DROP DATABASE "${dbName}" WITH (FORCE)`);
  if (roleCreated) await admin.query(`DROP ROLE "${roleName}"`);
  await admin.end();
  if (directory) await rm(directory, { recursive: true, force: true });
});
async function api(path, body, status = body ? 202 : 200, method = body ? 'POST' : 'GET') {
  const response = await app.inject({
    method,
    url: `/api/v1${path}`,
    headers: { origin, ...identity, ...(body ? { 'idempotency-key': randomUUID() } : {}) },
    ...(body ? { payload: body } : {}),
  });
  assert.equal(response.statusCode, status, response.body);
  return response.json().data;
}
async function wait(taskId, status) {
  for (let i = 0; i < 300; i++) {
    const detail = await api(`/tasks/${taskId}`);
    if (detail.execution === status) return detail;
    if (detail.execution === 'failed' && status !== 'failed')
      assert.fail(
        `${detail.currentAttempt.error?.code}: ${rejections.map((e) => e.message).join(';')}`,
      );
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`timed out waiting ${status}`);
}
async function select(sourcePlan) {
  let detail = await api(
    '/tasks',
    { title: '离线研究任务', originalRequest: '研究所选项目，不发布。', referenceInputs: [] },
    201,
  );
  await api(`/tasks/${detail.task.id}/attempts`, { expectedRevision: detail.task.revision });
  detail = await wait(detail.task.id, 'awaiting_selection');
  const candidate = detail.agentExecution.hotList.items[0];
  await api(`/tasks/${detail.task.id}/project-selection`, {
    expectedRevision: detail.task.revision,
    attemptId: detail.task.currentAttemptId,
    hotListSnapshotId: detail.agentExecution.hotList.id,
    candidateId: candidate.id,
    ...(sourcePlan ? { sourcePlan } : {}),
    authorizeResearch: true,
  });
  return detail.task.id;
}

test('真实后端和 Research hooks 原样交付正文，等待信息提取而不启动 Content', async () => {
  const id = await select(),
    detail = await wait(id, 'awaiting_content');
  assert.equal(hotCalls, 1);
  assert.equal(researchDispatches, 1);
  assert.equal(detail.currentAttempt.finishedAt, null);
  assert.equal(detail.currentContent, null);
  assert.equal(editorialContexts.length, 0);
  assert.equal(detail.agentExecution.lastDecision.decision, 'ready_for_extraction');
  const list = await api(`/tasks/${id}/research-results`);
  assert.equal(list.items.length, 1);
  const materials = validateResearchResult(
    await api(`/tasks/${id}/research-results/${list.items[0].id}`),
  );
  assert.equal('report' in materials, false);
  assert.equal(materials.version, 1);
  assert.equal(materials.materials.find((m) => m.kind === 'webpage_text').content, bodyText);
  assert.ok(materials.toolAttempts.length >= 4);
  const [authorization] = (
    await client.query('SELECT * FROM research_authorizations WHERE task_id=$1', [id])
  ).rows;
  assert.ok(authorization.consumed_at);
  assert.equal(authorization.consumed_by_step_id, materials.execution.stepId);
});
for (const mode of ['empty-manifest', 'subset-manifest'])
  test(`清单 ${mode} 由宿主回填当前真实登记，补充研究保留全部历史材料`, async () => {
    scenario = mode;
    const id = await select();
    let detail = await wait(id, 'awaiting_content');
    const first = await api(
      `/tasks/${id}/research-results/${detail.agentExecution.research.latestResult.id}`,
    );
    assert.equal(first.materials.length, 2);
    assert.deepEqual(rejections, []);
    assert.equal(researchDispatches, 1);
    await api(`/tasks/${id}/research-supplements`, {
      expectedRevision: detail.task.revision,
      attemptId: detail.task.currentAttemptId,
      baseResultId: first.id,
      questionIds: ['question-feature'],
      materials: [],
      confirmExistingMaterials: [],
      officialSiteGrants: [],
      authorizeResearch: true,
    });
    detail = await wait(id, 'awaiting_content');
    const second = await api(
      `/tasks/${id}/research-results/${detail.agentExecution.research.latestResult.id}`,
    );
    assert.equal(second.version, 2);
    assert.equal(second.parentResultId, first.id);
    assert.notEqual(second.authorizationId, first.authorizationId);
    assert.equal(second.materials.length, 4);
    for (const material of first.materials)
      assert.deepEqual(
        second.materials.find((m) => m.id === material.id),
        material,
      );
    assert.equal(researchDispatches, 2);
    const commit = callbacks.filter((c) => c.operation === 'result').at(-1);
    assert.deepEqual(
      second.materials,
      commit.snapshot.materials.map((m) => m.material),
    );
    assert.deepEqual(rejections, []);
  });

test('真实没有材料时保持空包与 partial，自动回填不编造材料', async () => {
  scenario = 'no-materials';
  const id = await select();
  const detail = await wait(id, 'awaiting_content');
  const result = await api(
    `/tasks/${id}/research-results/${detail.agentExecution.research.latestResult.id}`,
  );
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.materials, []);
  assert.ok(result.warnings.some((w) => w.code === 'SDK_HTTP_503'));
  assert.equal(researchDispatches, 1);
  assert.deepEqual(rejections, []);
});

for (const [mode, code] of [
  ['dns-recover', 'DNS_LOOKUP_FAILED'],
  ['private-address-recover', 'PRIVATE_ADDRESS_DENIED'],
])
  test(`${code} 的额度回退经过真实 HTTP 和数据库回调，不中断同轮后续资料获取`, async () => {
    scenario = mode;
    const id = await select();
    await wait(id, 'awaiting_content');
    assert.equal(researchDispatches, 1);
    assert.equal(dnsChecks, 2);
    assert.deepEqual(rejections, []);
    const { snapshot } = (
      await client.query('SELECT snapshot FROM research_registries WHERE task_id=$1', [id])
    ).rows[0];
    const denied = snapshot.calls.find((c) => c.errorCode === code);
    assert.equal(denied.status, 'denied');
    assert.equal(denied.countsTowardLimit, false);
    assert.deepEqual(denied.materialIds, []);
    assert.ok(snapshot.calls.some((c) => c.toolName === 'WebFetch' && c.status === 'succeeded'));
    assert.equal(snapshot.calls.filter((c) => c.countsTowardLimit).length, 4);
    const budget = (
      await client.query(
        'SELECT charged_cost_micros_cny FROM task_execution_budgets WHERE task_id=$1',
        [id],
      )
    ).rows[0];
    assert.equal(Number(budget.charged_cost_micros_cny), 21200);
  });

test('预检额度回退例外不允许已执行请求退额、伪造拒绝原因或改变调用身份', async () => {
  scenario = 'refund-guards';
  const id = await select();
  await wait(id, 'awaiting_content');
  assert.equal(guardedRefunds, 4);
  assert.equal(rejections.length, 4);
  assert.ok(
    rejections.every((e) =>
      /invalid preflight quota release|call identity changed/.test(e.message),
    ),
  );
  const { snapshot } = (
    await client.query('SELECT snapshot FROM research_registries WHERE task_id=$1', [id])
  ).rows[0];
  const call = snapshot.calls.find((c) => c.toolName === 'WebFetch' && c.status === 'succeeded');
  assert.ok(call);
  assert.equal(call.countsTowardLimit, true);
});
for (const mode of ['parallel-success', 'parallel-failure'])
  test(`并发打包保存 ${mode}：真实后端接收一致快照，失败不丢失其他材料`, async () => {
    scenario = mode;
    const id = await select();
    await wait(id, 'awaiting_content');
    assert.deepEqual(rejections, []);
    assert.equal(researchDispatches, 1);
    const registries = callbacks.filter((c) => c.operation === 'registry');
    for (const { snapshot } of registries)
      for (const entry of snapshot.materials.filter((m) => m.toolUseId))
        assert.notEqual(
          snapshot.calls.find((c) => c.toolUseId === entry.toolUseId)?.status,
          'running',
        );
    const rows = (
      await client.query('SELECT snapshot FROM research_registries WHERE task_id=$1', [id])
    ).rows;
    assert.equal(rows.length, 1);
    const final = rows[0].snapshot;
    assert.ok(final.calls.every((c) => c.status !== 'running'));
    assert.equal(final.materials.length, mode === 'parallel-failure' ? 5 : 6);
    assert.deepEqual(
      final.materials
        .filter((m) => m.material.kind === 'sdk_processed')
        .map((m) => m.material.version),
      [1, 2, 3],
    );
    if (mode === 'parallel-failure') {
      const failed = final.calls.find((c) => c.errorCode === 'NO_TEXT');
      assert.ok(failed);
      assert.equal(failed.materialIds.length, 1);
    }
    const resultId = (await api(`/tasks/${id}/research-results`)).items[0].id;
    const result = await api(`/tasks/${id}/research-results/${resultId}`);
    assert.equal(result.materials.length, final.materials.length);
    const budget = (
      await client.query(
        'SELECT charged_cost_micros_cny FROM task_execution_budgets WHERE task_id=$1',
        [id],
      )
    ).rows[0];
    assert.equal(Number(budget.charged_cost_micros_cny), 31200);
  });

test('媒体原文、时间轴、Skill 与质量警告通过实际数据库回调保存，本地媒体不收网页请求费用', async () => {
  scenario = 'video';
  const id = await select();
  await wait(id, 'awaiting_content');
  const list = await api(`/tasks/${id}/research-results`);
  const result = validateResearchResult(
    await api(`/tasks/${id}/research-results/${list.items[0].id}`),
  );
  const transcript = result.materials.find((m) => m.kind === 'transcript');
  assert.equal(transcript.content, '原语言视频正文。');
  assert.deepEqual(transcript.coverage, { startSeconds: -0.25, endSeconds: 1.75 });
  assert.equal(result.toolAttempts.filter((a) => a.toolName.startsWith('mcp__')).length, 3);
  assert.deepEqual(
    result.metadata.skills.map((s) => s.name),
    ['github-project-research', 'research-summarizer', 'video-content-extraction'],
  );
  assert.ok(
    result.warnings.some(
      (w) => w.code === 'ASR_UNVERIFIED' && w.relatedRefs.includes(transcript.id),
    ),
  );
  assert.equal('report' in result, false);
  const budget = (await client.query('SELECT * FROM task_execution_budgets WHERE task_id=$1', [id]))
    .rows[0];
  // Two 100-input/50-output model fixtures (600 each) and four web requests (5000 each).
  assert.equal(Number(budget.charged_cost_micros_cny), 21200);
  assert.ok(!rejections.length, rejections.map((e) => e.message).join(';'));
});
test('无新资料也可补充获取，官网范围每轮重置且历史正文原样保留', async () => {
  scenario = 'partial';
  const id = await select();
  let detail = await wait(id, 'awaiting_content');
  const first = (await api(`/tasks/${id}/research-results`)).items[0];
  const submit = async (grants) =>
    api(`/tasks/${id}/research-supplements`, {
      expectedRevision: detail.task.revision,
      attemptId: detail.task.currentAttemptId,
      baseResultId: detail.agentExecution.research.latestResult.id,
      questionIds: ['question-feature'],
      materials: [],
      confirmExistingMaterials: [],
      officialSiteGrants: grants,
      authorizeResearch: true,
    });
  const command = await submit([{ origin: 'https://example.com', pathPrefix: '/docs/' }]);
  detail = await wait(id, 'awaiting_content');
  assert.equal(researchDispatches, 2);
  assert.equal(hotCalls, 1);
  const second = await api(
    `/tasks/${id}/research-results/${detail.agentExecution.research.latestResult.id}`,
  );
  assert.equal(second.version, 2);
  assert.equal(second.parentResultId, first.id);
  assert.ok(second.materials.length >= 2);
  assert.equal('report' in second, false);
  const submission = await api(`/tasks/${id}/research-submissions/${command.submissionId}`);
  assert.equal(submission.records.length, 0);
  // A completed editorial cycle cannot reopen Research with the previous authorization.
  assert.equal(researchDispatches, 2);
  assert.equal(deniedFetches, 1);
  const old = await api(`/tasks/${id}/research-results/${first.id}`);
  assert.equal('report' in old, false);
  assert.equal(old.materials.find((m) => m.kind === 'webpage_text').content, bodyText);
});
test('澄清保留未消耗授权，同 attempt 答复后才分派一次研究', async () => {
  scenario = 'clarify';
  const id = await select();
  let detail = await wait(id, 'awaiting_clarification');
  const auth = (await client.query('SELECT * FROM research_authorizations WHERE task_id=$1', [id]))
    .rows[0];
  assert.equal(auth.consumed_at, null);
  assert.equal(researchDispatches, 0);
  await api(`/tasks/${id}/clarifications`, {
    expectedRevision: detail.task.revision,
    attemptId: detail.task.currentAttemptId,
    answers: detail.task.clarifications
      .filter((q) => q.answer === null)
      .map((q) => ({ questionId: q.questionId, answer: '面向开源用户' })),
  });
  detail = await wait(id, 'awaiting_content');
  assert.equal(researchDispatches, 1);
  assert.equal(hotCalls, 1);
  assert.equal(detail.task.currentAttemptId, auth.attempt_id);
});
test('正文清单格式只在同一子会话有限纠正，纠正期间禁止工具；失败不采用报告或重开研究', async () => {
  scenario = 'repair';
  let id = await select();
  await wait(id, 'awaiting_content');
  assert.equal(corrections, 1);
  assert.equal(researchDispatches, 1);
  assert.equal(sdkCalls, 2);
  scenario = 'invalid';
  id = await select();
  await wait(id, 'failed');
  assert.equal((await api(`/tasks/${id}/research-results`)).items.length, 0);
  assert.equal(researchDispatches, 2);
  const auth = (
    await client.query('SELECT consumed_at FROM research_authorizations WHERE task_id=$1', [id])
  ).rows[0];
  assert.ok(auth.consumed_at);
});
test('重复/伪造私有回调不产生第二次执行，停止隔离旧 token 与迟到结果', async () => {
  scenario = 'held';
  const id = await select();
  for (let i = 0; i < 200 && !held; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(held, true);
  const claim = callbacks.find((c) => c.operation === 'claim');
  assert.ok(claim);
  const send = async (value, bearer = token) =>
    app.inject({
      method: 'POST',
      url: '/internal/v1/research/events',
      headers: { authorization: `Bearer ${bearer}` },
      payload: value,
    });
  const replay = await send(claim);
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.json().execute, false);
  assert.equal(replay.json().replayed, true);
  assert.equal((await send({ ...claim, dispatchToolUseId: 'other' })).statusCode, 409);
  assert.equal((await send(claim, 'wrong')).statusCode, 401);
  const detail = await api(`/tasks/${id}`);
  await api(`/tasks/${id}/attempts/${detail.task.currentAttemptId}/stop`, {
    expectedRevision: detail.task.revision,
    reason: '人工停止',
  });
  await wait(id, 'cancelled');
  for (let i = 0; i < 200 && !observedSignal.aborted; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.equal(observedSignal.aborted, true);
  const start = callbacks.find((c) => c.operation === 'start');
  assert.equal((await send(start)).statusCode, 409);
  assert.equal((await api(`/tasks/${id}/research-results`)).items.length, 0);
  assert.equal(researchDispatches, 1);
});
test('正文采用后 Supervisor 失败保留研究历史，新 attempt 从版本 1 开始且费用累计', async () => {
  scenario = 'supervisor-fail';
  const id = await select();
  let detail = await wait(id, 'failed');
  const oldAttempt = detail.task.currentAttemptId;
  assert.equal((await api(`/tasks/${id}/research-results`)).items.length, 1);
  const budgetBefore = Number(
    (
      await client.query(
        'SELECT charged_cost_micros_cny FROM task_execution_budgets WHERE task_id=$1',
        [id],
      )
    ).rows[0].charged_cost_micros_cny,
  );
  // Known charges from the earlier session remain recorded across the manual retry.
  assert.ok(budgetBefore > 0);
  scenario = 'ready';
  await api(`/tasks/${id}/research-attempt-retries`, {
    expectedRevision: detail.task.revision,
    previousAttemptId: oldAttempt,
    reason: '重新执行',
    authorizeResearch: true,
  });
  detail = await wait(id, 'awaiting_content');
  assert.notEqual(detail.task.currentAttemptId, oldAttempt);
  const result = await api(
    `/tasks/${id}/research-results/${detail.agentExecution.research.latestResult.id}`,
  );
  assert.equal(result.version, 1);
  assert.equal(result.parentResultId, null);
  assert.equal(hotCalls, 1);
  assert.equal(
    (await api(`/tasks/${id}/research-results?attemptId=${oldAttempt}`)).items.length,
    1,
  );
  assert.ok(
    Number(
      (
        await client.query(
          'SELECT charged_cost_micros_cny FROM task_execution_budgets WHERE task_id=$1',
          [id],
        )
      ).rows[0].charged_cost_micros_cny,
    ) > budgetBefore,
  );
});

test('正文最终写入失败时整笔采用事务回滚，授权不恢复且不自动重跑', async () => {
  await client.query(
    `CREATE FUNCTION reject_offline_report() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.role='research' AND NEW.validated_output IS NOT NULL THEN RAISE EXCEPTION 'offline report failure'; END IF; RETURN NEW; END $$`,
  );
  await client.query(
    `CREATE TRIGGER reject_offline_report BEFORE UPDATE ON execution_steps FOR EACH ROW EXECUTE FUNCTION reject_offline_report()`,
  );
  try {
    const id = await select();
    await wait(id, 'failed');
    assert.equal((await api(`/tasks/${id}/research-results`)).items.length, 0);
    const auth = (
      await client.query('SELECT consumed_at FROM research_authorizations WHERE task_id=$1', [id])
    ).rows[0];
    assert.ok(auth.consumed_at);
    assert.equal(researchDispatches, 1);
    const events = (
      await client.query(
        "SELECT action FROM audit_events WHERE task_id=$1 AND action='research.result_accepted'",
        [id],
      )
    ).rows;
    assert.equal(events.length, 0);
  } finally {
    await client.query('DROP TRIGGER reject_offline_report ON execution_steps');
    await client.query('DROP FUNCTION reject_offline_report()');
  }
});

test('所有原文资料均停在提取入口，不误触发 Content 或 Review', async () => {
  editorialMode = 'failure';
  const id = await select(),
    detail = await wait(id, 'awaiting_content');
  assert.equal(detail.currentContent, null);
  assert.equal(editorialContexts.length, 0);
  assert.equal((await api(`/tasks/${id}/research-results`)).items.length, 1);
  assert.equal(
    (await api(`/tasks/${id}/history`)).steps.filter((s) => ['content', 'review'].includes(s.role))
      .length,
    0,
  );
});

test('累计超过旧 10 万 Token 和 1 元额度仍完成交接，用量费用准确记录', async () => {
  scenario = 'high-usage';
  const id = await select();
  const detail = await wait(id, 'awaiting_content');
  assert.equal(detail.currentAttempt.error, null);
  assert.equal(detail.agentExecution.lastDecision.decision, 'ready_for_extraction');
  const budget = (await client.query('SELECT * FROM task_execution_budgets WHERE task_id=$1', [id]))
    .rows[0];
  assert.ok(Number(budget.charged_tokens) > 100000);
  assert.ok(Number(budget.charged_cost_micros_cny) > 1000000);
  assert.equal(budget.limits.maxTokens, null);
  assert.equal(budget.limits.maxCostMicrosCny, null);
  assert.equal((await api(`/tasks/${id}/research-results`)).items.length, 1);
});

async function storedResearch(attemptId) {
  return (
    await client.query(
      "SELECT validated_output FROM execution_steps WHERE attempt_id=$1 AND role='research' ORDER BY ordinal DESC LIMIT 1",
      [attemptId],
    )
  ).rows[0].validated_output;
}
const explicitPlan = (mode = 'readme_only', materials = []) => ({
  mode,
  materials,
  readmeText: null,
  skipSourceIds: [],
  continueWithAvailable: false,
});
test('README 路径不分派 Research，也不搜索，真实执行 Content 和 Review 到待批准', async () => {
  const id = await select(explicitPlan());
  const detail = await wait(id, 'ready');
  assert.ok(detail.currentContent);
  assert.equal(researchDispatches, 0);
  assert.equal(editorialContexts.length, 2);
  const rows = (
    await client.query(
      "SELECT runtime_metadata,validated_output FROM execution_steps WHERE attempt_id=$1 AND role='supervisor' ORDER BY ordinal",
      [detail.task.currentAttemptId],
    )
  ).rows;
  assert.equal(rows.at(-1).runtime_metadata.researchDispatched, false);
  assert.equal(rows.at(-1).validated_output.decision, 'ready_for_content');
  const list = await api(`/tasks/${id}/research-results`);
  const report = await api(`/tasks/${id}/research-results/${list.items[0].id}`);
  assert.equal(report.toolAttempts.length, 1);
  assert.equal(report.toolAttempts[0].toolName, 'WebFetch');
  const handoff = editorialContexts[0].contentHandoff;
  const technical = (await storedResearch(detail.task.currentAttemptId)).extraction
    .technicalAnalysis;
  assert.equal(technical.schemaVersion, '2.0');
  assert.equal(technical.chunks.length, 1);
  const chunk = technical.chunks[0];
  assert.equal(chunk.endOffset, bodyText.length);
  assert.equal(chunk.overview.inputs, null);
  const mechanism = handoff.claims.find((c) => c.id === chunk.mechanisms[0]);
  assert.equal(mechanism.statement, 'README 描述的核心处理过程');
  assert.ok(editorialContexts[0].contentBrief.usableClaimIds.includes(mechanism.id));
  assert.equal(
    handoff.evidence.find((e) => mechanism.evidenceIds.includes(e.id)).materialId,
    chunk.materialId,
  );
  assert.equal(chunk.unknowns.length, 1);
  assert.ok(handoff.limitations.some((s) => s.includes(chunk.unknowns[0].question)));
  assert.equal('researchResult' in editorialContexts[0], false);
  assert.equal('materials' in handoff, false);
  assert.equal('toolAttempts' in handoff, false);
  assert.ok(report.materials.some((m) => m.content === bodyText));
  assert.ok(
    editorialContexts[1].rules.some((rule) =>
      rule.description.includes('依据 README 技术分类解释核心工作过程'),
    ),
  );
  const stored = (
    await client.query(
      "SELECT validated_output FROM execution_steps WHERE attempt_id=$1 AND role='research' ORDER BY ordinal DESC LIMIT 1",
      [detail.task.currentAttemptId],
    )
  ).rows[0];
  assert.deepEqual(stored.validated_output.extraction.technicalAnalysis, technical);
  const frozen = (
    await client.query(
      "SELECT frozen_input FROM execution_steps WHERE attempt_id=$1 AND role='content' ORDER BY ordinal LIMIT 1",
      [detail.task.currentAttemptId],
    )
  ).rows[0].frozen_input;
  const matches = async (value, attempt = detail.task.currentAttemptId) =>
    (
      await client.query('SELECT content_research_matches_v30($1::jsonb,$2::uuid) AS ok', [
        JSON.stringify(value),
        attempt,
      ])
    ).rows[0].ok;
  assert.equal(await matches(frozen), true);
  for (const mutate of [
    (c) => {
      c.contentHandoff.claims[0].statement = '伪造结论';
    },
    (c) => {
      c.contentHandoff.evidence[0].excerpt = '伪造证据';
    },
    (c) => {
      c.contentHandoff.evidence = [];
    },
    (c) => {
      c.researchResult = stored.validated_output;
    },
    (c) => {
      c.schemaVersion = '1.0';
    },
  ]) {
    const changed = structuredClone(frozen);
    mutate(changed);
    assert.equal(await matches(changed), false);
  }
  assert.equal(await matches(frozen, randomUUID()), false);

  assert.ok(!rejections.length, rejections.map((e) => e.message).join(';'));
});
test('创作执行异常通过真实 HTTP 落库安全诊断，不重发或采用失败结果', async () => {
  editorialMode = 'failure';
  const id = await select(explicitPlan());
  const detail = await wait(id, 'failed');
  assert.equal(detail.currentContent, null);
  const steps = (await api(`/tasks/${id}/history`)).steps;
  assert.equal(steps.filter((step) => step.role === 'review').length, 0);
  const { rows } = await client.query(
    "SELECT runtime_metadata,error FROM execution_steps WHERE attempt_id=$1 AND role='content'",
    [detail.task.currentAttemptId],
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].error.code, 'EDITORIAL_EXECUTION_FAILED');
  assert.equal(rows[0].runtime_metadata.structuredOutputDiagnostic.errorType, 'sdk_error');
  assert.ok(rows[0].runtime_metadata.structuredOutputDiagnostic.sdkTrace);
  assert.ok(!JSON.stringify(rows).includes('offline model failure'));
  assert.equal(editorialContexts.length, 1);
});
test('Review 非法依据在同一分派纠正后通过 HTTP 采用一次并进入待批准', async () => {
  editorialMode = 'reference_corrected';
  const id = await select(explicitPlan());
  const detail = await wait(id, 'ready');
  assert.equal(corrections, 1);
  assert.equal(editorialContexts.length, 2);
  const { rows } = await client.query(
    "SELECT status,validated_output FROM execution_steps WHERE attempt_id=$1 AND role='review'",
    [detail.task.currentAttemptId],
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'completed');
  assert.deepEqual(rows[0].validated_output.result.basisRefs, [detail.currentContent.id]);
});
test('Review 非法引用耗尽纠正后，具体值及位置经真实 HTTP 保存至失败诊断', async () => {
  editorialMode = 'reference_exhaust';
  const id = await select(explicitPlan());
  const detail = await wait(id, 'failed');
  assert.ok(detail.currentContent);
  assert.equal(detail.currentAttempt.error.code, 'REVIEW_BASIS_REF_INVALID');
  assert.equal(editorialContexts.length, 2);
  assert.equal(corrections, 2);
  const { rows } = await client.query(
    "SELECT runtime_metadata,validated_output FROM execution_steps WHERE attempt_id=$1 AND role='review'",
    [detail.task.currentAttemptId],
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].validated_output, null);
  const diagnostic = rows[0].runtime_metadata.structuredOutputDiagnostic;
  assert.equal(diagnostic.errorType, 'semantic_validation_failed');
  assert.deepEqual(diagnostic.reviewReferenceFailure.invalidReferences, [
    {
      path: 'basisRefs.0',
      value: 'douyin-policy',
      truncated: false,
      reason: 'not_in_allowed_context_reference_set',
    },
  ]);
  assert.equal(diagnostic.sdkTrace.outputRejections.length, 3);
  assert.ok(!JSON.stringify(rows).includes('private-rejected-review-body'));
});
test('第二次修订模型余额耗尽时保留前两轮版本并明确显示 402，不重发或批准', async () => {
  editorialMode = 'balance_revision';
  const id = await select(explicitPlan());
  const detail = await wait(id, 'failed');
  assert.equal(detail.currentAttempt.error.code, 'EDITORIAL_MODEL_BALANCE_INSUFFICIENT');
  assert.match(detail.currentAttempt.error.message, /余额不足（HTTP 402）/);
  assert.equal(editorialContexts.length, 5);
  const { rows } = await client.query(
    "SELECT role,status,runtime_metadata,validated_output FROM execution_steps WHERE attempt_id=$1 AND role IN ('content','review') ORDER BY ordinal",
    [detail.task.currentAttemptId],
  );
  assert.deepEqual(
    rows.map((r) => r.status),
    ['completed', 'completed', 'completed', 'completed', 'failed'],
  );
  assert.equal(rows.at(-1).validated_output, null);
  assert.deepEqual(rows.at(-1).runtime_metadata.structuredOutputDiagnostic.editorialToolFailure, {
    tool: 'Agent',
    origin: 'supervisor',
    interrupted: false,
    category: 'insufficient_balance',
  });
  assert.ok(!JSON.stringify(rows).includes('private-provider-detail'));
  const inputs = (
    await client.query(
      "SELECT role,frozen_input FROM execution_steps WHERE attempt_id=$1 AND role IN ('content','review') ORDER BY ordinal",
      [detail.task.currentAttemptId],
    )
  ).rows;
  for (const step of inputs) {
    if (step.role === 'content') {
      assert.equal(step.frozen_input.schemaVersion, '2.0');
      assert.equal('researchResult' in step.frozen_input, false);
      assert.equal('materials' in step.frozen_input.contentHandoff, false);
      if (step.frozen_input.revision) {
        assert.equal('researchResult' in step.frozen_input.revision.reviewContext, false);
        assert.ok(step.frozen_input.revision.reviewContext.content.plan);
        assert.ok(step.frozen_input.revision.reviewResult.result.blockingIssues.length);
      }
    } else {
      assert.ok(step.frozen_input.researchResult.materials.length);
    }
  }
  const contents = await client.query('SELECT id FROM task_contents WHERE origin_attempt_id=$1', [
    detail.task.currentAttemptId,
  ]);
  assert.equal(contents.rowCount, 2);
});
test('补充文本只分析明确输入，原文与 README 打包并进入创作审核', async () => {
  const extra = '这是用户提供的使用体验，不能假装已经独立实测。';
  const id = await select(
    explicitPlan('provided', [
      {
        clientRef: 'text',
        label: '我的资料',
        text: extra,
        sourceUrl: null,
        confirmFirstHand: false,
      },
    ]),
  );
  const detail = await wait(id, 'ready');
  const list = await api(`/tasks/${id}/research-results`);
  const report = await api(`/tasks/${id}/research-results/${list.items[0].id}`);
  const handoff = editorialContexts[0].contentHandoff;
  assert.equal('materials' in handoff, false);
  assert.ok(report.materials.some((m) => m.content === extra));
  assert.ok(report.materials.some((m) => m.content === bodyText));
  assert.ok(
    handoff.claims.some(
      (c) =>
        c.kind === 'third_party_opinion' && c.limitations.includes('用户提供，未经外部独立核验'),
    ),
  );
  assert.equal(
    report.toolAttempts.some((c) => c.toolName === 'WebSearch'),
    false,
  );
  assert.equal(researchDispatches, 0); // Legacy autonomous Research SDK never runs.
  assert.ok(detail.currentContent);
});
test('README 失败暂停，补充资料不能绕过；手动 README 恢复同一尝试并保留成功文本', async () => {
  scenario = 'readme-fail';
  const id = await select(
    explicitPlan('provided', [
      {
        clientRef: 'text',
        label: '已保存文本',
        text: '成功保存的补充资料。',
        sourceUrl: null,
        confirmFirstHand: false,
      },
    ]),
  );
  let detail = await wait(id, 'awaiting_materials');
  assert.equal(editorialContexts.length, 0);
  let list = await api(`/tasks/${id}/research-results`);
  const old = await api(`/tasks/${id}/research-results/${list.items[0].id}`);
  assert.ok(old.warnings.some((w) => w.code === 'README_REQUIRED'));
  await api(`/tasks/${id}/research-supplements`, {
    expectedRevision: detail.task.revision,
    attemptId: detail.task.currentAttemptId,
    baseResultId: old.id,
    authorizeResearch: true,
    questionIds: old.request.questions.map((q) => q.id),
    materials: [],
    confirmExistingMaterials: [],
    officialSiteGrants: [],
    sourcePlan: { ...explicitPlan('provided'), readmeText: '手动 README 介绍了项目用途。' },
  });
  detail = await wait(id, 'ready');
  assert.equal(detail.task.currentAttemptId, old.execution.attemptId);
  list = await api(`/tasks/${id}/research-results`);
  const latest = await api(`/tasks/${id}/research-results/${list.items[0].id}`);
  assert.ok(latest.materials.some((m) => m.content === '成功保存的补充资料。'));
  assert.ok(latest.materials.some((m) => m.content === '手动 README 介绍了项目用途。'));
  assert.equal('materials' in editorialContexts[0].contentHandoff, false);
});

const suppliedVideos = () =>
  ['https://www.bilibili.com/video/BV1test', 'https://www.xiaohongshu.com/explore/fixture'].map(
    (sourceUrl, index) => ({
      clientRef: `v${index}`,
      label: `视频 ${index}`,
      text: null,
      sourceUrl,
      confirmFirstHand: false,
    }),
  );
async function resumeProject(id, detail, report, sourcePlan) {
  return api(`/tasks/${id}/research-supplements`, {
    expectedRevision: detail.task.revision,
    attemptId: detail.task.currentAttemptId,
    baseResultId: report.id,
    authorizeResearch: true,
    questionIds: report.request.questions.map((q) => q.id),
    materials: [],
    confirmExistingMaterials: [],
    officialSiteGrants: [],
    sourcePlan,
  });
}
for (const action of ['retry', 'skip', 'readme_only'])
  test(`手动视频单项失败后 ${action}，成功转写保留且不重新读取`, async () => {
    projectVideoFail = true;
    const id = await select(explicitPlan('provided', suppliedVideos()));
    const paused = await wait(id, 'awaiting_materials');
    let list = await api(`/tasks/${id}/research-results`);
    const report = await api(`/tasks/${id}/research-results/${list.items[0].id}`);
    const transcript = report.materials.find((m) => m.kind === 'transcript');
    assert.ok(transcript, rejections.map((e) => e.message).join(';'));
    const failures = report.warnings.filter((w) => w.code === 'SUPPLIED_MATERIAL_FAILED');
    assert.equal(failures.length, 1);
    assert.equal(
      report.toolAttempts.some((a) => a.toolName === 'WebSearch'),
      false,
    );
    assert.equal(editorialContexts.length, 0);
    projectVideoFail = false;
    await resumeProject(id, paused, report, {
      ...explicitPlan(action === 'readme_only' ? 'readme_only' : 'provided'),
      skipSourceIds: action === 'skip' ? failures.flatMap((w) => w.relatedRefs) : [],
      continueWithAvailable: action !== 'retry',
    });
    await wait(id, 'ready');
    list = await api(`/tasks/${id}/research-results`);
    const current = await api(`/tasks/${id}/research-results/${list.items[0].id}`);
    assert.ok(
      current.materials.some((m) => m.id === transcript.id && m.content === transcript.content),
    );
    assert.equal(projectVideoFetches.filter((s) => s === transcript.sourceId).length, 1);
    assert.equal(projectVideoFetches.length, action === 'retry' ? 3 : 2);
    if (action === 'readme_only')
      assert.ok(
        editorialContexts[0].contentHandoff.evidence.every((e) => e.materialId !== transcript.id),
      );
    assert.ok(!rejections.length, rejections.map((e) => e.message).join(';'));
  });

test('长视频完整转写留在宿主，仅以不超过 12000 字符的分块送入 Research 分析', async () => {
  scenario = 'long-video';
  const id = await select(explicitPlan('provided', suppliedVideos().slice(0, 1)));
  await wait(id, 'ready');
  const list = await api(`/tasks/${id}/research-results`);
  const report = await api(`/tasks/${id}/research-results/${list.items[0].id}`);
  const transcript = report.materials.find((m) => m.kind === 'transcript');
  assert.equal(transcript.segments.length, 4000);
  assert.ok(transcript.content.length > 300_000);
  assert.ok(projectAnalysisChunks.length > 20);
  assert.ok(projectAnalysisChunks.every((c) => c.length <= 12_000 && c.role === 'research'));
  assert.ok(projectAnalysisChunks.some((c) => c.kind === 'readme'));
  assert.ok(projectAnalysisChunks.some((c) => c.kind === 'material'));
  assert.ok(
    (await storedResearch(report.execution.attemptId)).extraction.technicalAnalysis.chunks.every(
      (c) => c.materialId !== transcript.id,
    ),
  );
  assert.equal('researchResult' in editorialContexts[0], false);
  assert.equal('materials' in editorialContexts[0].contentHandoff, false);
  assert.ok(editorialContexts[0].contentHandoff.evidence.some((e) => e.locator.kind === 'video'));
  assert.ok(!rejections.length, rejections.map((e) => e.message).join(';'));
});

test('分析失败仍提交成功原文，重试不重复抓取 README', async () => {
  scenario = 'analysis-fail';
  const id = await select(explicitPlan());
  let detail = await wait(id, 'awaiting_analysis');
  const list = await api(`/tasks/${id}/research-results`);
  const report = await api(`/tasks/${id}/research-results/${list.items[0].id}`);
  assert.ok(report.warnings.some((w) => w.code === 'ANALYSIS_FAILED'));
  assert.equal(report.materials.find((m) => m.kind === 'webpage_text').content, bodyText);
  assert.equal(editorialContexts.length, 0);
  const charged = (
    await client.query(
      'SELECT charged_cost_micros_cny FROM task_execution_budgets WHERE task_id=$1',
      [id],
    )
  ).rows[0];
  assert.equal(Number(charged.charged_cost_micros_cny), 5600); // Hot-list Supervisor + real README request, even with no analysis usage.
  scenario = 'ready';
  await resumeProject(id, detail, report, explicitPlan());
  await wait(id, 'ready');
  assert.equal(
    callbacks
      .filter((c) => c.operation === 'result')
      .at(-1)
      .result.toolAttempts.filter((c) => c.toolName === 'WebFetch').length,
    0,
  );
});
test('中间片段失败保存断点，重建执行器后复用成功片段且不能改写断点', async () => {
  scenario = 'analysis-middle-fail';
  const id = await select(explicitPlan());
  const detail = await wait(id, 'awaiting_analysis');
  const result = await api(
    `/tasks/${id}/research-results/${detail.agentExecution.research.latestResult.id}`,
  );
  assert.equal(result.status, 'completed');
  assert.match(result.warnings.find((w) => w.code === 'ANALYSIS_FAILED').message, /已保留 1\//);
  const checkpoints = (
    await client.query(
      "select id,runtime_metadata from execution_steps where attempt_id=$1 and role='research'",
      [detail.task.currentAttemptId],
    )
  ).rows;
  assert.equal(checkpoints[0].runtime_metadata.analysisChunks.length, 1);
  assert.equal(checkpoints[0].runtime_metadata.analysisFailure.code, 'ANALYSIS_CALL_FAILED');
  assert.ok(!JSON.stringify(checkpoints[0].runtime_metadata).includes('private-model-failure'));
  await assert.rejects(
    client.query(
      "update execution_steps set runtime_metadata=jsonb_set(runtime_metadata,'{analysisChunks}','[]'::jsonb) where id=$1",
      [checkpoints[0].id],
    ),
  );
  await executor.stop();
  executor = new AgentTaskExecutor(
    database.db,
    new AgentClient({
      baseUrl: `http://127.0.0.1:${agent.server.address().port}`,
      serviceToken: token,
    }),
    { pollMs: 10, heartbeatMs: 50, leaseMs: 2000 },
  );
  executor.start();
  scenario = 'analysis-middle-ready';
  const callsBefore = projectAnalysisChunks.length;
  await resumeProject(id, detail, result, explicitPlan());
  await wait(id, 'ready');
  const current = (
    await client.query(
      "select runtime_metadata from execution_steps where attempt_id=$1 and role='research' order by ordinal desc limit 1",
      [detail.task.currentAttemptId],
    )
  ).rows[0];
  const count = current.runtime_metadata.analysisChunks.length;
  const savedResearch = await storedResearch(detail.task.currentAttemptId);
  const contentTechnical = savedResearch.extraction.technicalAnalysis;
  assert.equal('technicalAnalysis' in editorialContexts[0].contentHandoff, false);
  assert.equal(contentTechnical.chunks.length, count);
  assert.deepEqual(
    contentTechnical.chunks.map((chunk) => chunk.startOffset),
    Array.from({ length: count }, (_, i) => i * 11000),
  );
  assert.equal(projectAnalysisChunks.length - callsBefore, count - 1);
  assert.equal(
    callbacks
      .filter((c) => c.operation === 'result')
      .at(-1)
      .result.toolAttempts.filter((c) => c.toolName === 'WebFetch').length,
    0,
  );
  const checkpointCall = callbacks.find((c) => c.operation === 'analysis_checkpoint');
  const rejected = await app.inject({
    method: 'POST',
    url: '/internal/v1/research/events',
    headers: { authorization: `Bearer ${token}` },
    payload: {
      ...checkpointCall,
      checkpoint: { ...checkpointCall.checkpoint, chunkHash: 'a'.repeat(64) },
    },
  });
  assert.equal(rejected.statusCode, 409);
  assert.equal(rejected.json().accepted, false);
});
test('新路径停止后不采用迟到的分析或启动创作', async () => {
  scenario = 'analysis-hold';
  const id = await select(explicitPlan());
  for (let i = 0; i < 200 && !held; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(held, true);
  const detail = await api(`/tasks/${id}`);
  await api(`/tasks/${id}/attempts/${detail.task.currentAttemptId}/stop`, {
    expectedRevision: detail.task.revision,
    reason: '停止资料分析',
  });
  await wait(id, 'cancelled');
  for (let i = 0; i < 200 && !observedSignal.aborted; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(observedSignal.aborted, true);
  assert.equal((await api(`/tasks/${id}/research-results`)).items.length, 0);
  assert.equal(editorialContexts.length, 0);
});

async function approvedBrowserTask() {
  const id = await select(explicitPlan());
  let d = await wait(id, 'ready');
  await api(
    `/tasks/${id}/approvals`,
    {
      expectedRevision: d.task.revision,
      contentVersionId: d.currentContent.id,
      contentHash: d.currentContent.contentHash,
      reviewCycleId: d.currentReview.id,
      accountId: d.account.id,
    },
    201,
  );
  return {
    id,
    actor: (await api('/auth/me')).member,
    view: await api(`/tasks/${id}/browser-publication`),
  };
}
async function browserImage(id, view, key = randomUUID(), color = 'red') {
  const bytes = await sharp({ create: { width: 64, height: 80, channels: 3, background: color } })
    .png()
    .toBuffer();
  const boundary = `image-${randomUUID()}`;
  const metadata = { expectedRevision: view.revision, contentVersionId: view.contentVersionId };
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="metadata"\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="test.png"\r\nContent-Type: image/png\r\n\r\n`,
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const r = await app.inject({
    method: 'POST',
    url: `/api/v1/tasks/${id}/publication-assets`,
    headers: {
      origin,
      ...identity,
      'content-type': `multipart/form-data; boundary=${boundary}`,
      'idempotency-key': key,
    },
    payload,
  });
  assert.equal(r.statusCode, 202, r.body);
  return r.json().data;
}
async function browserPreview(id, view) {
  return api(`/tasks/${id}/publication-preview-confirmations`, {
    expectedRevision: view.revision,
    contentVersionId: view.contentVersionId,
    assetRevision: view.assetRevision,
    sessionId: publicationSession,
  });
}
async function browserQueue(id, view) {
  return api(`/tasks/${id}/browser-publications`, {
    expectedRevision: view.revision,
    confirmationId: view.confirmation.id,
    payloadHash: view.confirmation.payloadHash,
    authorizePublish: true,
  });
}
function publicationAdapter(options = {}) {
  let sends = 0,
    prepares = 0,
    reads = 0;
  return {
    get sends() {
      return sends;
    },
    get prepares() {
      return prepares;
    },
    get reads() {
      return reads;
    },
    async prepare(_page, _payload, _files, active) {
      prepares++;
      await active();
      if (options.beforePrepare) await options.beforePrepare();
    },
    async verify() {},
    async submit() {
      sends++;
      if (options.submitError) throw new Error('private-provider-error');
      return '123456789';
    },
    async observe() {
      reads++;
      return {
        status: options.status ?? 'published',
        message: '本地夹具观察',
        url: 'https://www.douyin.com/note/123456789',
        postId: '123456789',
      };
    },
  };
}
async function pausedBrowserTask() {
  let { id, view, actor } = await approvedBrowserTask();
  await browserQueue(id, await browserPreview(id, await browserImage(id, view)));
  await new BrowserPublicationWorker(
    browserPublications,
    publicationAdapter({
      beforePrepare: async () => {
        throw new Error('offline-pre-submit-stop');
      },
    }),
  ).runOnce();
  view = await api(`/tasks/${id}/browser-publication`);
  assert.equal(view.job.state, 'awaiting_user');
  assert.equal(view.job.submitIntentAt, null);
  assert.equal(view.job.submissionMayHaveOccurred, false);
  return { id, view, actor };
}
async function readyBrowserTask() {
  const { id, view, actor } = await approvedBrowserTask();
  return { id, actor, view: await browserPreview(id, await browserImage(id, view)) };
}
const queueBody = (view) => ({
  expectedRevision: view.revision,
  confirmationId: view.confirmation.id,
  payloadHash: view.confirmation.payloadHash,
  authorizePublish: true,
});

test('新任务发布自动释放未提交的暂停发送，保留旧内容素材和审计，重复请求只释放一次', async () => {
  const old = await pausedBrowserTask(),
    next = await readyBrowserTask();
  const content = (await api(`/tasks/${old.id}`)).currentContent;
  let fences = 0;
  browserPublications.browsers.fencePublication = async (_account, sessionId) => {
    fences++;
    assert.equal(sessionId, publicationSession);
    publicationLoggedIn = false; // Closing the old window invalidates its observation.
    const reserved = (
      await client.query(
        'SELECT state,cancel_requested FROM browser_publication_jobs WHERE id=$1',
        [old.view.job.id],
      )
    ).rows[0];
    assert.equal(reserved.state, 'awaiting_user');
    assert.equal(reserved.cancel_requested, true);
    await api(
      `/tasks/${old.id}/browser-publication/commands`,
      {
        expectedRevision: old.view.revision,
        dispatchId: old.view.job.id,
        action: 'resume',
        reason: '不能与释放并发恢复',
      },
      409,
    );
  };
  const key = randomUUID(),
    body = queueBody(next.view);
  const send = () =>
    app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${next.id}/browser-publications`,
      headers: { origin, ...identity, 'idempotency-key': key },
      payload: body,
    });
  const results = await Promise.all([send(), send()]);
  for (const result of results) assert.equal(result.statusCode, 202, result.body);
  assert.equal(results[0].json().data.job.id, results[1].json().data.job.id);
  assert.equal(fences, 1);
  const retired = await api(`/tasks/${old.id}/browser-publication`);
  assert.equal(retired.job.state, 'cancelled');
  assert.match(retired.job.message, new RegExp(next.id));
  assert.equal(retired.assets.length, 1);
  const detail = await api(`/tasks/${old.id}`);
  assert.equal(detail.task.activePublishOperationId, null);
  assert.deepEqual(detail.currentContent, content);
  assert.equal(
    (
      await client.query(
        "SELECT count(*)::int AS n FROM audit_events WHERE task_id=$1 AND action='browser_publication.auto_released'",
        [old.id],
      )
    ).rows[0].n,
    1,
  );
  const adapter = publicationAdapter();
  await new BrowserPublicationWorker(browserPublications, adapter).runOnce();
  assert.equal(adapter.sends, 1);
  assert.equal((await api(`/tasks/${next.id}/browser-publication`)).job.state, 'published');
});

for (const unsafe of ['queued', 'running', 'leased', 'possible', 'verification_required']) {
  test(`新任务不能自动释放旧发送：${unsafe}`, async () => {
    const old = await pausedBrowserTask(),
      next = await readyBrowserTask();
    await client.query(
      'UPDATE browser_publication_jobs SET state=$2,lease_token=$3,lease_expires_at=$4,submission_may_have_occurred=$5 WHERE id=$1',
      [
        old.view.job.id,
        unsafe === 'leased' || unsafe === 'possible' ? 'awaiting_user' : unsafe,
        unsafe === 'leased' || unsafe === 'running' ? randomUUID() : null,
        unsafe === 'leased' || unsafe === 'running' ? new Date(Date.now() + 30000) : null,
        unsafe === 'possible',
      ],
    );
    let fences = 0;
    browserPublications.browsers.fencePublication = async () => {
      fences++;
    };
    await api(`/tasks/${next.id}/browser-publications`, queueBody(next.view), 423);
    assert.equal(fences, 0);
    assert.equal(
      (await api(`/tasks/${old.id}`)).task.activePublishOperationId,
      old.view.job.operationId,
    );
    assert.equal((await api(`/tasks/${next.id}/browser-publication`)).job, null);
  });
}
test('旧浏览器停止失败不释放账号，新任务不入队', async () => {
  const old = await pausedBrowserTask(),
    next = await readyBrowserTask();
  browserPublications.browsers.fencePublication = async () => {
    throw new Error('offline-close-failed');
  };
  await assert.rejects(
    browserPublications.command(
      next.actor,
      next.id,
      randomUUID(),
      'createBrowserPublication',
      queueBody(next.view),
    ),
    /offline-close-failed/,
  );
  const view = await api(`/tasks/${old.id}/browser-publication`);
  assert.equal(view.job.state, 'verification_required');
  assert.equal(view.job.submissionMayHaveOccurred, true);
  assert.equal((await api(`/tasks/${next.id}/browser-publication`)).job, null);
  assert.equal(
    (await api(`/tasks/${old.id}`)).task.activePublishOperationId,
    old.view.job.operationId,
  );
});
test('旧发送已提交或停止期间状态变化，新任务不能自动释放', async () => {
  const old = await pausedBrowserTask(),
    next = await readyBrowserTask();
  browserPublications.browsers.fencePublication = async () => {
    await client.query(
      "UPDATE browser_publication_jobs SET state='verification_required',submission_may_have_occurred=true WHERE id=$1",
      [old.view.job.id],
    );
  };
  await api(`/tasks/${next.id}/browser-publications`, queueBody(next.view), 423);
  assert.equal(
    (await api(`/tasks/${old.id}/browser-publication`)).job.state,
    'verification_required',
  );
  assert.equal(
    (await api(`/tasks/${old.id}`)).task.activePublishOperationId,
    old.view.job.operationId,
  );
  assert.equal((await api(`/tasks/${next.id}/browser-publication`)).job, null);
});
test('已记录提交意图的旧发送不自动释放，新发送也不提交', async () => {
  let { id, view } = await approvedBrowserTask();
  await browserQueue(id, await browserPreview(id, await browserImage(id, view)));
  const adapter = publicationAdapter({ submitError: true });
  await new BrowserPublicationWorker(browserPublications, adapter).runOnce();
  view = await api(`/tasks/${id}/browser-publication`);
  assert.ok(view.job.submitIntentAt);
  const next = await readyBrowserTask();
  let fences = 0;
  browserPublications.browsers.fencePublication = async () => {
    fences++;
  };
  await api(`/tasks/${next.id}/browser-publications`, queueBody(next.view), 423);
  assert.equal(fences, 0);
  assert.equal(adapter.sends, 1);
  assert.equal((await api(`/tasks/${next.id}/browser-publication`)).job, null);
});
test('后端重启后暂停且未提交的旧任务允许重新打开浏览器登录，活动或不确定发送仍阻止', async () => {
  const old = await pausedBrowserTask();
  const accountId = (await api(`/tasks/${old.id}`)).account.id;
  const store = new DatabaseBrowserSessionStore(database.db);
  const accepted = {
    accountId,
    registrationVersion: 1,
    sessionId: null,
    browserState: 'closed',
    loginStatus: 'unverified',
    verificationMode: 'login_only',
    bindingMatches: true,
    observedAccountId: null,
    checkedAt: null,
    message: 'offline-open',
    error: null,
  };
  const input = (operation) => ({
    actor: old.actor,
    accountId,
    operation,
    key: randomUUID(),
    requestId: randomUUID(),
    body: { expectedRegistrationVersion: 1, expectedSessionId: null },
  });
  await store.admit(input('openBrowserSession'), accepted, () => {});
  await assert.rejects(
    store.admit(input('closeBrowserSession'), accepted, () => {}),
    { code: 'PUBLICATION_LOCKED' },
  );
  await assert.rejects(
    store.admit(input('openBrowserSession'), { ...accepted, browserState: 'open' }, () => {}),
    { code: 'PUBLICATION_LOCKED' },
  );
  await client.query(
    'UPDATE browser_publication_jobs SET submission_may_have_occurred=true WHERE id=$1',
    [old.view.job.id],
  );
  await assert.rejects(
    store.admit(input('openBrowserSession'), accepted, () => {}),
    { code: 'PUBLICATION_LOCKED' },
  );
});
test('待核实发送停止后可打开或前置浏览器，保留原提交标记与账号占用，执行租约仍阻断', async () => {
  let { id, view, actor } = await approvedBrowserTask();
  await browserQueue(id, await browserPreview(id, await browserImage(id, view)));
  const adapter = publicationAdapter({ submitError: true });
  await new BrowserPublicationWorker(browserPublications, adapter).runOnce();
  view = await api(`/tasks/${id}/browser-publication`);
  assert.equal(view.job.state, 'verification_required');
  assert.ok(view.job.submitIntentAt);
  const detail = await api(`/tasks/${id}`);
  const store = new DatabaseBrowserSessionStore(database.db);
  const accepted = {
    accountId: detail.account.id,
    registrationVersion: 1,
    sessionId: null,
    browserState: 'closed',
    loginStatus: 'unverified',
    verificationMode: 'login_only',
    bindingMatches: true,
    observedAccountId: null,
    checkedAt: null,
    message: 'offline-inspect',
    error: null,
  };
  const input = (operation) => ({
    actor,
    accountId: detail.account.id,
    operation,
    key: randomUUID(),
    requestId: randomUUID(),
    body: { expectedRegistrationVersion: 1, expectedSessionId: null },
  });
  await store.admit(input('openBrowserSession'), accepted, () => {});
  await store.admit(input('openBrowserSession'), { ...accepted, browserState: 'open' }, () => {});
  await assert.rejects(
    store.admit(input('closeBrowserSession'), accepted, () => {}),
    {
      code: 'PUBLICATION_LOCKED',
    },
  );
  assert.deepEqual((await api(`/tasks/${id}/browser-publication`)).job, view.job);
  assert.equal((await api(`/tasks/${id}`)).task.activePublishOperationId, view.job.operationId);
  assert.equal(adapter.sends, 1);
  const next = await readyBrowserTask();
  await api(`/tasks/${next.id}/browser-publications`, queueBody(next.view), 423);
  await client.query(
    "UPDATE browser_publication_jobs SET lease_token=$1,lease_expires_at=now()+interval '1 minute' WHERE id=$2",
    [randomUUID(), view.job.id],
  );
  await assert.rejects(
    store.admit(input('openBrowserSession'), accepted, () => {}),
    {
      code: 'PUBLICATION_LOCKED',
    },
  );
});
test('新任务预览过期不能停止旧发送；不同新请求并发只接入一个', async () => {
  const old = await pausedBrowserTask(),
    next = await readyBrowserTask();
  let fences = 0;
  browserPublications.browsers.fencePublication = async () => {
    fences++;
  };
  await api(
    `/tasks/${next.id}/browser-publications`,
    { ...queueBody(next.view), payloadHash: 'f'.repeat(64) },
    409,
  );
  assert.equal(fences, 0);
  assert.equal((await api(`/tasks/${old.id}/browser-publication`)).job.state, 'awaiting_user');
  const another = await readyBrowserTask();
  const responses = await Promise.all(
    [next, another].map(({ id, view }) =>
      app.inject({
        method: 'POST',
        url: `/api/v1/tasks/${id}/browser-publications`,
        headers: { origin, ...identity, 'idempotency-key': randomUUID() },
        payload: queueBody(view),
      }),
    ),
  );
  assert.deepEqual(responses.map((r) => r.statusCode).sort(), [202, 423]);
  assert.equal(fences, 1);
});

test('真实批准策划经过 multipart 上传、预览和后台提交，发布只发生一次', async () => {
  let { id, view } = await approvedBrowserTask();
  assert.equal(view.canPrepare, true);
  const key = randomUUID();
  const uploaded = await browserImage(id, view, key);
  const replay = await browserImage(id, view, key);
  assert.deepEqual(replay, uploaded);
  view = uploaded;
  const image = await app.inject({
    method: 'GET',
    url: `/api/v1/tasks/${id}/publication-assets/${view.assets[0].id}/file`,
    headers: identity,
  });
  assert.equal(image.statusCode, 200);
  assert.equal(image.headers['content-type'], 'image/png');
  view = await browserPreview(id, view);
  assert.equal(view.confirmation.valid, true);
  const adapter = publicationAdapter(),
    worker = new BrowserPublicationWorker(browserPublications, adapter);
  view = await browserQueue(id, view);
  assert.equal(view.job.state, 'queued');
  await worker.runOnce();
  await worker.runOnce();
  assert.equal(adapter.sends, 1);
  const d = await api(`/tasks/${id}`);
  assert.equal(d.task.lifecycle, 'published');
  assert.equal((await api(`/tasks/${id}/browser-publication`)).job.state, 'published');
});
test('不提供Research补充资料生成策划后上传抖音成品图片，再批准预览和发布', async () => {
  const id = await select(explicitPlan());
  let detail = await wait(id, 'ready');
  const planHash = detail.currentContent.planHash;
  const contentId = detail.currentContent.id;
  assert.ok(detail.currentContent.plan);
  assert.equal(researchDispatches, 0);
  assert.equal(projectVideoFetches.length, 0);
  const modelCalls = editorialContexts.length;
  let view = await api(`/tasks/${id}/browser-publication`);
  assert.equal(view.canPrepare, true);
  assert.equal(view.canConfirmPreview, false);
  view = await browserImage(id, view, randomUUID(), 'red');
  view = await browserImage(id, view, randomUUID(), 'blue');
  const ordered = view.assets.map((a) => a.id).reverse();
  view = await api(
    `/tasks/${id}/publication-assets/order`,
    {
      expectedRevision: view.revision,
      contentVersionId: contentId,
      assetIds: ordered,
    },
    202,
    'PUT',
  );
  assert.deepEqual(
    view.assets.map((a) => a.id),
    ordered,
  );
  assert.equal(editorialContexts.length, modelCalls);
  assert.equal(researchDispatches, 0);
  detail = await api(`/tasks/${id}`);
  assert.equal(detail.currentContent.planHash, planHash);
  await api(
    `/tasks/${id}/approvals`,
    {
      expectedRevision: detail.task.revision,
      contentVersionId: contentId,
      contentHash: detail.currentContent.contentHash,
      reviewCycleId: detail.currentReview.id,
      accountId: detail.account.id,
    },
    201,
  );
  view = await browserPreview(id, await api(`/tasks/${id}/browser-publication`));
  await browserQueue(id, view);
  const adapter = publicationAdapter();
  await new BrowserPublicationWorker(browserPublications, adapter).runOnce();
  assert.equal(adapter.sends, 1);
  assert.equal((await api(`/tasks/${id}/browser-publication`)).job.state, 'published');
});
test('没有策划时明确等待内容生成，不能将Research资料当作抖音成品图片发布', async () => {
  const detail = await api(
    '/tasks',
    { title: '待策划', originalRequest: '仅用于测试', referenceInputs: [] },
    201,
  );
  const view = await api(`/tasks/${detail.task.id}/browser-publication`);
  assert.equal(view.canPrepare, false);
  assert.equal(view.canPublish, false);
  assert.match(view.reason, /Research 补充资料/);
});
test('旧素材预览、跨任务图片引用、非布尔发布授权与未登录均不能发送', async () => {
  let { id, view } = await approvedBrowserTask();
  view = await browserImage(id, view);
  view = await browserPreview(id, view);
  const old = view;
  view = await browserImage(id, view, randomUUID(), 'blue');
  assert.equal(view.confirmation.valid, false);
  await api(
    `/tasks/${id}/browser-publications`,
    {
      expectedRevision: view.revision,
      confirmationId: old.confirmation.id,
      payloadHash: old.confirmation.payloadHash,
      authorizePublish: true,
    },
    409,
  );
  const wrong = await app.inject({
    method: 'PUT',
    url: `/api/v1/tasks/${id}/publication-assets/order`,
    headers: { origin, ...identity, 'idempotency-key': randomUUID() },
    payload: {
      expectedRevision: view.revision,
      contentVersionId: view.contentVersionId,
      assetIds: [randomUUID()],
    },
  });
  assert.equal(wrong.statusCode, 409);
  await api(
    `/tasks/${id}/browser-publications`,
    {
      expectedRevision: view.revision,
      confirmationId: old.confirmation.id,
      payloadHash: old.confirmation.payloadHash,
      authorizePublish: 'true',
    },
    400,
  );
  publicationLoggedIn = false;
  await api(
    `/tasks/${id}/publication-preview-confirmations`,
    {
      expectedRevision: view.revision,
      contentVersionId: view.contentVersionId,
      assetRevision: view.assetRevision,
      sessionId: publicationSession,
    },
    409,
  );
});
test('换号后的原策划可上传成品图，复核并重新批准后恢复预览发布', async () => {
  let { id, view } = await approvedBrowserTask();
  await browserImage(id, view);
  const registration = await api('/account-registration');
  await api(
    '/account-registration',
    {
      expectedVersion: registration.account.registrationVersion,
      displayName: '测试抖音账号',
      platformAccountId: '48526026215',
      manualPublishEnabled: true,
      manualAuthorizationConfirmed: true,
      reason: '隔离测试：更换账号使批准失效',
    },
    200,
    'PUT',
  );
  view = await api(`/tasks/${id}/browser-publication`);
  assert.equal(view.canPrepare, true);
  assert.equal(view.canConfirmPreview, false);
  assert.equal(view.canPublish, false);
  view = await browserImage(id, view, randomUUID(), 'blue');
  assert.equal(view.assets.length, 2);
  view = await api(
    `/tasks/${id}/publication-assets/order`,
    {
      expectedRevision: view.revision,
      contentVersionId: view.contentVersionId,
      assetIds: view.assets.map((a) => a.id).reverse(),
    },
    202,
    'PUT',
  );
  await api(
    `/tasks/${id}/publication-preview-confirmations`,
    {
      expectedRevision: view.revision,
      contentVersionId: view.contentVersionId,
      assetRevision: view.assetRevision,
      sessionId: publicationSession,
    },
    409,
  );
  await api(
    `/tasks/${id}/browser-publications`,
    {
      expectedRevision: view.revision,
      confirmationId: randomUUID(),
      payloadHash: 'a'.repeat(64),
      authorizePublish: true,
    },
    409,
  );
  assert.equal(
    (await client.query('select count(*)::int as n from browser_publication_jobs')).rows[0].n,
    0,
  );
  let detail = await api(`/tasks/${id}`);
  const originalPlan = detail.currentContent.planHash;
  const originalContent = detail.currentContent.id;
  const modelCalls = editorialContexts.length;
  assert.equal(detail.actions.review.allowed, true);
  assert.equal(detail.actions.save.allowed, false);
  await api(
    `/tasks/${id}/content-versions`,
    {
      expectedRevision: detail.task.revision,
      baseContentVersionId: originalContent,
      body: '不可将完整策划降级为纯文案',
    },
    409,
  );
  const recheck = await api(`/tasks/${id}/reviews`, {
    expectedRevision: detail.task.revision,
    contentVersionId: originalContent,
    subjectiveNote: '',
  });
  assert.equal(recheck.records.at(-1).outcome, 'pass');
  assert.match(recheck.records.at(-1).checks.join('\n'), /人工账号规则复核/);
  detail = await api(`/tasks/${id}`);
  assert.equal(detail.currentContent.id, originalContent);
  assert.equal(detail.currentContent.planHash, originalPlan);
  assert.equal(editorialContexts.length, modelCalls);
  await api(
    `/tasks/${id}/approvals`,
    {
      expectedRevision: detail.task.revision,
      contentVersionId: originalContent,
      contentHash: detail.currentContent.contentHash,
      reviewCycleId: recheck.id,
      accountId: detail.account.id,
    },
    201,
  );
  view = await browserPreview(id, await api(`/tasks/${id}/browser-publication`));
  await browserQueue(id, view);
  const adapter = publicationAdapter();
  await new BrowserPublicationWorker(browserPublications, adapter).runOnce();
  assert.equal(adapter.sends, 1);
});
test('未通过Review或未曾批准的策划不能用账号复核跳过原阻断', async () => {
  editorialMode = 'exhaust';
  const id = await select(explicitPlan());
  const d = await wait(id, 'manual_required');
  assert.ok(d.currentContent.plan);
  assert.equal(d.actions.review.allowed, false);
  await api(
    `/tasks/${id}/reviews`,
    {
      expectedRevision: d.task.revision,
      contentVersionId: d.currentContent.id,
      subjectiveNote: '',
    },
    409,
  );
  assert.equal((await api(`/tasks/${id}`)).currentReview.id, d.currentReview.id);
});
test('重复点击和并发不同幂等键只有一条发送，快照与提交标记不可改写', async () => {
  let { id, view } = await approvedBrowserTask();
  view = await browserPreview(id, await browserImage(id, view));
  const body = {
    expectedRevision: view.revision,
    confirmationId: view.confirmation.id,
    payloadHash: view.confirmation.payloadHash,
    authorizePublish: true,
  };
  const results = await Promise.all(
    [1, 2].map(() =>
      app.inject({
        method: 'POST',
        url: `/api/v1/tasks/${id}/browser-publications`,
        headers: { origin, ...identity, 'idempotency-key': randomUUID() },
        payload: body,
      }),
    ),
  );
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [202, 409]);
  assert.equal(
    (await client.query('select count(*)::int as n from browser_publication_jobs')).rows[0].n,
    1,
  );
  await assert.rejects(
    client.query('update publication_previews set payload=payload||\'{"body":"tampered"}\'::jsonb'),
  );
  const adapter = publicationAdapter({ status: 'processing' });
  await new BrowserPublicationWorker(browserPublications, adapter).runOnce();
  await assert.rejects(client.query('update browser_publication_jobs set submit_intent_at=null'));
  await assert.rejects(client.query("update browser_publication_jobs set state='queued'"));
  assert.equal(adapter.sends, 1);
});
test('提交后丢失回执与进程恢复仅查验，不重新上传或点击', async () => {
  let { id, view } = await approvedBrowserTask();
  await browserQueue(id, await browserPreview(id, await browserImage(id, view)));
  const broken = publicationAdapter({ submitError: true });
  await new BrowserPublicationWorker(browserPublications, broken).runOnce();
  view = await api(`/tasks/${id}/browser-publication`);
  assert.equal(view.job.state, 'verification_required');
  assert.ok(view.job.submitIntentAt);
  assert.equal(broken.sends, 1);
  await api(`/tasks/${id}/browser-publication/commands`, {
    expectedRevision: view.revision,
    dispatchId: view.job.id,
    action: 'check',
    reason: '只核实原发送',
  });
  const restored = publicationAdapter({ status: 'processing' });
  await new BrowserPublicationWorker(browserPublications, restored).runOnce();
  assert.equal(restored.prepares, 0);
  assert.equal(restored.sends, 0);
  assert.equal(restored.reads, 1);
});
test('过期执行租约保留不确定结果，人工请求继续也只读核实', async () => {
  let { id, view } = await approvedBrowserTask();
  await browserQueue(id, await browserPreview(id, await browserImage(id, view)));
  await client.query(
    "update browser_publication_jobs set state='running',lease_token=$1,lease_expires_at=now()-interval '1 second'",
    [randomUUID()],
  );
  const adapter = publicationAdapter();
  await new BrowserPublicationWorker(browserPublications, adapter).runOnce();
  assert.equal(adapter.sends, 0);
  view = await api(`/tasks/${id}/browser-publication`);
  assert.equal(view.job.state, 'verification_required');
  assert.equal(view.job.submissionMayHaveOccurred, true);
  await api(`/tasks/${id}/browser-publication/commands`, {
    expectedRevision: view.revision,
    dispatchId: view.job.id,
    action: 'check',
    reason: '检查失去执行权的旧发送',
  });
  await new BrowserPublicationWorker(browserPublications, adapter).runOnce();
  assert.equal(adapter.prepares, 0);
  assert.equal(adapter.sends, 0);
  assert.equal(adapter.reads, 1);
});
test('排队取消不触碰平台，并可基于有效预览显式重试', async () => {
  let { id, view } = await approvedBrowserTask();
  view = await browserQueue(id, await browserPreview(id, await browserImage(id, view)));
  await api(`/tasks/${id}/browser-publication/commands`, {
    expectedRevision: view.revision,
    dispatchId: view.job.id,
    action: 'cancel',
    reason: '取消排队',
  });
  const adapter = publicationAdapter();
  await new BrowserPublicationWorker(browserPublications, adapter).runOnce();
  assert.equal(adapter.sends, 0);
  view = await api(`/tasks/${id}/browser-publication`);
  assert.equal(view.job.state, 'cancelled');
  await api(`/tasks/${id}/browser-publication/commands`, {
    expectedRevision: view.revision,
    dispatchId: view.job.id,
    action: 'retry',
    reason: '重新授权同一冻结预览',
  });
  await new BrowserPublicationWorker(browserPublications, adapter).runOnce();
  assert.equal(adapter.sends, 1);
  assert.equal((await api(`/tasks/${id}/browser-publication`)).job.state, 'published');
});

test('素材预览受同团队 Session 保护，发布锁期间不能改素材', async () => {
  let { id, view } = await approvedBrowserTask();
  view = await browserImage(id, view);
  const response = await app.inject({
    method: 'GET',
    url: `/api/v1/tasks/${id}/publication-assets/${view.assets[0].id}/file`,
  });
  assert.equal(response.statusCode, 401);
  const missingCsrf = await app.inject({
    method: 'POST',
    url: `/api/v1/tasks/${id}/browser-publications`,
    headers: { cookie: identity.cookie, origin, 'idempotency-key': randomUUID() },
    payload: {
      expectedRevision: view.revision,
      confirmationId: randomUUID(),
      payloadHash: 'a'.repeat(64),
      authorizePublish: true,
    },
  });
  assert.equal(missingCsrf.statusCode, 403);
  view = await browserQueue(id, await browserPreview(id, view));
  const reorder = await app.inject({
    method: 'PUT',
    url: `/api/v1/tasks/${id}/publication-assets/order`,
    headers: { ...identity, origin, 'idempotency-key': randomUUID() },
    payload: {
      expectedRevision: view.revision,
      contentVersionId: view.contentVersionId,
      assetIds: [],
    },
  });
  assert.equal(reorder.statusCode, 409);
});
test('提交后取消不会解锁或重发，人工明确未发布须确认并保留历史', async () => {
  let { id, view } = await approvedBrowserTask();
  await browserQueue(id, await browserPreview(id, await browserImage(id, view)));
  const adapter = publicationAdapter({ status: 'processing' }),
    worker = new BrowserPublicationWorker(browserPublications, adapter);
  await worker.runOnce();
  view = await api(`/tasks/${id}/browser-publication`);
  await api(`/tasks/${id}/browser-publication/commands`, {
    expectedRevision: view.revision,
    dispatchId: view.job.id,
    action: 'cancel',
    reason: '停止查验',
  });
  await worker.runOnce();
  view = await api(`/tasks/${id}/browser-publication`);
  assert.equal(view.job.state, 'verification_required');
  assert.equal(adapter.sends, 1);
  await api(
    `/tasks/${id}/browser-publication/commands`,
    {
      expectedRevision: view.revision,
      dispatchId: view.job.id,
      action: 'confirm_not_published',
      reason: '已检查',
      manualConfirmed: false,
    },
    409,
  );
  await api(`/tasks/${id}/browser-publication/commands`, {
    expectedRevision: view.revision,
    dispatchId: view.job.id,
    action: 'confirm_not_published',
    reason: '已停止原执行并逐项核实，明确没有提交作品',
    manualConfirmed: true,
  });
  view = await api(`/tasks/${id}/browser-publication`);
  assert.equal(view.job.state, 'failed');
  assert.equal((await api(`/tasks/${id}`)).task.activePublishOperationId, null);
  assert.ok(view.job.observations.length >= 2);
});

test('释放浏览器时同步结束全部数据库占用，失败保留原锁，重放不关闭新窗口', async () => {
  let { id, view } = await approvedBrowserTask();
  await browserQueue(id, await browserPreview(id, await browserImage(id, view)));
  await new BrowserPublicationWorker(
    browserPublications,
    publicationAdapter({ submitError: true }),
  ).runOnce();
  view = await api(`/tasks/${id}/browser-publication`);
  const body = {
    expectedRevision: view.revision,
    dispatchId: view.job.id,
    action: 'confirm_not_published',
    reason: '确认没有发布，关闭旧窗口并释放数据库占用',
    manualConfirmed: true,
    url: null,
  };
  let fences = 0,
    failFence = true;
  browserPublications.browsers.fencePublication = async (_account, sessionId) => {
    fences++;
    assert.equal(sessionId, publicationSession);
    if (failFence) throw new Error('offline-window-close-failed');
  };
  await api(
    `/tasks/${id}/browser-publication/commands`,
    { ...body, expectedRevision: view.revision + 1 },
    409,
  );
  await api(
    `/tasks/${id}/browser-publication/commands`,
    { ...body, action: 'confirm_published', url: 'https://example.com/note/1' },
    400,
  );
  assert.equal(fences, 0);
  const key = randomUUID();
  const send = () =>
    app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${id}/browser-publication/commands`,
      headers: { origin, ...identity, 'idempotency-key': key },
      payload: body,
    });
  assert.equal((await send()).statusCode, 500);
  assert.deepEqual((await api(`/tasks/${id}/browser-publication`)).job, view.job);
  assert.equal((await api(`/tasks/${id}`)).task.activePublishOperationId, view.job.operationId);
  failFence = false;
  const released = await send();
  assert.equal(released.statusCode, 202, released.body);
  const row = (
    await client.query(
      `SELECT j.state,j.phase,j.lease_token,j.lease_expires_at,j.next_check_at,
    j.submit_intent_at,o.status AS operation_status,d.status AS dispatch_status,d.finished_at,t.active_publish_operation_id
    FROM browser_publication_jobs j JOIN task_publication_operations o ON o.id=j.operation_id
    JOIN task_publication_dispatches d ON d.id=j.id JOIN tasks t ON t.id=j.task_id WHERE j.id=$1`,
      [view.job.id],
    )
  ).rows[0];
  assert.equal(row.state, 'failed');
  assert.equal(row.phase, 'finished');
  assert.equal(row.operation_status, 'failed');
  assert.equal(row.dispatch_status, 'failed');
  assert.ok(row.finished_at);
  assert.ok(row.submit_intent_at, 'Preserve original submission history');
  for (const name of [
    'lease_token',
    'lease_expires_at',
    'next_check_at',
    'active_publish_operation_id',
  ])
    assert.equal(row[name], null);
  const next = await readyBrowserTask();
  await browserQueue(next.id, next.view);
  const beforeReplay = fences;
  const replay = await send();
  assert.equal(replay.statusCode, 202, replay.body);
  assert.equal(replay.json().meta.replayed, true);
  assert.equal(fences, beforeReplay);
  assert.ok((await api(`/tasks/${next.id}`)).task.activePublishOperationId);
});

test('仓库分析真实 HTTP 和数据库贯通 DSH 执行器、源码证据、作者图、Content 与 Review', async () => {
  assert.equal(configuration.research.policy.repositoryExecutor, 'dsh');
  assert.ok(
    configuration.research.policy.skills.every(
      (skill) => skill.name !== 'github-repository-analyzer',
    ),
  );
  const executor = configuration.research.policy.repositoryExecutor;
  const captureStarted = Promise.withResolvers();
  const captureRelease = Promise.withResolvers();
  const sourceRead = Promise.withResolvers();
  const captureUrls = [];
  try {
    const checkout = join(directory, 'repository-checkout');
    await mkdir(join(checkout, 'src'), { recursive: true });
    await writeFile(
      join(checkout, 'src/index.ts'),
      'export const meaning = 42;\nexport const offset = 1;\n',
    );
    const run = promisify(execFile);
    await run('git', ['init', '--quiet', checkout]);
    await run('git', ['-C', checkout, 'add', '.']);
    await run('git', [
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
    const profileBytes = await sharp({
      create: { width: 1080, height: 1440, channels: 3, background: 'white' },
    })
      .png()
      .toBuffer();
    captureRepositoryAuthor = async (url) => {
      captureUrls.push(url);
      captureStarted.resolve();
      await captureRelease.promise;
      return { bytes: profileBytes, name: 'GitHub 作者资料 - example.png' };
    };
    onRepositoryRead = sourceRead.resolve;
    const id = await select(); // New authorizations default to repository analysis even without a sourcePlan body.
    try {
      await Promise.race([
        Promise.all([captureStarted.promise, sourceRead.promise]),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('未并行读取源码和截取作者资料')), 5000).unref(),
        ),
      ]);
      assert.deepEqual(captureUrls, ['https://github.com/example/fixture']);
      assert.equal((await api(`/tasks/${id}`)).currentContent, null);
    } finally {
      captureRelease.resolve();
    }
    const detail = await wait(id, 'ready');
    assert.ok(detail.currentContent);
    assert.equal(detail.currentReview.status, 'completed');
    const publication = await api(`/tasks/${id}/browser-publication`);
    assert.equal(publication.assets.length, 1);
    assert.equal(publication.assets[0].width, 1080);
    assert.equal(publication.assets[0].height, 1440);
    assert.equal(
      (
        await client.query('SELECT content_version_id FROM publication_assets WHERE task_id=$1', [
          id,
        ])
      ).rows[0].content_version_id,
      null,
    );
    const list = await api(`/tasks/${id}/research-results`);
    const report = await api(`/tasks/${id}/research-results/${list.items[0].id}`);
    assert.ok(report.extraction.repositoryAnalysis);
    assert.equal(report.extraction.repositoryAnalysis.readingBudget.filesRead, 1);
    assert.deepEqual(
      report.toolAttempts.map((a) => a.toolName),
      ['RepositoryScan', 'RepositoryRead'],
    );
    assert.equal(report.materials[0].kind, 'repository_file');
    assert.equal(report.extraction.evidence[0].locator.kind, 'repository');
    const contentInput = editorialContexts[0].contentHandoff;
    assert.equal(contentInput.claims[0].verificationStatus, 'verified');
    assert.equal(
      contentInput.evidence[0].locator.commit,
      report.extraction.repositoryAnalysis.snapshot.commit,
    );
    assert.equal('repositoryAnalysis' in contentInput, false);
    assert.equal('materials' in contentInput, false);
    assert.equal(contentInput.researchResultId, report.id);
    assert.equal(projectAnalysisChunks.length, 0);
    assert.ok(!rejections.length, rejections.map((e) => e.message).join(';'));

    scenario = 'repository-budget-pause';
    const previousEditorialRuns = editorialContexts.length;
    const limitedPlan = {
      ...explicitPlan('readme_only'),
      repositoryAnalysis: {
        depth: 'standard',
        readingLimits: { maxFiles: 6, maxLines: 1, maxEstimatedTokens: 4000, maxMinutes: 25 },
      },
    };
    const pausedId = await select(limitedPlan);
    const paused = await wait(pausedId, 'awaiting_research_retry');
    assert.equal(paused.agentExecution.lastDecision.decision, 'research_paused');
    assert.equal(paused.agentExecution.lastDecision.reasonCode, 'RESEARCH_BUDGET_EXHAUSTED');
    assert.equal(paused.currentContent, null);
    assert.equal(paused.currentAttempt.error, null);
    const pausedList = await api(`/tasks/${pausedId}/research-results`);
    const pausedReport = await api(`/tasks/${pausedId}/research-results/${pausedList.items[0].id}`);
    assert.equal(pausedReport.extraction.status, 'partial');
    const pausedCoreGaps = pausedReport.extraction.gaps.filter((gap) => gap.severity === 'core');
    assert.equal(pausedCoreGaps.length, 2);
    assert.ok(pausedCoreGaps.every((gap) => gap.availability === 'budget_exhausted'));
    assert.equal(editorialContexts.length, previousEditorialRuns);
    const pausedMetadata = (
      await client.query(
        "select runtime_metadata from execution_steps where attempt_id=$1 and role='research' order by ordinal desc limit 1",
        [paused.task.currentAttemptId],
      )
    ).rows[0].runtime_metadata;
    assert.equal(pausedMetadata.repositoryDelivery.status, 'partial');
    assert.equal(pausedMetadata.repositoryDelivery.unresolved.length, pausedCoreGaps.length);
    assert.equal(pausedMetadata.repositoryCheckpoint.windows.length, 1);

    scenario = 'ready';
    await api(`/tasks/${pausedId}/research-attempt-retries`, {
      previousAttemptId: paused.task.currentAttemptId,
      expectedRevision: paused.task.revision,
      reason: '批准新的取证额度',
      authorizeResearch: true,
      repositoryTarget: { path: 'src/index.ts', start: 2, end: 2 },
      sourcePlan: { ...explicitPlan('readme_only'), repositoryAnalysis: { depth: 'standard' } },
    });
    const workerWarnings = [];
    let temporalWorker;
    if (temporalAddress) {
      const staged = await api(`/tasks/${pausedId}`);
      assert.equal(staged.execution, 'queued');
      assert.equal(
        (
          await client.query('SELECT next_run_at FROM execution_attempts WHERE id=$1', [
            staged.task.currentAttemptId,
          ])
        ).rows[0].next_run_at,
        null,
      );
      temporalWorker = await startRepositoryResumeWorker(
        database.db,
        { address: temporalAddress, namespace: 'default', tls: false },
        (message) => workerWarnings.push(message),
      );
    }
    try {
      const resumed = await wait(pausedId, 'ready');
      assert.notEqual(resumed.task.currentAttemptId, paused.task.currentAttemptId);
      assert.equal(captureUrls.length, 2);
      assert.equal((await api(`/tasks/${pausedId}/browser-publication`)).assets.length, 1);
      const [registry] = (
        await client.query('SELECT snapshot FROM research_registries WHERE attempt_id=$1', [
          resumed.task.currentAttemptId,
        ])
      ).rows;
      assert.equal(registry.snapshot.materials[0].extractionVersion, 'repository-resumed-v1');
      assert.equal(
        registry.snapshot.materials[0].contentSha256,
        pausedMetadata.repositoryCheckpoint.windows[0].sha256,
      );
      assert.deepEqual(workerWarnings, []);
    } finally {
      await temporalWorker?.stop();
    }

    scenario = 'repository-budget-with-evidence';
    const contentIndex = editorialContexts.length;
    const partialId = await select(limitedPlan);
    const partial = await wait(partialId, 'ready');
    assert.equal(partial.agentExecution.lastDecision.decision, 'ready_for_content');
    const partialContent = editorialContexts[contentIndex];
    assert.ok(partial.currentContent);
    assert.deepEqual(partialContent.unverified_gaps, partialContent.contentHandoff.gaps);
    assert.equal(partialContent.unverified_gaps.length, 2);
    assert.ok(partialContent.unverified_gaps.every((gap) => gap.severity === 'core'));
    assert.ok(partialContent.generation_instruction);

    scenario = 'repository-no-citations';
    const uncitedId = await select();
    const uncited = await wait(uncitedId, 'awaiting_research_retry');
    assert.equal(uncited.currentContent, null);
    const uncitedMetadata = (
      await client.query(
        "select runtime_metadata from execution_steps where attempt_id=$1 and role='research' order by ordinal desc limit 1",
        [uncited.task.currentAttemptId],
      )
    ).rows[0].runtime_metadata;
    assert.equal(uncitedMetadata.repositoryDelivery.status, 'complete');
    assert.deepEqual(uncitedMetadata.repositoryDelivery.decision.report.findings[0].evidence, []);

    // A scan failure must survive the HTTP callback, storage and API readback as its own stage.
    await rm(checkout, { recursive: true, force: true });
    const scanId = await select();
    const scanTask = await wait(scanId, 'awaiting_analysis');
    const scanFailure = (
      await client.query(
        "select runtime_metadata from execution_steps where attempt_id=$1 and role='research' order by ordinal desc limit 1",
        [scanTask.task.currentAttemptId],
      )
    ).rows[0].runtime_metadata.analysisFailure;
    assert.equal(scanFailure.code, 'REPOSITORY_SCAN_FAILED');
    assert.equal(scanFailure.stage, 'repository_scan');
    assert.equal(scanFailure.repository.reason, 'scan_failed');
    assert.equal(scanFailure.repository.turns, 0);
    assert.equal(scanFailure.repository.scanFailure.exitCode, 1);
    const scanList = await api(`/tasks/${scanId}/research-results`);
    const scanReport = await api(`/tasks/${scanId}/research-results/${scanList.items[0].id}`);
    assert.equal(scanReport.materials.length, 0);
    assert.equal(scanReport.toolAttempts[0].errorCode, 'REPOSITORY_SCAN_FAILED');
    const scanWarning = scanReport.warnings.find((w) => w.code === 'ANALYSIS_FAILED');
    assert.match(scanWarning.message, /本轮尚未取得仓库源码，模型分析未开始/);
    assert.doesNotMatch(scanWarning.message, /资料已保存|原文已保存|候选报告/);
    assert.ok(!rejections.length, rejections.map((e) => e.message).join(';'));
  } finally {
    configuration.research.policy.repositoryExecutor = executor;
  }
});

test('从 Content 或 Review 失败步骤继续，保留研究、稿件和执行记录', async () => {
  const checkout = join(directory, 'repository-checkout');
  await mkdir(join(checkout, 'src'), { recursive: true });
  await writeFile(join(checkout, 'src/index.ts'), 'export const meaning = 42;\n');
  const run = promisify(execFile);
  await run('git', ['init', '--quiet', checkout]);
  await run('git', ['-C', checkout, 'add', '.']);
  await run('git', [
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
  try {
    editorialMode = 'failure';
    const id = await select();
    const failedContent = await wait(id, 'failed');
    const attemptId = failedContent.task.currentAttemptId;
    const report = await storedResearch(attemptId);
    assert.equal(failedContent.agentExecution.editorialRetryStage, 'content');
    assert.equal(failedContent.agentExecution.research.actions.retryResearch.allowed, false);
    assert.equal(failedContent.currentContent, null);

    const retry = (detail, key = randomUUID()) =>
      app.inject({
        method: 'POST',
        url: `/api/v1/tasks/${detail.task.id}/attempt-retries`,
        headers: { origin, ...identity, 'idempotency-key': key },
        payload: {
          expectedRevision: detail.task.revision,
          previousAttemptId: detail.task.currentAttemptId,
          restartTerminated: false,
          reason: '从失败步骤继续',
        },
      });
    editorialMode = 'review_failure';
    const key = randomUUID();
    const first = await retry(failedContent, key);
    assert.equal(first.statusCode, 202, first.body);
    assert.equal(first.json().data.task.currentAttemptId, attemptId);
    const replay = await retry(failedContent, key);
    assert.equal(replay.statusCode, 202, replay.body);
    assert.equal(replay.json().meta.replayed, true);
    const failedReview = await wait(id, 'failed');
    assert.equal(failedReview.agentExecution.editorialRetryStage, 'review');
    const draftId = failedReview.currentContent.id;
    assert.equal(editorialContexts.length, 3);
    assert.deepEqual(editorialContexts[1].contentHandoff, editorialContexts[0].contentHandoff);
    assert.equal(editorialContexts[2].content.id, draftId);

    editorialMode = 'pass';
    const resumed = await retry(failedReview);
    assert.equal(resumed.statusCode, 202, resumed.body);
    assert.equal(resumed.json().data.currentContent.id, draftId);
    const ready = await wait(id, 'ready');
    assert.equal(ready.task.currentAttemptId, attemptId);
    assert.equal(ready.currentContent.id, draftId);
    assert.equal(ready.currentReview.status, 'completed');
    assert.equal(editorialContexts.length, 4);
    assert.equal(editorialContexts[3].content.id, draftId);
    assert.deepEqual(await storedResearch(attemptId), report);
    assert.equal(hotCalls, 1);

    const history = await api(`/tasks/${id}/history`);
    assert.equal(history.attempts.length, 1);
    const steps = (
      await client.query(
        `SELECT id, role, status, runtime_metadata->>'resumedFromStepId' AS retried
         FROM execution_steps WHERE attempt_id=$1 AND role IN ('content','review') ORDER BY ordinal`,
        [attemptId],
      )
    ).rows;
    assert.deepEqual(
      steps.map(({ role, status }) => [role, status]),
      [
        ['content', 'failed'],
        ['content', 'completed'],
        ['review', 'failed'],
        ['review', 'completed'],
      ],
    );
    assert.equal(steps[1].retried, steps[0].id);
    assert.equal(steps[3].retried, steps[2].id);
    const cycles = (
      await client.query(
        "SELECT data FROM task_review_cycles WHERE attempt_id=$1 ORDER BY data->>'finishedAt'",
        [attemptId],
      )
    ).rows;
    assert.deepEqual(
      cycles.map(({ data }) => data.status),
      ['failed', 'completed'],
    );
    assert.ok(cycles.every(({ data }) => data.currentVersionId === draftId));

    editorialMode = 'balance_revision';
    const revisionTask = await select();
    const failedRevision = await wait(revisionTask, 'failed');
    assert.equal(failedRevision.currentAttempt.autoRevisionCount, 2);
    assert.equal(failedRevision.currentContent.revisionRound, 1);
    const previousDraftId = failedRevision.currentContent.id;
    editorialMode = 'pass';
    const revisionRetry = await retry(failedRevision);
    assert.equal(revisionRetry.statusCode, 202, revisionRetry.body);
    const revised = await wait(revisionTask, 'ready');
    assert.equal(revised.currentAttempt.autoRevisionCount, 2);
    assert.equal(revised.currentContent.parentVersionId, previousDraftId);
    assert.equal(revised.currentContent.revisionRound, 2);
    assert.deepEqual(
      revised.currentReview.records.map((r) => r.outcome),
      ['changes_required', 'changes_required', 'pass'],
    );
  } finally {
    await rm(checkout, { recursive: true, force: true });
  }
});
