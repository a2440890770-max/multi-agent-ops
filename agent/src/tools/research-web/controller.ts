import {
  REPOSITORY_TOOLS,
  RepositorySnapshotSchema,
  RepositoryLocationSchema,
  type RepositoryAnalysis,
} from '@multi-agent-ops/shared';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  ResearchWebSnapshotSchema,
  ResearchToolAttemptSchema,
  ResearchWebConfigSchema,
  validateResearchContext,
  type ResearchContext,
  type ResearchWebConfig,
  type ResearchWebSnapshot,
  type ResearchWebCall,
  type OfficialSiteGrant,
  type ResearchAcceptedResult,
  RESEARCH_PRODUCTION_MEDIA_TOOLS,
  type TranscribeAudioSucceeded,
  validateResearchMediaRegistry,
  validateResearchMediaWarnings,
} from '@multi-agent-ops/shared';
import { readResearchWebConfig, ResearchWebError } from './config.js';
import { createWebScope, canonicalWebUrl } from './scope.js';
import { createOriginalReader, assertPublicWebHost, type OriginalReader } from './reader.js';
import { planResearchFollowUp } from './follow-up.js';

export interface ResearchWebOptions {
  env?: NodeJS.ProcessEnv;
  mediaEnabled?: boolean;
  onSnapshot?: (snapshot: ResearchWebSnapshot) => Promise<void>;
  config?: ResearchWebConfig;
  officialSites?: OfficialSiteGrant[];
  /** Trusted transport injection for fixed-fixture tests; never model input. */
  readOriginal?: OriginalReader;
  checkPublicAddress?: (url: string) => Promise<void>;
}
export interface WebToolRequest {
  researchContext: ResearchContext;
  toolName: 'WebSearch' | 'WebFetch';
  toolInput: unknown;
  toolUseId: string;
  signal: AbortSignal;
  onTimeout: () => void;
}
type Pending = {
  call: ResearchWebCall;
  input: Record<string, unknown>;
  domains: string[];
  signal: AbortSignal;
  timer: ReturnType<typeof setTimeout>;
  abort: () => void;
  sessionSignal: AbortSignal;
};
const object = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const now = () => new Date().toISOString();

export function createResearchWebController(options: ResearchWebOptions = {}) {
  const env = options.env ?? process.env;
  const config = ResearchWebConfigSchema.parse(options.config ?? readResearchWebConfig(env));
  const checkPublicAddress =
    options.checkPublicAddress ?? ((url: string) => assertPublicWebHost(url, env));
  const readOriginal = options.readOriginal ?? createOriginalReader({}, env);
  let context: ResearchContext | undefined;
  let scope: ReturnType<typeof createWebScope> | undefined;
  let snapshot: ResearchWebSnapshot | undefined;
  let directory: string | undefined;
  let initialization: Promise<void> | undefined;
  let writes = Promise.resolve();
  let closed = false;
  const pending = new Map<string, Pending>();
  const urlIds = new Map<string, string>();
  let searches = 0;
  let fetches = 0;

  const save = () => {
    if (!snapshot || !directory) throw new ResearchWebError('REGISTRY_NOT_BOUND');
    const data = JSON.stringify(ResearchWebSnapshotSchema.parse(snapshot));
    const dest = directory;
    const next = writes.then(async () => {
      const tmp = join(dest, `pending-${randomUUID()}.json`);
      try {
        await writeFile(tmp, data, { flag: 'wx', mode: 0o600 });
        await rename(tmp, join(dest, 'registry.json'));
        await options.onSnapshot?.(JSON.parse(data) as ResearchWebSnapshot);
      } finally {
        await rm(tmp, { force: true });
      }
    });
    // Keep the internal chain settled: a rejected link must not turn every later save into
    // a silent no-op. The caller still receives the rejection through the returned promise.
    writes = next.catch(() => {});
    return next;
  };
  function addSource(
    url: string,
    label: string,
    via: ResearchWebSnapshot['sources'][number]['discoveredBy'],
    parent: string | null,
    toolUseId: string | null,
  ) {
    const normalized = canonicalWebUrl(url);
    const existing = urlIds.get(normalized);
    const nature = scope!.official(normalized)
      ? 'primary'
      : scope!.platform(normalized)
        ? 'third_party'
        : 'unknown';
    const previous = existing ? snapshot!.sources.find((s) => s.source.id === existing) : undefined;
    if (previous && previous.source.nature === nature) return previous;
    const record: ResearchWebSnapshot['sources'][number] = {
      source: {
        id: `source_${randomUUID()}`,
        label: label || normalized,
        url: normalized,
        nature,
        author: null,
        publishedAt: null,
      },
      discoveredBy: via,
      parentSourceId: parent ?? previous?.source.id ?? null,
      toolUseId,
    };
    snapshot!.sources.push(record);
    urlIds.set(normalized, record.source.id);
    return record;
  }
  async function bind(value: ResearchContext) {
    const parsed = validateResearchContext(value);
    if (closed) throw new ResearchWebError('REGISTRY_CLOSED');
    if (context && !same(context, parsed)) throw new ResearchWebError('REGISTRY_SCOPE_MISMATCH');
    if (initialization) return initialization;
    context = parsed;
    scope = createWebScope(parsed, options.officialSites ?? []);
    snapshot = {
      schemaVersion: '1.0',
      execution: parsed.execution,
      authorizationId: parsed.authorization.id,
      selectedProject: parsed.selectedProject,
      policy: {
        version: parsed.runtimeContext.repositoryAnalysis
          ? 'research-repository-v5'
          : options.mediaEnabled
            ? 'research-media-v4'
            : 'research-web-followup-v3',
        config: { ...config },
        officialSites: structuredClone(options.officialSites ?? []),
      },
      sources: [],
      materials: [],
      calls: [],
    };
    initialization = (async () => {
      const base = join(
        config.root,
        sha(parsed.execution.taskId),
        sha(`${parsed.execution.attemptId}:${parsed.authorization.id}`),
      );
      await mkdir(base, { recursive: true, mode: 0o700 });
      directory = await mkdtemp(join(base, 'web-'));
      const seed = (
        r: ResearchAcceptedResult | ResearchContext['referenceMaterials'],
        via: 'input' | 'history',
      ) => {
        for (const s of r.sources) {
          const old = snapshot!.sources.find((item) => item.source.id === s.id);
          if (old && !same(old.source, s)) throw new ResearchWebError('SEED_SOURCE_CONFLICT');
          if (!old)
            snapshot!.sources.push({
              source: structuredClone(s),
              discoveredBy: via,
              parentSourceId: null,
              toolUseId: null,
            });
          if (s.url)
            try {
              urlIds.set(canonicalWebUrl(s.url), s.id);
            } catch {
              /* Unsupported URLs remain inert input clues. */
            }
        }
        for (const m of r.materials) {
          const old = snapshot!.materials.find((item) => item.material.id === m.id);
          if (old && !same(old.material, m)) throw new ResearchWebError('SEED_MATERIAL_CONFLICT');
          if (!old)
            snapshot!.materials.push({
              material: structuredClone(m),
              method: 'provided',
              contentSha256: sha(m.content ?? JSON.stringify(m.assetIds)),
              responseSha256: null,
              finalUrl: null,
              redirects: [],
              toolUseId: null,
              extractionVersion: 'provided-v1',
              textOffset: null,
            });
        }
      };
      if (parsed.previousResult) seed(parsed.previousResult, 'history');
      seed(parsed.referenceMaterials, 'input');
      // A new explicit site grant can classify a formerly unknown clue. Allocate a
      // new source ID so the previous report's source metadata stays immutable.
      for (const entry of [...snapshot!.sources])
        if (entry.source.url)
          try {
            if (scope!.official(entry.source.url) || scope!.platform(entry.source.url))
              addSource(
                entry.source.url,
                entry.source.label,
                entry.discoveredBy,
                entry.parentSourceId,
                null,
              );
          } catch {
            /* An unsupported URL never becomes newly readable. */
          }
      addSource(
        parsed.selectedProject.repositoryUrl,
        parsed.selectedProject.name,
        'project',
        null,
        null,
      );
      await save();
    })();
    return initialization;
  }
  function finish(p: Pending, status: ResearchWebCall['status'], errorCode: string | null) {
    clearTimeout(p.timer);
    p.sessionSignal.removeEventListener('abort', p.abort);
    p.call.status = status;
    p.call.errorCode = errorCode;
    p.call.finishedAt = now();
    pending.delete(p.call.toolUseId);
  }
  async function prepare(request: WebToolRequest) {
    await bind(request.researchContext);
    request.signal.throwIfAborted();
    if (snapshot!.calls.some((c) => c.toolUseId === request.toolUseId))
      throw new ResearchWebError('TOOL_CALL_DUPLICATE');
    const input = object(request.toolInput);
    let updated: Record<string, unknown> = {};
    let domains: string[] = [];
    let site: ResearchWebCall['site'] = null;
    let sourceId: string | null = null;
    let rejection: string | null = null;
    try {
      if (request.toolName === 'WebSearch') {
        const parsed = scope!.search(input);
        updated = parsed.input;
        domains = parsed.domains;
        site = parsed.site;
        if (
          searches >= Math.min(config.maxSearchCalls, context!.runtimeContext.limits.maxSearchCalls)
        )
          throw new ResearchWebError('SEARCH_LIMIT_REACHED');
      } else {
        const parsed = z
          .strictObject({
            url: z.string(),
            prompt: z.string().max(16000),
            offset: z.int().nonnegative().optional(),
          })
          .parse(input);
        const url = canonicalWebUrl(parsed.url);
        sourceId = urlIds.get(url) ?? null;
        if (scope!.githubReadme(url) === false) throw new ResearchWebError('GITHUB_README_ONLY');
        if (!sourceId || !scope!.readable(url)) throw new ResearchWebError('SOURCE_NOT_AUTHORIZED');
        if (fetches >= Math.min(config.maxFetchCalls, context!.runtimeContext.limits.maxFetchCalls))
          throw new ResearchWebError('FETCH_LIMIT_REACHED');
        updated = {
          ...parsed,
          url,
          ...(scope!.githubReadme(url) === true
            ? {
                prompt:
                  '只返回当前仓库根目录 README 的完整正文，保留原文及 README 内的代码示例；不返回导航、文件目录、项目统计，不跟随或读取其他文档、配置、SDK 子目录或实现源码。',
              }
            : {}),
        };
      }
    } catch (error) {
      rejection = error instanceof ResearchWebError ? error.code : 'TOOL_INPUT_INVALID';
    }
    const call: ResearchWebCall = {
      id: `webcall_${randomUUID()}`,
      toolUseId: request.toolUseId,
      toolName: request.toolName,
      query:
        request.toolName === 'WebSearch' && typeof input.query === 'string' ? input.query : null,
      site,
      sourceId,
      status: rejection ? 'denied' : 'running',
      errorCode: rejection,
      startedAt: now(),
      finishedAt: rejection ? now() : null,
      deadlineAt: new Date(Date.now() + config.timeoutMs).toISOString(),
      countsTowardLimit: !rejection,
      sdkNetworkAttempts: 'unobserved',
      sourceIds: [],
      materialIds: [],
    };
    snapshot!.calls.push(call);
    if (rejection) {
      await save();
      return { allowed: false, reason: rejection };
    }
    if (request.toolName === 'WebSearch') searches++;
    else fetches++;
    const local = new AbortController();
    const expire = () => {
      local.abort();
      const p = pending.get(request.toolUseId);
      if (p) {
        finish(p, 'failed', 'TOOL_TIMEOUT');
        void save().catch(() => {});
      }
      request.onTimeout();
    };
    const abort = () => {
      local.abort();
      const p = pending.get(request.toolUseId);
      if (p) {
        finish(p, 'failed', 'CANCELLED');
        void save().catch(() => {});
      }
    };
    const p: Pending = {
      call,
      input: updated,
      domains,
      signal: AbortSignal.any([request.signal, local.signal]),
      timer: setTimeout(expire, config.timeoutMs),
      abort,
      sessionSignal: request.signal,
    };
    pending.set(request.toolUseId, p);
    request.signal.addEventListener('abort', abort, { once: true });
    if (request.signal.aborted) abort();
    await save();
    p.signal.throwIfAborted();
    if (request.toolName === 'WebFetch') {
      try {
        await abortable(checkPublicAddress(String(updated.url)), p.signal);
      } catch (error) {
        if (p.signal.aborted) throw error;
        finish(p, 'denied', error instanceof ResearchWebError ? error.code : 'DNS_LOOKUP_FAILED');
        p.call.countsTowardLimit = false;
        fetches--;
        await save();
        return { allowed: false, reason: p.call.errorCode! };
      }
    }
    return { allowed: true, input: updated };
  }
  function material(
    p: Pending,
    sourceId: string,
    kind: 'webpage_text' | 'search_snippet' | 'sdk_processed',
    text: string,
    truncated: boolean,
    extra: {
      responseSha256?: string;
      finalUrl?: string;
      redirects?: string[];
      textOffset?: number;
      contentKind?: 'text' | 'mixed' | 'video';
    } = {},
  ) {
    p.signal.throwIfAborted();
    const id = `material_${randomUUID()}`;
    const version =
      1 +
      snapshot!.materials
        .filter((m) => m.material.sourceId === sourceId && m.material.kind === kind)
        .reduce((v, m) => Math.max(v, m.material.version), 0);
    const entry: ResearchWebSnapshot['materials'][number] = {
      material: {
        id,
        sourceId,
        version,
        kind,
        content: text,
        assetIds: [],
        segments: [],
        framePositions: [],
        capturedAt: now(),
        truncated,
        coverage: null,
        firstHandConfirmation: null,
      },
      method: kind === 'webpage_text' ? 'independent_body' : kind,
      contentSha256: sha(text),
      responseSha256: extra.responseSha256 ?? null,
      finalUrl: extra.finalUrl ?? null,
      redirects: extra.redirects ?? [],
      toolUseId: p.call.toolUseId,
      extractionVersion: 'parse5-text-v1',
      textOffset: extra.textOffset ?? null,
      ...(extra.contentKind ? { contentKind: extra.contentKind } : {}),
    };
    snapshot!.materials.push(entry);
    p.call.materialIds.push(id);
    return entry.material;
  }
  async function complete(toolUseId: string, raw: unknown, hostOnly = false) {
    const p = pending.get(toolUseId);
    if (!p) throw new ResearchWebError('TOOL_CALL_NOT_ACTIVE');
    p.signal.throwIfAborted();
    const result = object(raw);
    const warnings: { code: string; message: string; relatedRefs: string[] }[] = [];
    if (p.call.toolName === 'WebSearch') {
      if (!Array.isArray(result.results)) return failure(toolUseId, 'SDK_RESULT_INVALID');
      const hits: {
        sourceId: string;
        title: string;
        url: string;
        snippetMaterialId: string | null;
      }[] = [];
      let recognized = result.results.length === 0;
      for (const group of result.results) {
        const entries = object(group).content;
        if (!Array.isArray(entries)) continue;
        recognized = true;
        for (const entry of entries) {
          if (hits.length >= config.maxSearchResults) break;
          const hit = object(entry);
          if (typeof hit.title !== 'string' || typeof hit.url !== 'string') continue;
          try {
            const url = canonicalWebUrl(hit.url);
            const host = new URL(url).hostname;
            if (
              !p.domains.some((d) => host === d || host.endsWith(`.${d}`)) ||
              !(scope!.official(url) || scope!.platform(url))
            )
              continue;
            const source = addSource(url, hit.title, 'search', null, toolUseId);
            if (hits.some((h) => h.sourceId === source.source.id)) continue;
            p.call.sourceIds.push(source.source.id);
            const snippet =
              typeof hit.snippet === 'string'
                ? material(
                    p,
                    source.source.id,
                    'search_snippet',
                    hit.snippet.slice(0, config.maxTextCharacters),
                    hit.snippet.length > config.maxTextCharacters,
                  )
                : null;
            hits.push({
              sourceId: source.source.id,
              title: source.source.label,
              url,
              snippetMaterialId: snippet?.id ?? null,
            });
          } catch (error) {
            if (p.signal.aborted) throw error;
          }
        }
      }
      if (!recognized) return failure(toolUseId, 'SDK_RESULT_INVALID');
      finish(p, hits.length ? 'succeeded' : 'no_results', null);
      await save();
      return {
        status: p.call.status,
        callId: p.call.id,
        hits,
        materials: snapshot!.materials
          .filter((m) => p.call.materialIds.includes(m.material.id))
          .map((m) => m.material),
        followUp: await getFollowUp(),
        notice:
          '搜索结果和摘要仅为线索。文字线索必须继续 WebFetch 获取完整正文；视频等待独立视频 Skill，缺失时标记待解读。不得在仍有可读文字线索和读取额度时直接结束。',
      };
    }
    if (result.code !== 200 || typeof result.result !== 'string' || typeof result.url !== 'string')
      return failure(
        toolUseId,
        typeof result.code === 'number' ? `SDK_HTTP_${result.code}` : 'SDK_RESULT_INVALID',
      );
    let returnedUrl: string;
    try {
      returnedUrl = canonicalWebUrl(result.url);
      if (!scope!.readable(returnedUrl)) throw new ResearchWebError('SDK_FINAL_URL_DENIED');
    } catch {
      return failure(toolUseId, 'SDK_FINAL_URL_DENIED');
    }
    // Keep in-flight results local. Another tool may save the shared package while
    // this independent read is awaiting I/O; only terminal calls may publish materials.
    let page: Awaited<ReturnType<OriginalReader>> | undefined;
    let readFailure: string | undefined;
    try {
      const reading = readOriginal(String(p.input.url), {
        config,
        signal: p.signal,
        allowed: scope!.readable,
        ...(typeof p.input.offset === 'number' ? { offset: p.input.offset } : {}),
      });
      // An injected/broken reader cannot keep the hook alive after a session/tool deadline.
      const candidate = await abortable(reading, p.signal);
      p.signal.throwIfAborted();
      if (
        !scope!.readable(candidate.finalUrl) ||
        candidate.redirects.some((url) => !scope!.readable(url))
      )
        throw new ResearchWebError('REDIRECT_SCOPE_DENIED');
      page = candidate;
    } catch (error) {
      if (p.signal.aborted) throw new ResearchWebError('CANCELLED');
      readFailure = error instanceof ResearchWebError ? error.code : 'ORIGINAL_READ_FAILED';
    }
    p.signal.throwIfAborted();
    if (pending.get(toolUseId) !== p) throw new ResearchWebError('TOOL_CALL_NOT_ACTIVE');
    // Publish materials and the final call state synchronously, without an await
    // between them, so every subsequent package save observes a consistent result.
    const sourceId = p.call.sourceId!;
    p.call.sourceIds.push(sourceId);
    const processed = hostOnly
      ? null
      : material(
          p,
          sourceId,
          'sdk_processed',
          result.result.slice(0, config.maxTextCharacters),
          result.result.length > config.maxTextCharacters,
          { finalUrl: returnedUrl },
        );
    let original: ReturnType<typeof material> | null = null;
    const nextOffset = page?.nextOffset ?? null;
    const contentKind = page?.mediaKind ?? 'unknown';
    if (page) {
      original = material(p, sourceId, 'webpage_text', page.text, page.truncated, {
        responseSha256: page.responseSha256,
        finalUrl: page.finalUrl,
        redirects: page.redirects,
        textOffset: page.textOffset ?? 0,
        contentKind: page.mediaKind,
      });
      for (const link of page.links)
        try {
          addSource(link, link, 'document_link', sourceId, toolUseId);
        } catch {
          /* No permission comes from link text. */
        }
      if (original.truncated)
        warnings.push({
          code: 'TEXT_TRUNCATED',
          message: '正文仅保留已保存部分，不能声称读过全文。',
          relatedRefs: [original.id],
        });
      finish(p, 'succeeded', null);
    } else {
      const code = readFailure!;
      warnings.push({
        code,
        message: '独立原文读取失败；SDK 处理结果仅作线索，不能作为原文证据。',
        relatedRefs: [p.call.id, ...(processed ? [processed.id] : [])],
      });
      finish(p, 'failed', code);
    }
    await save();
    return {
      status: original ? 'succeeded' : 'partial',
      callId: p.call.id,
      sourceId,
      processed,
      original,
      warnings,
      nextOffset,
      contentKind,
      offsetNotice:
        'offset 对独立正文指提取器生成文本的 UTF-16 偏移；SDK 自身的文本位置可能不同。原文证据的位置引用本次 material.content。',
      relatedSources: snapshot!.sources
        .filter((s) => s.parentSourceId === sourceId)
        .slice(0, config.maxSearchResults)
        .map((s) => ({
          source: s.source,
          readable: s.source.url !== null && scope!.readable(s.source.url),
        })),
    };
  }
  async function failure(toolUseId: string, code = 'SDK_TOOL_FAILED') {
    const p = pending.get(toolUseId);
    if (!p) throw new ResearchWebError('TOOL_CALL_NOT_ACTIVE');
    p.signal.throwIfAborted();
    finish(p, 'failed', code);
    await save();
    return {
      status: 'failed',
      callId: p.call.id,
      errorCode: code,
      notice:
        '工具未自动重试。Research 可在本轮剩余额度内决定是否再次调用；新调用独立计时，不能将失败视为取得资料。',
    };
  }
  async function getSnapshot() {
    await initialization;
    await writes;
    if (!snapshot) throw new ResearchWebError('REGISTRY_NOT_BOUND');
    return structuredClone(ResearchWebSnapshotSchema.parse(snapshot));
  }
  async function resolveSource(sourceId: string) {
    const state = await getSnapshot();
    const source = state.sources.find((s) => s.source.id === sourceId)?.source;
    if (!source?.url || !scope!.readable(source.url)) return null;
    return {
      sourceId,
      taskId: state.execution.taskId,
      authorizationId: state.authorizationId,
      url: source.url,
    };
  }
  async function getFollowUp() {
    return planResearchFollowUp(
      await getSnapshot(),
      Math.min(config.maxFetchCalls, context!.runtimeContext.limits.maxFetchCalls),
      scope!.readable,
      {
        enabled: options.mediaEnabled ?? false,
        maxCalls: context!.runtimeContext.limits.maxVideoCalls,
      },
    );
  }
  async function beginMedia(input: {
    toolUseId: string;
    toolName: (typeof RESEARCH_PRODUCTION_MEDIA_TOOLS)[number];
    sourceId: string;
    timeoutMs: number;
  }) {
    const state = await getSnapshot();
    if (closed || state.calls.some((c) => c.toolUseId === input.toolUseId))
      throw new ResearchWebError('TOOL_CALL_DUPLICATE');
    if (!options.mediaEnabled || !(await resolveSource(input.sourceId)))
      throw new ResearchWebError('SOURCE_NOT_AUTHORIZED');
    if (
      state.calls.filter((c) => c.toolName === input.toolName && c.countsTowardLimit).length >=
      context!.runtimeContext.limits.maxVideoCalls
    )
      throw new ResearchWebError('MEDIA_LIMIT_REACHED');
    snapshot!.calls.push({
      id: `mediacall_${randomUUID()}`,
      toolUseId: input.toolUseId,
      toolName: input.toolName,
      query: null,
      site: null,
      sourceId: input.sourceId,
      status: 'running',
      errorCode: null,
      startedAt: now(),
      finishedAt: null,
      deadlineAt: new Date(Date.now() + input.timeoutMs).toISOString(),
      countsTowardLimit: true,
      sdkNetworkAttempts: 'unobserved',
      sourceIds: [input.sourceId],
      materialIds: [],
    });
    await save();
  }
  /** Only the production media adapter calls this with a host-captured service result. */
  async function completeMedia(
    toolUseId: string,
    result?: NonNullable<ResearchWebCall['mediaResult']>,
  ) {
    const call = snapshot?.calls.find((c) => c.toolUseId === toolUseId);
    if (
      !call ||
      call.status !== 'running' ||
      !RESEARCH_PRODUCTION_MEDIA_TOOLS.includes(
        call.toolName as (typeof RESEARCH_PRODUCTION_MEDIA_TOOLS)[number],
      )
    )
      throw new ResearchWebError('TOOL_CALL_NOT_ACTIVE');
    if (result?.status === 'succeeded' && result.sourceId !== call.sourceId)
      throw new ResearchWebError('MEDIA_SOURCE_MISMATCH');
    call.status = result?.status === 'succeeded' ? 'succeeded' : 'failed';
    call.errorCode =
      result?.status === 'failed' ? result.code : result ? null : 'MEDIA_TOOL_FAILED';
    call.finishedAt = now();
    if (result) call.mediaResult = structuredClone(result);
    let original: ResearchWebSnapshot['materials'][number]['material'] | null = null;
    if (result?.status === 'succeeded' && 'transcriptAssetId' in result) {
      const transcript: TranscribeAudioSucceeded = result;
      original =
        snapshot!.materials.find(
          (m) =>
            m.material.sourceId === call.sourceId &&
            m.material.kind === 'transcript' &&
            m.material.assetIds.includes(transcript.transcriptAssetId),
        )?.material ?? null;
      if (!original) {
        original = {
          id: `material_${randomUUID()}`,
          sourceId: call.sourceId!,
          version:
            1 +
            snapshot!.materials
              .filter(
                (m) => m.material.sourceId === call.sourceId && m.material.kind === 'transcript',
              )
              .reduce((max, m) => Math.max(max, m.material.version), 0),
          kind: 'transcript',
          content: transcript.text,
          assetIds: [
            transcript.videoAssetId,
            transcript.audioAssetId,
            transcript.transcriptAssetId,
          ],
          segments: transcript.segments.map((s) => ({
            id: s.id,
            text: s.text,
            startSeconds: s.videoStartSeconds,
            endSeconds: s.videoEndSeconds,
          })),
          framePositions: [],
          capturedAt: transcript.transcribedAt,
          truncated: false,
          coverage: {
            startSeconds: transcript.sourceTimeOffsetSeconds,
            endSeconds: transcript.sourceTimeOffsetSeconds + transcript.durationSeconds,
          },
          firstHandConfirmation: null,
        };
        snapshot!.materials.push({
          material: original,
          method: 'local_transcription',
          contentSha256: sha(transcript.text),
          responseSha256: sha(JSON.stringify(transcript)),
          finalUrl:
            snapshot!.sources.find((s) => s.source.id === call.sourceId)?.source.url ?? null,
          redirects: [],
          toolUseId,
          extractionVersion: `whisper.cpp:${transcript.engineVersion}`,
          textOffset: null,
          contentKind: 'video',
        });
      }
      call.materialIds.push(original.id);
    }
    await save();
    return {
      ...(result ?? { status: 'failed', code: 'MEDIA_TOOL_FAILED' }),
      callId: call.id,
      original,
      materialId: original?.id ?? null,
      followUp: await getFollowUp(),
    };
  }
  async function beginRepository(
    toolName: (typeof REPOSITORY_TOOLS)[number],
    query: string | null,
  ) {
    await getSnapshot();
    if (closed || !context!.runtimeContext.repositoryAnalysis)
      throw new ResearchWebError('REPOSITORY_NOT_AUTHORIZED');
    const toolUseId = randomUUID();
    let sourceId: string | null = null;
    if (toolName === 'RepositoryRead') {
      const captured = snapshot!.repositorySnapshot;
      const range = /^(.+):(\d+)-(\d+)$/.exec(query ?? '');
      const symbol = /^(.+)::[\p{L}\p{N}_$]+$/u.exec(query ?? '');
      if (!captured || (!range && !symbol))
        throw new ResearchWebError('REPOSITORY_SNAPSHOT_REQUIRED');
      const location = RepositoryLocationSchema.parse({
        repositoryUrl: captured.repositoryUrl,
        commit: captured.commit,
        path: range?.[1] ?? symbol?.[1],
        lineStart: range ? Number(range[2]) : 1,
        lineEnd: range ? Number(range[3]) : 1,
      });
      const url = `${captured.repositoryUrl}/blob/${captured.commit}/${location.path.split('/').map(encodeURIComponent).join('/')}`;
      sourceId = addSource(url, location.path, 'document_link', null, toolUseId).source.id;
    }
    snapshot!.calls.push({
      id: `repocall_${randomUUID()}`,
      toolUseId,
      toolName,
      query,
      site: null,
      sourceId,
      status: 'running',
      errorCode: null,
      startedAt: now(),
      finishedAt: null,
      deadlineAt: new Date(Date.now() + context!.runtimeContext.limits.timeoutMs).toISOString(),
      countsTowardLimit: true,
      sdkNetworkAttempts: 'unobserved',
      sourceIds: sourceId ? [sourceId] : [],
      materialIds: [],
    });
    await save();
    return toolUseId;
  }
  async function completeRepository(
    toolUseId: string,
    value: {
      snapshot?: RepositoryAnalysis['snapshot'];
      read?: {
        path: string;
        lineStart: number;
        lineEnd: number;
        content: string;
        resumed?: boolean;
      };
      errorCode?: string;
    },
  ) {
    const call = snapshot?.calls.find((c) => c.toolUseId === toolUseId);
    if (
      !call ||
      call.status !== 'running' ||
      !(REPOSITORY_TOOLS as readonly string[]).includes(call.toolName)
    )
      throw new ResearchWebError('TOOL_CALL_NOT_ACTIVE');
    if (value.snapshot) {
      const captured = RepositorySnapshotSchema.parse(value.snapshot);
      if (captured.repositoryUrl !== context!.selectedProject.repositoryUrl.replace(/\/$/, ''))
        throw new ResearchWebError('REPOSITORY_SCOPE_MISMATCH');
      snapshot!.repositorySnapshot = captured;
    }
    let material: ResearchAcceptedResult['materials'][number] | undefined;
    if (value.read) {
      const captured = snapshot!.repositorySnapshot;
      if (!captured || call.toolName !== 'RepositoryRead')
        throw new ResearchWebError('REPOSITORY_SNAPSHOT_REQUIRED');
      const location = RepositoryLocationSchema.parse({
        path: value.read.path,
        lineStart: value.read.lineStart,
        lineEnd: value.read.lineEnd,
        repositoryUrl: captured.repositoryUrl,
        commit: captured.commit,
      });
      const url = `${captured.repositoryUrl}/blob/${captured.commit}/${location.path.split('/').map(encodeURIComponent).join('/')}`;
      const source = addSource(url, location.path, 'document_link', null, toolUseId);
      if (call.sourceId !== source.source.id)
        throw new ResearchWebError('REPOSITORY_SOURCE_MISMATCH');
      material = {
        id: `material_${randomUUID()}`,
        sourceId: source.source.id,
        version: 1,
        kind: 'repository_file',
        content: value.read.content,
        repositoryLocation: location,
        assetIds: [],
        segments: [],
        framePositions: [],
        capturedAt: now(),
        truncated: false,
        coverage: null,
        firstHandConfirmation: null,
      };
      snapshot!.materials.push({
        material,
        method: 'repository_read',
        contentSha256: sha(value.read.content),
        responseSha256: sha(value.read.content),
        finalUrl: url,
        redirects: [],
        toolUseId,
        extractionVersion: value.read.resumed ? 'repository-resumed-v1' : 'repository-source-v1',
        textOffset: null,
        contentKind: 'text',
      });
      call.materialIds = [material.id];
    }
    call.status = value.errorCode ? 'failed' : 'succeeded';
    call.errorCode = value.errorCode ?? null;
    call.finishedAt = now();
    await save();
    return material;
  }
  async function getRecords() {
    const state = await getSnapshot();
    if (state.calls.some((c) => c.status === 'running'))
      throw new ResearchWebError('WEB_CALLS_PENDING');
    return {
      sources: state.sources.map((s) => s.source),
      materials: state.materials.map((m) => m.material),
      toolAttempts: state.calls
        .filter((c) => c.countsTowardLimit)
        .map((c) =>
          ResearchToolAttemptSchema.parse({
            id: c.id,
            toolUseId: c.toolUseId,
            toolName: c.toolName,
            site: c.site,
            query: c.query,
            sourceId: c.sourceId,
            status: c.status,
            errorCode: c.errorCode,
            startedAt: c.startedAt,
            finishedAt: c.finishedAt,
          }),
        ),
    };
  }
  async function validateResultRecords(result: ResearchAcceptedResult) {
    const state = await getSnapshot();
    validateResearchMediaRegistry(state, context!);
    validateResearchMediaWarnings(state, result);
    if (state.calls.some((c) => c.status === 'running'))
      throw new ResearchWebError('WEB_CALLS_PENDING');
    if (
      result.status === 'completed' &&
      !context!.runtimeContext.sourceMode &&
      (await getFollowUp()).sources.some((source) => source.status !== 'read')
    )
      throw new ResearchWebError('SEARCH_FOLLOW_UP_MISSING');
    if (
      result.status === 'completed' &&
      context!.runtimeContext.requiredSearchSites.some(
        (site) =>
          !state.calls.some(
            (c) => c.toolName === 'WebSearch' && c.site === site && c.countsTowardLimit,
          ),
      )
    )
      throw new ResearchWebError('CURRENT_ROUND_SEARCH_MISSING');
    for (const source of result.sources)
      if (!state.sources.some((s) => same(s.source, source)))
        throw new ResearchWebError('UNREGISTERED_COLLECTION_SOURCE');
    for (const m of result.materials)
      if (!state.materials.some((record) => same(record.material, m)))
        throw new ResearchWebError('UNREGISTERED_COLLECTION_MATERIAL');
    const calls = state.calls.filter((c) => c.countsTowardLimit && c.status !== 'running');
    for (const call of calls) {
      const expected = {
        id: call.id,
        toolUseId: call.toolUseId,
        toolName: call.toolName,
        site: call.site,
        query: call.query,
        sourceId: call.sourceId,
        status: call.status,
        errorCode: call.errorCode,
        startedAt: call.startedAt,
        finishedAt: call.finishedAt,
      };
      if (!result.toolAttempts.some((a) => same(a, expected)))
        throw new ResearchWebError('WEB_ATTEMPT_MISSING');
    }
    for (const call of result.toolAttempts)
      if (!calls.some((c) => c.id === call.id)) throw new ResearchWebError('WEB_ATTEMPT_FORGED');
  }
  async function close() {
    closed = true;
    for (const p of [...pending.values()]) p.abort();
    if (initialization) {
      await initialization;
      await writes;
    }
  }
  return {
    config: { ...config },
    bind,
    /** Direct host README read; no SDK response is fabricated or round-tripped. */
    async readReadme(request: Omit<WebToolRequest, 'toolName'>) {
      if (
        request.toolInput &&
        typeof request.toolInput === 'object' &&
        'url' in request.toolInput &&
        String(request.toolInput.url).replace(/\/$/, '') !==
          request.researchContext.selectedProject.repositoryUrl.replace(/\/$/, '')
      )
        throw new ResearchWebError('README_SCOPE_REQUIRED');
      try {
        const permission = await prepare({ ...request, toolName: 'WebFetch' });
        if (!permission.allowed) return null;
        return await complete(
          request.toolUseId,
          { code: 200, url: (request.toolInput as { url: string }).url, result: '' },
          true,
        );
      } catch (error) {
        request.signal.throwIfAborted();
        const call = (await getSnapshot()).calls.find((c) => c.toolUseId === request.toolUseId);
        if (call?.status === 'failed' && call.errorCode === 'TOOL_TIMEOUT') return null;
        throw error;
      }
    },
    prepare,
    complete,
    failure,
    getSnapshot,
    resolveSource,
    getRecords,
    getFollowUp,
    beginRepository,
    completeRepository,
    beginMedia,
    completeMedia,
    validateResultRecords,
    close,
  };
}
export type ResearchWebController = ReturnType<typeof createResearchWebController>;

async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort: () => void = () => {};
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(new ResearchWebError('CANCELLED'));
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([promise, cancelled]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
