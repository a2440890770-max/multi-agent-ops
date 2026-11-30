import type { ResearchWebSnapshot } from '@multi-agent-ops/shared';

export interface ResearchSourceFollowUp {
  sourceId: string;
  url: string;
  kind: 'text' | 'video';
  status:
    | 'pending_read'
    | 'read'
    | 'read_failed'
    | 'blocked'
    | 'pending_video_skill'
    | 'pending_video'
    | 'video_limit_reached'
    | 'fetch_limit_reached';
  errorCode: string | null;
}

/** A platform host alone does not prove video: Bilibili articles and Douyin notes are text. */
export function isResearchVideoUrl(value: string): boolean {
  const { hostname, pathname } = new URL(value);
  const host = hostname.toLowerCase();
  return (
    ((host === 'bilibili.com' || host.endsWith('.bilibili.com')) &&
      /^\/(?:video\/|bangumi\/play\/)/i.test(pathname)) ||
    ((host === 'douyin.com' ||
      host.endsWith('.douyin.com') ||
      host === 'iesdouyin.com' ||
      host.endsWith('.iesdouyin.com')) &&
      /^\/(?:share\/)?video\//i.test(pathname))
  );
}

/** Account for actual current-round hits, including hits whose source ID existed before search. */
export function planResearchFollowUp(
  state: ResearchWebSnapshot,
  maxFetchCalls: number,
  readable: (url: string) => boolean,
  media = { enabled: false, maxCalls: 0 },
) {
  const ids = new Set(
    state.calls.filter((call) => call.toolName === 'WebSearch').flatMap((call) => call.sourceIds),
  );
  for (const call of state.calls)
    if (call.toolName.startsWith('mcp__research_media__') && call.sourceId) ids.add(call.sourceId);
  for (const entry of state.materials)
    if (
      entry.contentKind === 'mixed' ||
      entry.contentKind === 'video' ||
      entry.material.kind === 'transcript' ||
      (entry.finalUrl !== null && isResearchVideoUrl(entry.finalUrl))
    )
      ids.add(entry.material.sourceId);
  for (const entry of state.sources)
    if (entry.discoveredBy === 'input' && entry.source.url && isResearchVideoUrl(entry.source.url))
      ids.add(entry.source.id);
  const remainingFetchCalls = Math.max(
    0,
    maxFetchCalls -
      state.calls.filter((call) => call.toolName === 'WebFetch' && call.countsTowardLimit).length,
  );
  const sources: ResearchSourceFollowUp[] = [];
  for (const sourceId of ids) {
    const url = state.sources.find((entry) => entry.source.id === sourceId)?.source.url;
    if (!url) continue;
    const materials = state.materials.filter((entry) => entry.material.sourceId === sourceId);
    const video =
      isResearchVideoUrl(url) ||
      state.calls.some(
        (c) => c.sourceId === sourceId && c.toolName.startsWith('mcp__research_media__'),
      ) ||
      materials.some(
        (entry) =>
          entry.contentKind === 'video' ||
          entry.contentKind === 'mixed' ||
          entry.material.kind === 'transcript' ||
          (entry.finalUrl !== null && isResearchVideoUrl(entry.finalUrl)),
      );
    const attempts = state.calls.filter(
      (call) => call.toolName === 'WebFetch' && call.sourceId === sourceId,
    );
    const last = attempts.at(-1);
    const original = materials.some(
      ({ material }) =>
        ['webpage_text', 'pasted_text'].includes(material.kind) &&
        !material.truncated &&
        /\S/.test(material.content ?? ''),
    );
    const item: ResearchSourceFollowUp = {
      sourceId,
      url,
      kind: video ? 'video' : 'text',
      status: 'pending_read',
      errorCode: null,
    };
    let canRead = false;
    try {
      canRead = readable(url);
    } catch {
      // Legacy/user input can contain an inert HTTP or otherwise non-readable URL.
    }
    if (!canRead) {
      item.status = 'blocked';
      item.errorCode = 'SOURCE_NOT_AUTHORIZED';
    } else if (video) {
      const calls = state.calls.filter(
        (c) => c.sourceId === sourceId && c.toolName.startsWith('mcp__research_media__'),
      );
      const transcript = materials.find(
        (m) => m.material.kind === 'transcript' && !m.material.truncated,
      );
      const failed = calls.findLast((c) => c.status === 'failed');
      if (transcript) {
        item.status = /\S/.test(transcript.material.content ?? '') ? 'read' : 'read_failed';
        item.errorCode = item.status === 'read' ? null : 'NO_TEXT_RECOGNIZED';
      } else if (!media.enabled) {
        item.status = 'pending_video_skill';
        item.errorCode = 'VIDEO_TOOLS_DISABLED';
      } else if (/(^|\.)(douyin\.com|iesdouyin\.com)$/.test(new URL(url).hostname)) {
        item.status = 'blocked';
        item.errorCode = 'PLATFORM_NOT_ENABLED';
      } else if (failed) {
        item.status = 'read_failed';
        item.errorCode = failed.errorCode;
      } else {
        const next = !calls.some(
          (c) => c.toolName.endsWith('__fetch_video') && c.status === 'succeeded',
        )
          ? 'mcp__research_media__fetch_video'
          : !calls.some((c) => c.toolName.endsWith('__extract_audio') && c.status === 'succeeded')
            ? 'mcp__research_media__extract_audio'
            : 'mcp__research_media__transcribe_audio';
        const exhausted =
          state.calls.filter((c) => c.toolName === next && c.countsTowardLimit).length >=
          media.maxCalls;
        item.status = exhausted ? 'video_limit_reached' : 'pending_video';
        item.errorCode = exhausted ? 'MEDIA_LIMIT_REACHED' : null;
      }
    } else if (original) item.status = 'read';
    else if (last) {
      item.status = last.status === 'denied' ? 'blocked' : 'read_failed';
      item.errorCode = last.errorCode ?? 'FULL_TEXT_UNAVAILABLE';
    } else if (!remainingFetchCalls) {
      item.status = 'fetch_limit_reached';
      item.errorCode = 'FETCH_LIMIT_REACHED';
    }
    sources.push(item);
  }
  return { remainingFetchCalls, sources };
}
