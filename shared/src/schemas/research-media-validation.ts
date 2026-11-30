import { RESEARCH_PRODUCTION_MEDIA_TOOLS } from '../research-skills.js';
import type { ResearchContext, ResearchAcceptedResult } from './research.js';
import type { ResearchWebSnapshot } from './research-web.js';

const check: (condition: unknown, code: string) => asserts condition = (condition, code) => {
  if (!condition) throw new Error(`Research 媒体登记校验失败：${code}`);
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Checks trusted provenance and chain consistency, not semantic ASR accuracy. */
export function validateResearchMediaRegistry(
  state: ResearchWebSnapshot,
  context: ResearchContext,
) {
  const [fetch, extract, transcribe] = RESEARCH_PRODUCTION_MEDIA_TOOLS;
  const seeded = [
    ...context.referenceMaterials.materials,
    ...(context.previousResult?.materials ?? []),
  ];
  const seededAsset = (sourceId: string, id: string) =>
    seeded.some((m) => m.sourceId === sourceId && m.assetIds.includes(id));
  for (const tool of RESEARCH_PRODUCTION_MEDIA_TOOLS)
    check(
      state.calls.filter((c) => c.toolName === tool && c.countsTowardLimit).length <=
        context.runtimeContext.limits.maxVideoCalls,
      'MEDIA_QUOTA_EXCEEDED',
    );
  for (const call of state.calls) {
    if (
      !RESEARCH_PRODUCTION_MEDIA_TOOLS.includes(
        call.toolName as typeof fetch | typeof extract | typeof transcribe,
      )
    ) {
      check(call.mediaResult === undefined, 'MEDIA_RESULT_ON_WEB_CALL');
      continue;
    }
    check(
      call.sourceId && state.sources.some((s) => s.source.id === call.sourceId),
      'MEDIA_SOURCE_MISSING',
    );
    const result = call.mediaResult;
    if (!result) {
      check(
        (call.status === 'running' || call.status === 'failed') && !call.materialIds.length,
        'MEDIA_RESULT_MISSING',
      );
      continue;
    }
    check(result.status === call.status, 'MEDIA_STATUS_MISMATCH');
    if (result.status === 'failed') {
      check(result.code === call.errorCode && !call.materialIds.length, 'MEDIA_FAILURE_MISMATCH');
      continue;
    }
    check(
      result.sourceId === call.sourceId && call.countsTowardLimit,
      'MEDIA_RESULT_SOURCE_MISMATCH',
    );
    if (call.toolName === fetch) {
      check('platform' in result && !call.materialIds.length, 'DOWNLOAD_KIND_MISMATCH');
      const host = new URL(state.sources.find((s) => s.source.id === call.sourceId)!.source.url!)
        .hostname;
      const domains =
        result.platform === 'bilibili'
          ? ['bilibili.com', 'b23.tv']
          : ['xiaohongshu.com', 'xhslink.com'];
      check(
        domains.some((d) => host === d || host.endsWith(`.${d}`)),
        'MEDIA_PLATFORM_MISMATCH',
      );
    } else if (call.toolName === extract) {
      check(
        'selectedAudioStreamIndex' in result && !call.materialIds.length,
        'AUDIO_KIND_MISMATCH',
      );
      check(
        seededAsset(result.sourceId, result.videoAssetId) ||
          state.calls.some(
            (c) =>
              c.toolName === fetch &&
              c.sourceId === call.sourceId &&
              c.mediaResult?.status === 'succeeded' &&
              'videoAssetId' in c.mediaResult &&
              c.mediaResult.videoAssetId === result.videoAssetId,
          ),
        'VIDEO_ASSET_NOT_REGISTERED',
      );
    } else {
      check(
        'transcriptAssetId' in result && call.materialIds.length === 1,
        'TRANSCRIPT_KIND_MISMATCH',
      );
      check(
        seededAsset(result.sourceId, result.audioAssetId) ||
          state.calls.some(
            (c) =>
              c.toolName === extract &&
              c.sourceId === call.sourceId &&
              c.mediaResult?.status === 'succeeded' &&
              'selectedAudioStreamIndex' in c.mediaResult &&
              c.mediaResult.audioAssetId === result.audioAssetId &&
              c.mediaResult.videoAssetId === result.videoAssetId &&
              c.mediaResult.durationSeconds === result.durationSeconds &&
              c.mediaResult.sourceTimeOffsetSeconds === result.sourceTimeOffsetSeconds,
          ),
        'AUDIO_ASSET_NOT_REGISTERED',
      );
      check(
        state.materials.some(
          (m) =>
            call.materialIds.includes(m.material.id) &&
            m.material.kind === 'transcript' &&
            m.material.assetIds.includes(result.transcriptAssetId),
        ),
        'TRANSCRIPT_NOT_REGISTERED',
      );
    }
  }
  for (const record of state.materials.filter((m) => m.method === 'local_transcription')) {
    const m = record.material;
    const call = state.calls.find(
      (c) =>
        c.toolUseId === record.toolUseId &&
        c.toolName === transcribe &&
        c.materialIds.includes(m.id),
    );
    const result = call?.mediaResult;
    check(
      result?.status === 'succeeded' && 'transcriptAssetId' in result,
      'TRANSCRIPT_WITHOUT_SERVICE_RESULT',
    );
    check(
      m.kind === 'transcript' &&
        m.sourceId === result.sourceId &&
        m.content === result.text &&
        same(m.assetIds, [result.videoAssetId, result.audioAssetId, result.transcriptAssetId]) &&
        same(
          m.segments,
          result.segments.map((s) => ({
            id: s.id,
            text: s.text,
            startSeconds: s.videoStartSeconds,
            endSeconds: s.videoEndSeconds,
          })),
        ) &&
        same(m.coverage, {
          startSeconds: result.sourceTimeOffsetSeconds,
          endSeconds: result.sourceTimeOffsetSeconds + result.durationSeconds,
        }) &&
        !m.truncated &&
        m.firstHandConfirmation === null &&
        m.framePositions.length === 0 &&
        m.capturedAt === result.transcribedAt,
      'TRANSCRIPT_BODY_OR_TIMELINE_CHANGED',
    );
  }
}

export function validateResearchMediaWarnings(
  state: ResearchWebSnapshot,
  result: ResearchAcceptedResult,
) {
  for (const call of state.calls) {
    const media = call.mediaResult;
    if (media?.status !== 'succeeded' || !('transcriptAssetId' in media)) continue;
    for (const warning of media.warnings)
      check(
        result.warnings.some(
          (w) =>
            w.code === warning.code &&
            w.message === warning.message &&
            w.relatedRefs.some((id) => call.materialIds.includes(id)),
        ),
        'TRANSCRIPTION_WARNING_LOST',
      );
  }
}
