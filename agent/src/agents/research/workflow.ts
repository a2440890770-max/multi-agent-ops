import {
  analyzeRepository,
  projectRepositoryContentEvidence,
  type RepositoryModel,
} from '../../tools/repository/analysis.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  ResearchAcceptedResultSchema,
  type ProjectAnalysis as SharedProjectAnalysis,
  ReadmeAnalysisSchema,
  LegacyProjectAnalysisSchema,
  projectAnalysisFindings,
  type ProjectAnalysisObservation,
  type ReadmeTechnicalAnalysis,
  AnalysisCheckpointSchema,
  analysisCheckpointIdentity,
  type AnalysisFailure,
  validateResearchContext,
  validateResearchResult,
  validateResearchExtractionResult,
  blockingResearchGaps,
  canRetryResearch,
  gapsForAutomaticContentHandoff,
  hasResearchContentSource,
  isResearchBudgetPaused,
  researchContentClaimIds,
  SupervisorRunResultSchema,
  RESEARCH_PRODUCTION_MEDIA_TOOLS,
  type ResearchContext,
  type ResearchAcceptedResult,
  type ResearchExtractionResult,
  type AgentRunRequest,
  type ResearchExecutionCallback,
  ResearchCollectionOutputSchema,
  type ResearchWebSnapshot,
} from '@multi-agent-ops/shared';
import {
  createResearchWebController,
  type ResearchWebOptions,
} from '../../tools/research-web/controller.js';
import { readResearchWebConfig } from '../../tools/research-web/config.js';
import { type VideoExecution } from '../../tools/fetch-video/types.js';
import { createProductionResearchMedia, type ResearchMediaServices } from './media.js';
import { validateResearchSkillRuntimeContext } from './skills.js';
import { loadResearchProcessingSkills, pendingResearchProcessing } from './processing-skills.js';
import { queryStructured, type ModelRunMetadata } from '../../structured-model.js';
import { analysisFailure, analysisFailureMessages } from './analysis-failure.js';
import type { RunSpanHandle } from '../../observability/run.js';
import { type ResearchIntegration, SupervisorError } from '../supervisor/types.js';
import { RESEARCH_MEDIA_TOOL_NAMES } from '../../tools/names.js';
import {
  createResearchAgentDefinition,
  RESEARCH_DEFINITION_VERSION,
  ResearchConfigurationError,
  type ResearchAgentToolName,
} from './definition.js';
import {
  RESEARCH_PROMPT_VERSION,
  RESEARCH_SOURCE_PROMPT_VERSION,
  buildResearchAnalysisPrompt,
} from './prompt.js';

// Source-plan execution
export type ProjectAnalysis = SharedProjectAnalysis;
export type ResearchWorkflowOptions = {
  request: AgentRunRequest;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  /** Present only when observability is enabled; research results carry its id. */
  trace?: RunSpanHandle | null;
  checkRun(signal: AbortSignal): Promise<void>;
  callback(
    value: ResearchExecutionCallback,
    signal: AbortSignal,
  ): Promise<{ accepted: boolean; execute?: boolean }>;
  webOptions?: Pick<ResearchWebOptions, 'readOriginal' | 'checkPublicAddress'>;
  mediaServices?: ResearchMediaServices | ((execution: VideoExecution) => ResearchMediaServices);
  repositoryModel?: RepositoryModel;
  repositorySessionFactory?: Parameters<typeof analyzeRepository>[0]['sessionFactory'];
  repositoryLocalCheckout?: string;
  analyze?: (
    text: string,
    role: 'research' | 'content',
    signal: AbortSignal,
    kind: 'readme' | 'material',
  ) => Promise<ProjectAnalysis>;
};
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}
const hash = (value: unknown) => createHash('sha256').update(stable(value)).digest('hex');

/** Source acquisition is deterministic. Models can only analyze bounded supplied text. */
export async function runResearchWorkflow(options: ResearchWorkflowOptions) {
  const started = performance.now();
  const { request, env } = options,
    binding = request.research!,
    supervisor = request.context;
  const plan = binding.scope.sourcePlan!,
    inputs = supervisor.researchContext.inputs!;
  const repositoryEnabled = !!plan.repositoryAnalysis;
  // The legacy analyzer is retained only for reading historical reports; Research never loads it.
  const requestedSkills = binding.scope.researchMethod.skills.filter(
    (s) => s.name !== 'github-repository-analyzer',
  );
  const processingSkills = loadResearchProcessingSkills(requestedSkills.map((s) => s.name));
  const loaded = processingSkills.map((s) => ({
    ...s.metadata,
    contentSha256: s.contentSha256,
  }));
  if (
    binding.scope.researchMethod.promptVersion !== RESEARCH_SOURCE_PROMPT_VERSION ||
    JSON.stringify(loaded) !== JSON.stringify(requestedSkills)
  )
    throw new Error('RESEARCH_SKILL_CONTEXT_MISMATCH');
  const skipSourceIds = [
    ...new Set([
      ...plan.skipSourceIds,
      ...(request.acceptedResearchResults
        .at(-1)
        ?.warnings.filter((w) => w.code === 'SOURCE_SKIPPED')
        .flatMap((w) => w.relatedRefs) ?? []),
    ]),
  ];
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(request.limits.timeoutMs)]);
  const previous = request.acceptedResearchResults.at(-1);
  const { extraction: _oldExtraction, ...previousBase } = (previous ??
    {}) as ResearchExtractionResult;
  void _oldExtraction;
  const questions =
    binding.scope.supplementScope?.questions ??
    (repositoryEnabled
      ? [
          {
            id: randomUUID(),
            question: '项目解决什么问题、面向谁，输入和输出是什么？',
            severity: 'core' as const,
            reason: '确定项目定位和主要用途。',
          },
          {
            id: randomUUID(),
            question: '核心工作流程和实际架构如何实现，入口到关键模块的调用关系是什么？',
            severity: 'core' as const,
            reason:
              '选取一条与项目用途直接相关的代表性主路径，验证入口、关键模块与输出的关系；记录未覆盖范围。',
          },
          {
            id: randomUUID(),
            question: '有哪些重要工程取舍、使用边界和未验证的宣传结论？',
            severity: 'noncritical' as const,
            reason: '为内容交接保留条件、风险和未知。',
          },
        ]
      : [
          {
            id: randomUUID(),
            question: '项目是什么、有什么用途，以及提供的资料能支持哪些内容？',
            severity: 'core' as const,
            reason: repositoryEnabled
              ? '以仓库源码证据生成有来源的内容。'
              : '以 README 为基础生成有来源的内容。',
          },
        ]);
  const context: ResearchContext = validateResearchContext({
    schemaVersion: '1.0',
    execution: { ...supervisor.execution, stepId: inputs.stepId },
    authorization: { id: supervisor.researchContext.authorizationId!, mode: inputs.mode },
    selectedProject: supervisor.selectedProject!,
    request: {
      topic: supervisor.selectedProject!.name,
      objective: supervisor.task.originalRequest,
      questions,
      scope: {
        inclusions: [
          repositoryEnabled
            ? '当前仓库 README、目录、依赖、架构文档和相关源码及测试（只读）'
            : '项目根目录 README',
          '用户明确提供的文本或视频',
        ],
        exclusions: ['关键词搜索', '自主寻找其他视频', '视频画面分析'],
      },
      referenceIds: inputs.referenceMaterials.sources.map((s) => s.id),
    },
    contentContext: inputs.contentContext,
    referenceMaterials: inputs.referenceMaterials,
    previousResult: inputs.mode === 'supplement' ? previousBase : null,
    supplementScope: inputs.supplementScope,
    runtimeContext: inputs.runtimeContext,
  });
  const identity = {
    protocolVersion: 1 as const,
    runId: request.runId,
    lease: request.lease,
    execution: supervisor.execution,
    researchExecution: context.execution,
    authorizationId: context.authorization.id,
    dispatchToolUseId: `sources_${randomUUID()}`,
    sdkSessionId: `host_${randomUUID()}`,
  };
  const agentId = `source_preparation_${randomUUID()}`;
  let revision = 0;
  const send = async (value: ResearchExecutionCallback) => {
    await options.checkRun(signal);
    const response = await options.callback(value, signal);
    if (!response.accepted) throw new Error('PROJECT_SOURCE_CALLBACK_REJECTED');
    return response;
  };
  const claim = await send({ ...identity, operation: 'claim', context });
  if (claim.execute !== true) throw new Error('PROJECT_SOURCE_ALREADY_DISPATCHED');
  await send({ ...identity, operation: 'start', agentId });
  const web = createResearchWebController({
    env,
    ...options.webOptions,
    mediaEnabled: plan.mode === 'provided',
    config: { ...readResearchWebConfig(env), ...binding.webConfig },
    onSnapshot: async (snapshot) => {
      await send({
        ...identity,
        operation: 'registry',
        agentId,
        registryRevision: ++revision,
        snapshot,
        snapshotHash: hash(snapshot),
      });
    },
  });
  const usage: NonNullable<ModelRunMetadata['modelUsage']> = [];
  let model = 'host-source-preparation',
    turns = 0;
  let repositoryResearch: Awaited<ReturnType<typeof analyzeRepository>> | undefined;
  let repositoryError: unknown;
  let repositoryMetadata: ModelRunMetadata | undefined;
  try {
    await web.bind(context);
    if (repositoryEnabled) {
      try {
        repositoryResearch = await analyzeRepository({
          context,
          web,
          env,
          signal,
          checkRun: options.checkRun,
          maxTurns: request.limits.maxTurns,
          maxReportAttempts: request.limits.maxOutputAttempts,
          maxTotalTokens: request.maxTotalTokens,
          ...(binding.repositoryCheckpoint
            ? { resumeCheckpoint: binding.repositoryCheckpoint }
            : {}),
          ...(binding.repositoryTarget ? { resumeTarget: binding.repositoryTarget } : {}),
          persistCheckpoint: async (checkpoint) => {
            await send({ ...identity, operation: 'repository_checkpoint', agentId, checkpoint });
          },
          ...(options.repositoryModel ? { model: options.repositoryModel } : {}),
          ...(options.repositorySessionFactory
            ? { sessionFactory: options.repositorySessionFactory }
            : {}),
          ...(options.repositoryLocalCheckout
            ? { localCheckout: options.repositoryLocalCheckout }
            : {}),
          onMetadata: (metadata) => {
            repositoryMetadata = metadata;
            usage.push(...(metadata.modelUsage ?? []));
            model = metadata.model;
            turns += metadata.turns ?? 0;
          },
        });
      } catch (error) {
        signal.throwIfAborted();
        repositoryError = error;
      }
    }
    let records = await web.getRecords();
    const repo = context.selectedProject.repositoryUrl.replace(/\/$/, '');
    const manualId =
      plan.readmeSourceId ??
      previous?.warnings.find((w) => w.code === 'MANUAL_README')?.relatedRefs[0];
    const isReadme = (m: ResearchAcceptedResult['materials'][number]) =>
      (m.sourceId === manualId && m.kind === 'pasted_text') ||
      (m.kind === 'webpage_text' &&
        records.sources.some(
          (s) =>
            s.id === m.sourceId &&
            s.nature === 'primary' &&
            (s.url?.replace(/\/$/, '') === repo ||
              (s.url && new URL(s.url).pathname.startsWith(new URL(repo).pathname + '/'))),
        ));
    if (
      !repositoryEnabled &&
      !records.materials.some((m) => isReadme(m) && m.content?.trim() && !m.truncated)
    ) {
      await web.readReadme({
        researchContext: context,
        toolInput: { url: repo, prompt: '读取根目录 README 全文。' },
        toolUseId: randomUUID(),
        signal,
        onTimeout: () => {},
      });
      records = await web.getRecords();
    }
    const readme = records.materials.find(
      (m) =>
        (repositoryEnabled ? m.kind === 'repository_file' : isReadme(m)) &&
        m.content?.trim() &&
        !m.truncated,
    );
    const failures: { sourceId: string; code: string }[] = [];
    if (readme && plan.mode === 'provided') {
      const provided = [
        ...context.referenceMaterials.sources,
        ...(context.previousResult?.sources ?? []),
      ].filter(
        (s, i, all) =>
          all.findIndex((v) => v.id === s.id) === i &&
          s.nature === 'user_provided' &&
          s.url &&
          ['bilibili.com', 'b23.tv', 'xiaohongshu.com', 'xhslink.com'].some(
            (h) => new URL(s.url!).hostname === h || new URL(s.url!).hostname.endsWith('.' + h),
          ),
      );
      const media = provided.length
        ? createProductionResearchMedia({
            execution: { ...context.execution, authorizationId: context.authorization.id },
            env,
            web,
            checkLive: options.checkRun,
            ...(options.mediaServices
              ? {
                  services:
                    typeof options.mediaServices === 'function'
                      ? options.mediaServices({
                          ...context.execution,
                          authorizationId: context.authorization.id,
                        })
                      : options.mediaServices,
                }
              : {}),
          })
        : undefined;
      for (const source of provided) {
        if (
          skipSourceIds.includes(source.id) ||
          records.materials.some(
            (m) => m.sourceId === source.id && m.kind === 'transcript' && m.content?.trim(),
          )
        )
          continue;
        try {
          const video = await media!.run(
            RESEARCH_PRODUCTION_MEDIA_TOOLS[0],
            { sourceId: source.id },
            signal,
          );
          if (video.status !== 'succeeded' || !('videoAssetId' in video)) {
            failures.push({
              sourceId: source.id,
              code: video.status === 'failed' ? video.code : 'VIDEO_FAILED',
            });
            continue;
          }
          const audio = await media!.run(
            RESEARCH_PRODUCTION_MEDIA_TOOLS[1],
            { videoAssetId: video.videoAssetId },
            signal,
          );
          if (audio.status !== 'succeeded' || !('audioAssetId' in audio)) {
            failures.push({
              sourceId: source.id,
              code: audio.status === 'failed' ? audio.code : 'AUDIO_FAILED',
            });
            continue;
          }
          const transcript = await media!.run(
            RESEARCH_PRODUCTION_MEDIA_TOOLS[2],
            { audioAssetId: audio.audioAssetId },
            signal,
          );
          if (transcript.status === 'failed')
            failures.push({ sourceId: source.id, code: transcript.code });
          else if ('empty' in transcript && transcript.empty)
            failures.push({ sourceId: source.id, code: 'NO_TEXT_RECOGNIZED' });
        } catch {
          signal.throwIfAborted();
          // Transport/limit failure is isolated to this source; callback/ownership failures still stop via checkRun/send.
          await options.checkRun(signal);
          failures.push({ sourceId: source.id, code: 'MATERIAL_PROCESSING_FAILED' });
        }
        records = await web.getRecords();
      }
      records = await web.getRecords();
    }
    const snapshot = await web.getSnapshot();
    const warnings: ResearchAcceptedResult['warnings'] = records.toolAttempts
      .filter((a) => a.status === 'failed')
      .map((a) => ({
        code: a.errorCode ?? 'TOOL_FAILED',
        message: '资料获取失败，成功材料已保留。',
        relatedRefs: [a.id],
      }));
    if (manualId)
      warnings.push({
        code: 'MANUAL_README',
        message: 'README 由用户手动提供，未经外部独立核验。',
        relatedRefs: [manualId],
      });
    if (!readme)
      warnings.push({
        code: repositoryEnabled ? 'REPOSITORY_REQUIRED' : 'README_REQUIRED',
        message: repositoryEnabled
          ? '未取得可用于分析的仓库源码，请重试仓库读取。'
          : '未取得完整 README。请重试或手动粘贴 README 后继续。',
        relatedRefs: [],
      });
    for (const sourceId of skipSourceIds)
      if (records.sources.some((s) => s.id === sourceId))
        warnings.push({
          code: 'SOURCE_SKIPPED',
          message: '已按用户选择跳过该资料。',
          relatedRefs: [sourceId],
        });
    for (const failure of failures)
      warnings.push({
        code: 'SUPPLIED_MATERIAL_FAILED',
        message: `${records.sources.find((s) => s.id === failure.sourceId)?.label ?? '补充资料'}：处理未成功（${failure.code}），可以重试或跳过。`,
        relatedRefs: [failure.sourceId],
      });
    for (const call of snapshot.calls)
      if (call.mediaResult?.status === 'succeeded' && 'transcriptAssetId' in call.mediaResult)
        for (const warning of call.mediaResult.warnings)
          warnings.push({
            ...warning,
            relatedRefs: call.materialIds.length ? call.materialIds : [call.id],
          });
    // Preserve mandatory ASR warnings for reused transcripts too.
    for (const w of previous?.warnings ?? [])
      if (
        [
          'ASR_UNVERIFIED',
          'TIMESTAMPS_ESTIMATED',
          'NO_TEXT_RECOGNIZED',
          'TIMESTAMP_BOUNDARY_ADJUSTED',
        ].includes(w.code)
      )
        warnings.push(w);
    let result: ResearchAcceptedResult | ResearchExtractionResult =
      ResearchAcceptedResultSchema.parse({
        schemaVersion: '2.0',
        id: randomUUID(),
        version: (previous?.version ?? 0) + 1,
        parentResultId: previous?.id ?? null,
        execution: context.execution,
        authorizationId: context.authorization.id,
        selectedProject: context.selectedProject,
        status:
          readme &&
          failures.length === 0 &&
          !records.toolAttempts.some((a) => a.status === 'failed') &&
          !records.materials.some(
            (m) =>
              m.truncated ||
              (['webpage_text', 'pasted_text', 'transcript', 'subtitles'].includes(m.kind) &&
                !m.content?.trim()),
          )
            ? 'completed'
            : 'partial',
        request: context.request,
        ...records,
        warnings,
        metadata: {
          promptVersion: binding.scope.researchMethod.promptVersion,
          toolPolicyVersion: context.runtimeContext.toolPolicyVersion,
          configVersion: context.runtimeContext.configVersion,
          skills: context.runtimeContext.skills.map(({ name, version }) => ({ name, version })),
          traceId: options.trace?.traceId ?? null,
          parentToolUseId: identity.dispatchToolUseId,
          durationMs: Math.round(performance.now() - started),
          ...(options.trace
            ? { trace: { id: options.trace.traceId, url: options.trace.traceUrl } }
            : {}),
        },
      });
    validateResearchResult(result, context);
    let blocked = !readme || (failures.length > 0 && !plan.continueWithAvailable);
    let analysisFailed = false;
    if ((!blocked && readme) || repositoryError || (repositoryResearch && !failures.length)) {
      let stage: AnalysisFailure['stage'] | 'checkpoint' = 'model';
      let materialId: string | null = null,
        chunkIndex: number | null = null;
      let completedChunks = 0,
        totalChunks = 0;
      let lastMetadata: ModelRunMetadata | undefined = repositoryMetadata;
      try {
        if (repositoryError) throw repositoryError;
        const converted = repositoryResearch
          ? projectRepositoryContentEvidence(
              repositoryResearch,
              result.materials,
              result.sources,
              questions,
            )
          : undefined;
        const skills = processingSkills;
        const claims: ResearchExtractionResult['extraction']['claims'] = converted?.claims ?? [],
          evidence: ResearchExtractionResult['extraction']['evidence'] = converted?.evidence ?? [],
          summaries: string[] = [];
        const technicalChunks: ReadmeTechnicalAnalysis['chunks'] = [];
        const originals = result.materials.filter(
          (m) =>
            (!repositoryEnabled && m.id === readme?.id) ||
            m.sourceId === manualId ||
            (plan.mode === 'provided' &&
              result.sources.some((s) => s.id === m.sourceId && s.nature === 'user_provided') &&
              !skipSourceIds.includes(m.sourceId) &&
              ['pasted_text', 'transcript'].includes(m.kind)),
        );
        totalChunks = originals.reduce((count, m) => {
          const text =
            m.kind === 'transcript' ? m.segments.map((s) => s.text).join('\n') : (m.content ?? '');
          return count + Math.ceil(text.length / 11000);
        }, 0);
        let globalChunk = 0;
        const cache = new Map((binding.analysisCheckpoints ?? []).map((c) => [c.key, c]));
        for (const material of originals) {
          const source = result.sources.find((s) => s.id === material.sourceId)!;
          const text =
            material.kind === 'transcript'
              ? material.segments.map((s) => s.text).join('\n')
              : (material.content ?? '');
          // Every byte remains in the saved package. Only bounded chunks enter model context.
          for (let offset = 0; offset < text.length; offset += 11_000) {
            const chunk = text.slice(offset, offset + 12_000);
            if (!chunk.trim()) continue;
            stage = 'model';
            lastMetadata = undefined;
            materialId = material.id;
            chunkIndex = globalChunk++;
            const role: 'research' | 'content' = plan.mode === 'provided' ? 'research' : 'content';
            const isReadmeMaterial =
              material.sourceId === manualId || (!repositoryEnabled && material.id === readme?.id);
            const schema = isReadmeMaterial ? ReadmeAnalysisSchema : LegacyProjectAnalysisSchema;
            const applicableSkills = isReadmeMaterial ? [] : skills;
            await options.checkRun(signal);
            const prompt = buildResearchAnalysisPrompt({
              kind: isReadmeMaterial ? 'readme' : 'material',
              task: supervisor.task.originalRequest,
              project: context.selectedProject.name,
              source: { label: source.label, nature: source.nature },
              skillInstructions: applicableSkills.map((s) => s.instructions),
              material: chunk,
            });
            const sha = (text: string) => createHash('sha256').update(text).digest('hex');
            const fields = {
              materialId: material.id,
              materialHash: sha(text),
              chunkHash: sha(chunk),
              promptHash: sha(
                `${isReadmeMaterial ? 'project-readme-analysis-v2' : 'project-material-analysis-v1'}\n${prompt}`,
              ),
              startOffset: offset,
              endOffset: offset + chunk.length,
              role,
              model: env.OPENCODE_GO_MODEL?.trim() || 'deepseek-v4.1-flash',
            };
            const key = sha(analysisCheckpointIdentity(fields));
            const cached = cache.get(key);
            const analyzed = schema.parse(
              cached?.analysis ??
                (await (options.analyze
                  ? options.analyze(chunk, role, signal, isReadmeMaterial ? 'readme' : 'material')
                  : queryStructured(prompt, schema, {
                      role: 'primary',
                      maxOutputTokens: isReadmeMaterial ? 16384 : 8192,
                      env,
                      signal,
                      timeoutMs: Math.min(180_000, request.limits.timeoutMs),
                      onMetadata: (metadata) => {
                        lastMetadata = metadata;
                        usage.push(...(metadata.modelUsage ?? []));
                        model = metadata.model;
                        turns += metadata.turns ?? 0;
                      },
                    }).then((response) => response.data))),
            ) as ProjectAnalysis;
            stage = 'quote_validation';
            const findings = projectAnalysisFindings(analyzed);
            if (!findings.length) throw new Error('PROJECT_ANALYSIS_EMPTY');
            if (findings.some((o) => !chunk.includes(o.quote)))
              throw new Error('PROJECT_ANALYSIS_QUOTE_INVALID');
            stage = 'checkpoint';
            await send({
              ...identity,
              operation: 'analysis_checkpoint',
              agentId,
              checkpoint: AnalysisCheckpointSchema.parse({ ...fields, key, analysis: analyzed }),
            });
            completedChunks++;
            stage = 'quote_validation';
            summaries.push(analyzed.summary);
            const claimIds = new Map<ProjectAnalysisObservation, string>();
            for (const observation of findings) {
              const local = chunk.indexOf(observation.quote);
              if (local < 0) throw new Error('PROJECT_ANALYSIS_QUOTE_INVALID');
              const start = offset + local,
                end = start + observation.quote.length;
              let locator: ResearchExtractionResult['extraction']['evidence'][number]['locator'];
              if (material.kind === 'transcript') {
                let cursor = 0;
                const matched = material.segments.filter((segment) => {
                  const segmentStart = cursor;
                  cursor += segment.text.length + 1;
                  return segmentStart < end && cursor - 1 > start;
                });
                if (!matched.length) throw new Error('PROJECT_TRANSCRIPT_QUOTE_INVALID');
                locator = {
                  kind: 'video',
                  startSeconds: matched[0]!.startSeconds,
                  endSeconds: matched.at(-1)!.endSeconds,
                };
              } else locator = { kind: 'text', startOffset: start, endOffset: end };
              const evidenceId = randomUUID();
              evidence.push({
                id: evidenceId,
                sourceId: source.id,
                materialId: material.id,
                excerpt: observation.quote,
                directness: 'direct',
                locator,
              });
              const unverified =
                source.nature === 'user_provided' && !material.firstHandConfirmation;
              const kind =
                observation.kind === 'fact' && (unverified || source.nature !== 'primary')
                  ? 'third_party_opinion'
                  : observation.kind;
              const claimId = randomUUID();
              claimIds.set(observation, claimId);
              claims.push({
                id: claimId,
                kind,
                statement: observation.statement,
                attribution: kind === 'third_party_opinion' ? source.label : null,
                evidenceIds: [evidenceId],
                refutingEvidenceIds: [],
                premiseClaimIds: [],
                questionIds: questions.map((q) => q.id),
                limitations: [
                  ...observation.limitations,
                  ...(kind === 'third_party_opinion' ? ['仅反映该来源的表述'] : []),
                  ...(kind === 'inference' ? ['基于已提供材料推断'] : []),
                  ...(source.nature === 'user_provided' ? ['用户提供，未经外部独立核验'] : []),
                ],
              });
            }
            if ('schemaVersion' in analyzed) {
              const ref = (finding: ProjectAnalysisObservation) => claimIds.get(finding)!;
              technicalChunks.push({
                materialId: material.id,
                startOffset: offset,
                endOffset: offset + chunk.length,
                summary: analyzed.summary,
                overview: {
                  purpose: analyzed.overview.purpose ? ref(analyzed.overview.purpose) : null,
                  targetUsers: analyzed.overview.targetUsers
                    ? ref(analyzed.overview.targetUsers)
                    : null,
                  inputs: analyzed.overview.inputs ? ref(analyzed.overview.inputs) : null,
                  outputs: analyzed.overview.outputs ? ref(analyzed.overview.outputs) : null,
                },
                workflow: analyzed.workflow.map(ref),
                mechanisms: analyzed.mechanisms.map(ref),
                tradeoffs: analyzed.tradeoffs.map(ref),
                useCases: analyzed.useCases.map(ref),
                observations: analyzed.observations.map(ref),
                unknowns: analyzed.unknowns,
              });
            }
          }
        }
        if (converted) {
          const handoff = converted.analysis.contentHandoff;
          for (const c of claims.filter((c) => !converted.analysis.findingClaimIds.includes(c.id)))
            handoff.keyTakeaways.push({ text: c.statement, claimIds: [c.id] });
        }
        if (!claims.length && !converted?.gaps.length) throw new Error('PROJECT_ANALYSIS_EMPTY');
        const sectionId = randomUUID();
        const sectionGaps = claims.length ? [] : (converted?.gaps ?? []);
        for (const gap of sectionGaps) gap.sectionIds.push(sectionId);
        stage = 'result_validation';
        result = validateResearchExtractionResult({
          ...result,
          extraction: {
            schemaVersion: '1.0',
            status: converted?.gaps.length ? 'partial' : 'completed',
            summary: [
              converted?.analysis.summary.one_liner,
              converted?.analysis.summary.purpose,
              ...summaries,
            ]
              .filter(Boolean)
              .join('\n'),
            ...(converted ? { repositoryAnalysis: converted.analysis } : {}),
            ...(technicalChunks.length
              ? {
                  technicalAnalysis: { schemaVersion: '2.0', chunks: technicalChunks },
                }
              : {}),
            questions:
              converted?.questions ??
              questions.map((q) => ({
                ...q,
                origin: 'supervisor',
                status: 'answered',
                claimIds: claims.map((c) => c.id),
                gapIds: [],
              })),
            claims,
            evidence,
            sections: [
              {
                id: sectionId,
                title: '项目资料分析',
                requirementRef: 'task.originalRequest',
                status: claims.length ? 'supported' : 'insufficient_evidence',
                claimIds: claims.map((c) => c.id),
                gapIds: sectionGaps.map((gap) => gap.id),
              },
            ],
            gaps: converted?.gaps ?? [],
            conflicts: [],
            suggestedAngles: [],
            warnings,
            changes: [],
          },
        });
      } catch (error) {
        signal.throwIfAborted();
        await options.checkRun(signal);
        if (stage === 'checkpoint') throw error;
        const failure = analysisFailure(
          error,
          { stage, materialId, chunkIndex, completedChunks, totalChunks },
          lastMetadata,
        );
        await send({ ...identity, operation: 'analysis_failure', agentId, failure });
        analysisFailed = true;
        blocked = true;
        result = {
          ...result,
          warnings: [
            ...result.warnings,
            {
              code: 'ANALYSIS_FAILED',
              message:
                failure.repository?.reason === 'scan_failed'
                  ? `仓库扫描失败：${failure.repository.message}（${failure.repository.scanFailure?.code ?? failure.code}）。本轮尚未取得仓库源码，模型分析未开始；已保存诊断，请修复访问环境后重试分析，无需补充资料。`
                  : failure.repository
                    ? `原文已保存，${analysisFailureMessages[failure.code]}：${failure.repository.message}（${failure.repository.issues[0]?.path ?? failure.code}）。候选报告和诊断已保存，可重试分析。`
                    : repositoryEnabled
                      ? `资料已保存，${failure.code === 'ANALYSIS_CALL_FAILED' && failure.sdkResultSubtype ? '模型执行未完成' : analysisFailureMessages[failure.code]}（${failure.code}${failure.sdkResultSubtype && failure.sdkResultSubtype !== 'success' ? ' / ' + failure.sdkResultSubtype : ''}${failure.apiStatus ? ' / HTTP ' + failure.apiStatus : ''}）。已保存仓库分析诊断，请重试分析，无需补充资料。`
                      : `原文已保存，${analysisFailureMessages[failure.code]}（${failure.code}${failure.sdkResultSubtype && failure.sdkResultSubtype !== 'success' ? ' / ' + failure.sdkResultSubtype : ''}${failure.apiStatus ? ' / HTTP ' + failure.apiStatus : ''}）。已保留 ${completedChunks}/${totalChunks} 段分析，请重试分析，无需补充资料。`,
              relatedRefs: [],
            },
          ],
        };
      }
    }
    result = {
      ...result,
      metadata: { ...result.metadata, durationMs: Math.round(performance.now() - started) },
    };
    await web.validateResultRecords(result);
    await send({
      ...identity,
      operation: 'result',
      agentId,
      result,
      snapshot: await web.getSnapshot(),
      ...(repositoryResearch?.delivery ? { repositoryDelivery: repositoryResearch.delivery } : {}),
    });
    const analyzed = 'extraction' in result ? result : null;
    const extraction = analyzed?.extraction;
    const automaticGaps = analyzed ? gapsForAutomaticContentHandoff(analyzed, supervisor) : [];
    const usableClaimIds = analyzed ? researchContentClaimIds(analyzed) : [];
    const coreGaps = blockingResearchGaps(extraction?.gaps ?? [], supervisor.acceptedGapIds);
    const insufficientEvidence =
      analyzed && (!hasResearchContentSource(analyzed) || !usableClaimIds.length);
    blocked ||= !!insufficientEvidence || (coreGaps.length > 0 && automaticGaps.length === 0);
    const budgetPaused = extraction && !automaticGaps.length && isResearchBudgetPaused(extraction);
    const retryResearch =
      blocked &&
      extraction &&
      !automaticGaps.length &&
      canRetryResearch(extraction, supervisor.acceptedGapIds);
    const common = {
      summary: budgetPaused
        ? '本轮仓库取证额度已用尽，部分报告与核心缺口已保留；需重新授权才能继续取证。'
        : retryResearch
          ? '仍有可通过继续读取仓库补齐的核心问题，等待重试研究。'
          : blocked
            ? !readme
              ? repositoryEnabled
                ? '仓库读取或分析未完成。'
                : '等待完整 README。'
              : analysisFailed
                ? '资料已保存，等待重试分析。'
                : '缺少可用于正文的主要证据，或补充资料尚未完成，成功材料已保存。'
            : automaticGaps.length
              ? '研究资料已保存，剩余缺口自动交由内容生成阶段补充。'
              : '资料已准备并分析，进入内容生成。',
      basisRefs: [result.id],
      defaultsUsed: [],
      warnings: [],
    };
    return SupervisorRunResultSchema.parse({
      output: analysisFailed
        ? { ...common, decision: 'analysis_failed', researchResultId: result.id }
        : budgetPaused
          ? {
              ...common,
              decision: 'research_paused',
              reasonCode: 'RESEARCH_BUDGET_EXHAUSTED',
              researchResultId: result.id,
            }
          : retryResearch
            ? { ...common, decision: 'retry_research', researchResultId: result.id }
            : blocked
              ? {
                  ...common,
                  decision: 'needs_materials',
                  researchResultId: result.id,
                  blockingGaps:
                    coreGaps.length && !automaticGaps.length
                      ? coreGaps.map((g) => ({
                          researchGapId: g.id,
                          impact: g.impact,
                          requestedMaterial: g.requestedMaterial,
                        }))
                      : [
                          {
                            researchGapId: !readme
                              ? 'readme-required'
                              : analysisFailed
                                ? 'analysis-failed'
                                : 'supplied-material-failed',
                            impact: common.summary,
                            requestedMaterial: !readme
                              ? repositoryEnabled
                                ? '重试仓库读取和分析。'
                                : '重试获取或手动粘贴 README。'
                              : '重试失败项、跳过失败项，或仅使用 README。',
                          },
                        ],
                }
              : {
                  ...common,
                  decision: 'ready_for_content',
                  researchResultId: result.id,
                  contentBrief: {
                    topic: context.selectedProject.name,
                    objective: supervisor.task.originalRequest,
                    constraints: [
                      ...supervisor.accountContext.prohibitions,
                      '仅使用资料支持的内容；区分来源观点和项目事实。',
                      ...(repositoryResearch
                        ? [
                            '保留 verified、claimed、inferred 状态；源码静态验证不代表运行测试或性能实测。',
                            ...repositoryResearch.report.content_handoff.do_not_claim,
                            ...repositoryResearch.report.limitations,
                          ]
                        : []),
                      ...('extraction' in result &&
                      (result as ResearchExtractionResult).extraction.technicalAnalysis
                        ? [
                            '依据 README 技术分类解释核心工作过程和具体用途，不只罗列功能名称；必要解释写入正文。分块流程不能直接拼成完整调用链，unknowns 不作为项目事实。',
                          ]
                        : []),
                    ],
                    usableClaimIds,
                    exclusions: extraction!.gaps.map((g) => ({
                      researchGapId: g.id,
                      omittedClaim: g.claim,
                      reason: g.impact,
                    })),
                  },
                },
      researchResults: [...request.acceptedResearchResults, result],
      metadata: {
        model,
        sessionId: identity.sdkSessionId,
        promptVersion: supervisor.runtimePolicy.promptVersion,
        toolPolicyVersion: supervisor.runtimePolicy.toolPolicyVersion,
        researchVersion: binding.scope.researchMethod.promptVersion,
        configVersion: supervisor.runtimePolicy.configVersion,
        inputSnapshotId: supervisor.execution.inputSnapshotId,
        durationMs: Math.round(performance.now() - started),
        outputAttempts: blocked ? 0 : 1,
        researchDispatched:
          (repositoryEnabled || plan.mode === 'provided') &&
          ('extraction' in result || analysisFailed),
        observationErrors: 0,
        turns,
        sdkEstimatedCostUsd: null,
        modelUsage: usage,
      },
    });
  } finally {
    await web.close();
  }
}

// SDK authorization and result acceptance
export interface ResearchIntegrationOptions {
  tools: ResearchAgentToolName[];
  maxTurns: number;
  mediaTools?: ResearchIntegration['mediaTools'];
  mediaHooks?: ResearchIntegration['mediaHooks'];
  webTools?: ResearchIntegration['webTools'];
  claimAuthorization: ResearchIntegration['claimAuthorization'];
  authorizeTool: ResearchIntegration['authorizeTool'];
  acceptResult: ResearchIntegration['acceptResult'];
  startAgent?: ResearchIntegration['startAgent'];
  validateOutput?: ResearchIntegration['validateOutput'];
  /** Called only after every factory-level check; production persists here. */
  commitResult?: (
    result: import('@multi-agent-ops/shared').ResearchAcceptedResult,
    signal: AbortSignal,
  ) => Promise<void>;
}

/** Supplies the real definition; storage, live permissions and source truth stay host-owned. */
export function createResearchIntegration(
  options: ResearchIntegrationOptions,
): ResearchIntegration {
  const definition = createResearchAgentDefinition({
    tools: options.tools,
    maxTurns: options.maxTurns,
  });
  if (
    typeof options.claimAuthorization !== 'function' ||
    typeof options.authorizeTool !== 'function' ||
    typeof options.acceptResult !== 'function'
  )
    throw new ResearchConfigurationError(
      'RESEARCH_ADAPTER_REQUIRED',
      'Research 接入必须提供真实授权、逐次工具权限及结果登记适配器。',
    );
  const requested = definition.tools.filter((tool) => tool.startsWith('mcp__'));
  const registered = options.mediaTools?.toolNames ?? [];
  if (
    requested.length !== registered.length ||
    new Set(registered).size !== registered.length ||
    registered.some(
      (tool) => !RESEARCH_MEDIA_TOOL_NAMES.includes(tool) || !requested.includes(tool),
    ) ||
    Boolean(requested.length) !== Boolean(options.mediaTools) ||
    (options.mediaTools && typeof options.mediaTools.createServer !== 'function')
  )
    throw new ResearchConfigurationError(
      'RESEARCH_MEDIA_CONFIGURATION_INVALID',
      'Research 媒体工具必须与实际 SDK 注册逐项一致。',
    );

  return {
    version: RESEARCH_DEFINITION_VERSION,
    definition,
    validateRuntimeContext: validateResearchSkillRuntimeContext,
    ...(options.mediaTools ? { mediaTools: options.mediaTools } : {}),
    ...(options.mediaHooks ? { mediaHooks: options.mediaHooks } : {}),
    ...(options.webTools ? { webTools: options.webTools } : {}),
    claimAuthorization: async (request) => {
      validateResearchSkillRuntimeContext(request.researchContext.runtimeContext);
      await options.webTools?.bind(request.researchContext);
      await options.claimAuthorization(request);
    },
    authorizeTool: (request) => options.authorizeTool(request),
    ...(options.startAgent ? { startAgent: options.startAgent } : {}),
    ...(options.validateOutput ? { validateOutput: options.validateOutput } : {}),
    acceptResult: async (request) => {
      validateResearchSkillRuntimeContext(request.researchContext.runtimeContext);
      // The adapter obtains sources/materials/attempts from real records and persists the
      // accepted envelope. Validation here never treats model text as a source registry.
      const result = validateResearchResult(
        await options.acceptResult(request),
        request.researchContext,
      );
      await options.webTools?.validateResultRecords(result);
      if (result.metadata.promptVersion !== RESEARCH_PROMPT_VERSION)
        throw new ResearchConfigurationError(
          'RESEARCH_PROMPT_VERSION_MISMATCH',
          'Research 结果记录的 Prompt 版本与实际定义不一致。',
        );
      await options.commitResult?.(result, request.signal);
      return result;
    },
  };
}

// SDK collection adapter
const rawText = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'content' in value && Array.isArray(value.content))
    return value.content
      .map((part: unknown) =>
        part && typeof part === 'object' && 'text' in part && typeof part.text === 'string'
          ? part.text
          : '',
      )
      .join('\n');
  throw new SupervisorError('RESEARCH_OUTPUT_INVALID', '正文资料清单不是完整文本。');
};
function parseCollection(value: unknown) {
  let text = rawText(value).trim();
  if (text.startsWith('```json\n') && text.endsWith('\n```')) text = text.slice(8, -4);
  else if (text.startsWith('```\n') && text.endsWith('\n```')) text = text.slice(4, -4);
  try {
    return ResearchCollectionOutputSchema.parse(JSON.parse(text));
  } catch {
    throw new SupervisorError('RESEARCH_OUTPUT_INVALID', '正文资料清单 JSON 或结构未通过校验。');
  }
}

/** Native child execution only; format correction uses SubagentStop in the same SDK tree. */
export function createProductionResearch(options: {
  request: AgentRunRequest;
  env: NodeJS.ProcessEnv;
  callback: (
    value: ResearchExecutionCallback,
    signal: AbortSignal,
  ) => Promise<{ accepted: boolean; replayed?: boolean; execute?: boolean }>;
  checkRun: (signal: AbortSignal) => Promise<void>;
  webOptions?: Pick<ResearchWebOptions, 'readOriginal' | 'checkPublicAddress'>;
  mediaServices?: ResearchMediaServices;
}) {
  const { request } = options;
  const binding = request.research;
  if (
    !binding ||
    !request.context.selectedProject ||
    !request.context.researchContext.inputs ||
    request.context.researchContext.authorizationId === null
  )
    throw new SupervisorError('RESEARCH_NOT_CONFIGURED', '研究宿主上下文不完整。');
  const expected = binding.scope.researchMethod;
  const loaded = loadResearchProcessingSkills(expected.skills.map((s) => s.name)).map((s) => ({
    ...s.metadata,
    contentSha256: s.contentSha256,
  }));
  if (
    expected.promptVersion !== RESEARCH_PROMPT_VERSION ||
    JSON.stringify(expected.skills) !== JSON.stringify(loaded)
  )
    throw new SupervisorError(
      'RESEARCH_SKILL_CONTEXT_MISMATCH',
      '研究 Skill 或 Prompt 与冻结授权不一致。',
    );
  let context: ResearchContext | undefined,
    sdkSessionId = '',
    dispatchToolUseId = '',
    agentId = '';
  let snapshot: ResearchWebSnapshot | undefined,
    registryRevision = 0,
    committed = false;
  let checkedCollection: ReturnType<typeof parseCollection> | undefined;
  let claimTime = performance.now();
  const resultId = randomUUID();
  const identity = () => {
    if (!context || !sdkSessionId || !dispatchToolUseId)
      throw new SupervisorError('RESEARCH_IDENTITY_INVALID', '研究分派身份尚未建立。');
    return {
      protocolVersion: 1 as const,
      runId: request.runId,
      lease: request.lease,
      execution: request.context.execution,
      researchExecution: context.execution,
      authorizationId: context.authorization.id,
      dispatchToolUseId,
      sdkSessionId,
    };
  };
  const sendRegistry = async (state: ResearchWebSnapshot, signal: AbortSignal) => {
    if (!agentId || committed) return;
    const response = await options.callback(
      {
        ...identity(),
        operation: 'registry',
        agentId,
        registryRevision: ++registryRevision,
        snapshot: state,
        snapshotHash: hash(state),
      },
      signal,
    );
    if (!response.accepted)
      throw new SupervisorError('RESEARCH_REGISTRY_REJECTED', '网页登记未能保存，研究停止。');
  };
  let activeSignal: AbortSignal | undefined;
  const mediaEnabled = expected.limits.maxVideoCalls > 0;
  const tools = [
    'WebSearch',
    'WebFetch',
    ...(mediaEnabled ? RESEARCH_PRODUCTION_MEDIA_TOOLS : []),
  ] as const;
  if (JSON.stringify(binding.scope.tools) !== JSON.stringify(tools))
    throw new SupervisorError('RESEARCH_TOOL_SCOPE_MISMATCH', '生产工具集合与冻结授权不一致。');
  const web = createResearchWebController({
    env: options.env,
    ...options.webOptions,
    mediaEnabled,
    config: { ...readResearchWebConfig(options.env), ...binding.webConfig },
    officialSites: binding.scope.sources.officialSites.map((site) => ({
      ...site,
      approvedBy: 'user_confirmation' as const,
      approvalRef: request.context.researchContext.authorizationId!,
    })),
    onSnapshot: async (value) => {
      snapshot = value;
      if (activeSignal) await sendRegistry(value, activeSignal);
    },
  });
  const media = mediaEnabled
    ? createProductionResearchMedia({
        execution: {
          ...request.context.execution,
          stepId: request.context.researchContext.inputs.stepId,
          authorizationId: request.context.researchContext.authorizationId,
        },
        env: options.env,
        web,
        ...(options.mediaServices ? { services: options.mediaServices } : {}),
        checkLive: async (signal) => {
          signal.throwIfAborted();
          if (!context || !agentId || committed)
            throw new SupervisorError('RESEARCH_MEDIA_NOT_ACTIVE', '当前研究会话未激活或已结束。');
          await options.checkRun(signal);
        },
      })
    : undefined;
  const candidate = async (
    researchContext: ResearchContext,
    output: unknown,
  ): Promise<{
    result: ResearchAcceptedResult;
    collection: ReturnType<typeof parseCollection>;
  }> => {
    const records = await web.getRecords();
    const followUp = await web.getFollowUp();
    const unread = followUp.sources.filter((source) =>
      ['pending_read', 'pending_video'].includes(source.status),
    );
    if (unread.length)
      throw new SupervisorError(
        'RESEARCH_FOLLOW_UP_REQUIRED',
        `仍有 ${unread.length} 条资料线索未处理。文字继续 WebFetch（剩余 ${followUp.remainingFetchCalls} 次），视频按 Skill 使用下载、提取音频、转写三个工具：${JSON.stringify(unread.map(({ sourceId, url, kind }) => ({ sourceId, url, kind })))}`,
      );
    const manifest = parseCollection(output);
    if (
      new Set(manifest.materialIds).size !== manifest.materialIds.length ||
      manifest.materialIds.some((id) => !records.materials.some((m) => m.id === id))
    )
      throw new SupervisorError('RESEARCH_OUTPUT_INVALID', '正文资料清单引用了未登记材料。');
    // The child only signals completion. Rebuild the canonical manifest from this
    // bound registry, including real history in supplement mode, instead of relying
    // on the model to transcribe IDs. Supplied unknown/duplicate IDs still fail above.
    const collection = ResearchCollectionOutputSchema.parse({
      schemaVersion: '2.0',
      materialIds: records.materials.map((material) => material.id),
    });
    const warnings = records.toolAttempts
      .filter((a) => a.status === 'failed')
      .map((a) => ({
        code: a.errorCode ?? 'TOOL_FAILED',
        message: '资料获取失败。',
        relatedRefs: [a.id],
      }));
    const originals = records.materials.filter((m) =>
      ['webpage_text', 'pasted_text', 'subtitles', 'transcript', 'frames'].includes(m.kind),
    );
    for (const m of originals.filter((m) => m.truncated))
      warnings.push({
        code: 'TEXT_TRUNCATED',
        message: '未取得完整正文，返回实际取得的原文，不视为全文。',
        relatedRefs: [m.id],
      });
    for (const warning of researchContext.previousResult?.warnings ?? []) {
      if (
        ![
          'ASR_UNVERIFIED',
          'TIMESTAMPS_ESTIMATED',
          'NO_TEXT_RECOGNIZED',
          'TIMESTAMP_BOUNDARY_ADJUSTED',
        ].includes(warning.code)
      )
        continue;
      const relatedRefs = warning.relatedRefs.filter((id) =>
        records.materials.some((m) => m.id === id),
      );
      if (relatedRefs.length) warnings.push({ ...warning, relatedRefs });
    }
    for (const call of (await web.getSnapshot()).calls) {
      const result = call.mediaResult;
      if (result?.status === 'succeeded' && 'transcriptAssetId' in result)
        for (const warning of result.warnings)
          warnings.push({
            ...warning,
            relatedRefs: call.materialIds.length ? call.materialIds : [call.id],
          });
    }
    for (const source of followUp.sources.filter((source) => source.status !== 'read'))
      warnings.push({
        ...(source.status === 'pending_video_skill'
          ? {
              ...pendingResearchProcessing('video'),
              code: source.errorCode ?? 'VIDEO_TOOLS_DISABLED',
            }
          : {
              code: source.errorCode ?? 'SOURCE_NOT_READ',
              message: ['fetch_limit_reached', 'video_limit_reached'].includes(source.status)
                ? '本轮读取额度已用完，该搜索线索尚未取得正文。'
                : '该搜索线索未取得完整正文，保留实际读取失败或权限限制。',
            }),
        relatedRefs: [source.sourceId],
      });
    const complete =
      originals.length > 0 &&
      originals.every(
        (m) =>
          !m.truncated &&
          ((m.content !== null && /\S/.test(m.content)) ||
            m.segments.length > 0 ||
            m.framePositions.length > 0),
      ) &&
      !records.toolAttempts.some((a) => a.status === 'failed') &&
      followUp.sources.every((source) => source.status === 'read') &&
      researchContext.runtimeContext.requiredSearchSites.every((site) =>
        records.toolAttempts.some((a) => a.toolName === 'WebSearch' && a.site === site),
      );
    const result = ResearchAcceptedResultSchema.parse({
      id: resultId,
      version: (researchContext.previousResult?.version ?? 0) + 1,
      parentResultId: researchContext.previousResult?.id ?? null,
      execution: researchContext.execution,
      authorizationId: researchContext.authorization.id,
      selectedProject: researchContext.selectedProject,
      schemaVersion: '2.0',
      status: complete ? 'completed' : 'partial',
      request: researchContext.request,
      warnings,
      ...records,
      metadata: {
        promptVersion: RESEARCH_PROMPT_VERSION,
        toolPolicyVersion: expected.toolPolicyVersion,
        configVersion: expected.configVersion,
        skills: expected.skills.map(({ name, version }) => ({ name, version })),
        traceId: null,
        parentToolUseId: dispatchToolUseId,
        durationMs: Math.max(0, Math.round(performance.now() - claimTime)),
      },
    });
    validateResearchResult(result, researchContext);
    await web.validateResultRecords(result);
    return { result, collection };
  };
  return createResearchIntegration({
    tools: [...tools],
    ...(media ? { mediaTools: media.registration, mediaHooks: media } : {}),
    maxTurns: request.limits.maxTurns,
    webTools: web,
    claimAuthorization: async (input) => {
      context = input.researchContext;
      activeSignal = input.signal;
      sdkSessionId = input.sdkSessionId ?? '';
      dispatchToolUseId = input.toolUseId;
      claimTime = performance.now();
      const response = await options.callback(
        { ...identity(), operation: 'claim', context },
        input.signal,
      );
      if (!response.accepted || response.execute !== true || response.replayed)
        throw new SupervisorError(
          'RESEARCH_ALREADY_DISPATCHED',
          '授权无法首次准入；未重新分派研究。',
        );
    },
    startAgent: async (input) => {
      if (input.sdkSessionId !== sdkSessionId || input.toolUseId !== dispatchToolUseId)
        throw new SupervisorError('RESEARCH_IDENTITY_INVALID', '子 Agent 不属于本次会话。');
      const response = await options.callback(
        { ...identity(), operation: 'start', agentId: input.agentId },
        input.signal,
      );
      if (!response.accepted)
        throw new SupervisorError('RESEARCH_IDENTITY_INVALID', '子 Agent 登记被拒绝。');
      agentId = input.agentId;
      if (snapshot) await sendRegistry(snapshot, input.signal);
    },
    authorizeTool: async (input) => {
      if (
        input.agentId !== agentId ||
        committed ||
        !(tools as readonly string[]).includes(input.toolName)
      )
        return false;
      await options.checkRun(input.signal);
      if (media && input.toolName.startsWith('mcp__research_media__'))
        await media.prepare(input.toolUseId, input.toolName, input.toolInput, input.signal);
      return true;
    },
    validateOutput: async (input) => {
      const checked = await candidate(input.researchContext, input.output);
      checkedCollection = checked.collection;
    },
    acceptResult: async (input) =>
      (
        await candidate(
          input.researchContext,
          checkedCollection ? JSON.stringify(checkedCollection) : input.rawResult,
        )
      ).result,
    commitResult: async (result, signal) => {
      const finalSnapshot = await web.getSnapshot();
      const response = await options.callback(
        { ...identity(), operation: 'result', agentId, result, snapshot: finalSnapshot },
        signal,
      );
      if (!response.accepted)
        throw new SupervisorError('RESEARCH_RESULT_REJECTED', '正文资料未能通过后端校验提交。');
      committed = true;
    },
  });
}
