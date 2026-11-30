import {
  FetchVideoInputSchema,
  ExtractAudioInputSchema,
  TranscribeAudioInputSchema,
  RESEARCH_PRODUCTION_MEDIA_TOOLS,
  type ResearchWebCall,
} from '@multi-agent-ops/shared';
import { createFetchVideoService } from '../../tools/fetch-video/service.js';
import { createExtractAudioService } from '../../tools/extract-audio/service.js';
import { createTranscribeAudioService } from '../../tools/transcribe-audio/service.js';
import { readFetchVideoConfig } from '../../tools/fetch-video/config.js';
import { readExtractAudioConfig } from '../../tools/extract-audio/config.js';
import { readTranscribeAudioConfig } from '../../tools/transcribe-audio/config.js';
import { createFetchVideoRegistration } from '../../tools/fetch-video/registration.js';
import { createExtractAudioRegistration } from '../../tools/extract-audio/registration.js';
import { createTranscribeAudioRegistration } from '../../tools/transcribe-audio/registration.js';
import { combineResearchMediaRegistrations } from '../../tools/media-registration.js';
import type { VideoExecution } from '../../tools/fetch-video/types.js';
import type { ResearchWebController } from '../../tools/research-web/controller.js';

export interface ResearchMediaServices {
  video: ReturnType<typeof createFetchVideoService>;
  audio: ReturnType<typeof createExtractAudioService>;
  transcriber: ReturnType<typeof createTranscribeAudioService>;
}
type Result = NonNullable<ResearchWebCall['mediaResult']>;
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`)
      .join(',')}}`;
  return JSON.stringify(value);
};
function payload(value: unknown): unknown {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      throw new Error('媒体工具没有返回有效 JSON。');
    }
  }
  if (Array.isArray(value)) return payload({ content: value });
  if (value && typeof value === 'object') {
    if ('structuredContent' in value && value.structuredContent !== undefined)
      return value.structuredContent;
    if ('status' in value) return value;
    if ('content' in value && Array.isArray(value.content)) {
      const text = value.content
        .filter((v) => v?.type === 'text' && typeof v.text === 'string')
        .map((v) => v.text)
        .join('\n');
      try {
        return JSON.parse(text);
      } catch {
        /* Reject non-JSON, never synthesize media. */
      }
    }
  }
  throw new Error('媒体工具没有返回可核对的完整结果。');
}

/** Native SDK hooks identify calls; only locally captured service results can create materials. */
export function createProductionResearchMedia(options: {
  execution: VideoExecution;
  env: NodeJS.ProcessEnv;
  web: ResearchWebController;
  checkLive(signal: AbortSignal): Promise<void>;
  /** Trusted offline transport seam, never accepted through the service API. */
  services?: ResearchMediaServices;
}) {
  const { web, execution } = options;
  const video =
    options.services?.video ??
    createFetchVideoService({
      execution,
      config: readFetchVideoConfig(options.env),
      resolveSource: (id) => web.resolveSource(id),
      authorize: async ({ signal }) => {
        await options.checkLive(signal);
        return true;
      },
    });
  const audio =
    options.services?.audio ??
    createExtractAudioService({
      execution,
      config: readExtractAudioConfig(options.env),
      videoService: video,
    });
  const transcriber =
    options.services?.transcriber ??
    createTranscribeAudioService({
      execution,
      config: readTranscribeAudioConfig(options.env),
      audioService: audio,
    });
  for (const service of [video, audio, transcriber])
    for (const key of Object.keys(execution) as (keyof VideoExecution)[])
      if (service.execution[key] !== execution[key]) throw new Error('媒体服务执行绑定不一致。');
  const pending = new Map<string, { toolName: string; input: unknown }>();
  const captured = new Map<string, Result[]>();
  const remember = (toolName: string, input: unknown, result: Result) => {
    const key = canonical([toolName, input]);
    captured.set(key, [...(captured.get(key) ?? []), structuredClone(result)]);
    return result;
  };
  const [fetchName, audioName, transcriptName] = RESEARCH_PRODUCTION_MEDIA_TOOLS;
  const registration = combineResearchMediaRegistrations(
    createFetchVideoRegistration({
      ...video,
      fetch: async (input, call = {}) => {
        const result = await video.fetch(input, call);
        remember(fetchName, input, result);
        return result;
      },
    }),
    createExtractAudioRegistration({
      ...audio,
      extract: async (input, call = {}) => {
        const result = await audio.extract(input, call);
        remember(audioName, input, result);
        return result;
      },
    }),
    createTranscribeAudioRegistration({
      ...transcriber,
      transcribe: async (input, call = {}) => {
        const result = await transcriber.transcribe(input, call);
        remember(transcriptName, input, result);
        return result;
      },
    }),
  );
  return {
    registration,
    /** Execute and verify on the host. Only IDs leave this boundary. */
    async run(toolName: string, input: unknown, signal: AbortSignal): Promise<Result> {
      const toolUseId = crypto.randomUUID();
      await this.prepare(toolUseId, toolName, input, signal);
      let result: Result;
      try {
        result =
          toolName === fetchName
            ? await video.fetch(FetchVideoInputSchema.parse(input), { signal })
            : toolName === audioName
              ? await audio.extract(ExtractAudioInputSchema.parse(input), { signal })
              : await transcriber.transcribe(TranscribeAudioInputSchema.parse(input), { signal });
      } catch (error) {
        await this.failure(toolUseId, signal);
        throw error;
      }
      remember(toolName, input, result);
      await this.complete(toolUseId, result, signal);
      return result;
    },
    async prepare(toolUseId: string, toolName: string, input: unknown, signal: AbortSignal) {
      await options.checkLive(signal);
      let sourceId: string | undefined;
      let parsed: unknown;
      if (toolName === fetchName) {
        const value = FetchVideoInputSchema.parse(input);
        parsed = value;
        sourceId = value.sourceId;
      } else if (toolName === audioName) {
        const value = ExtractAudioInputSchema.parse(input);
        parsed = value;
        sourceId = (await video.getAsset(value.videoAssetId, signal))?.result.sourceId;
      } else if (toolName === transcriptName) {
        const value = TranscribeAudioInputSchema.parse(input);
        parsed = value;
        sourceId = (await audio.getAsset(value.audioAssetId, signal))?.result.sourceId;
      } else throw new Error('未开放的媒体工具。');
      if (!sourceId) throw new Error('媒体资源未登记或不属于当前授权。');
      await web.beginMedia({
        toolUseId,
        toolName: toolName as typeof fetchName | typeof audioName | typeof transcriptName,
        sourceId,
        timeoutMs: registration.timeoutMs,
      });
      pending.set(toolUseId, { toolName, input: parsed });
    },
    async complete(toolUseId: string, raw: unknown, signal: AbortSignal) {
      await options.checkLive(signal);
      const call = pending.get(toolUseId);
      if (!call) throw new Error('媒体调用未登记。');
      const value = payload(raw);
      const key = canonical([call.toolName, call.input]);
      const values = captured.get(key) ?? [];
      const index = values.findIndex((r) => canonical(r) === canonical(value));
      if (index < 0) throw new Error('媒体输出与宿主实际执行结果不一致。');
      const result = values[index]!;
      if (result.status === 'succeeded') {
        try {
          const actual =
            'transcriptAssetId' in result
              ? await transcriber.getAsset(result.transcriptAssetId, signal)
              : 'audioAssetId' in result
                ? await audio.getAsset(result.audioAssetId, signal)
                : await video.getAsset(result.videoAssetId, signal);
          if (!actual || canonical(actual.result) !== canonical(result))
            throw new Error('媒体资产完整性或授权校验失败。');
        } catch (error) {
          // The call is already registered as running at the web layer; leaving it there
          // makes every later call fail with WEB_CALLS_PENDING.
          pending.delete(toolUseId);
          await web.completeMedia(toolUseId).catch(() => {});
          throw error;
        }
      }
      values.splice(index, 1);
      const output = await web.completeMedia(toolUseId, result);
      pending.delete(toolUseId);
      return output;
    },
    async failure(toolUseId: string, signal: AbortSignal) {
      await options.checkLive(signal);
      const call = pending.get(toolUseId);
      if (!call) throw new Error('媒体调用未登记。');
      const values = captured.get(canonical([call.toolName, call.input])) ?? [];
      const index = values.findIndex((result) => result.status === 'failed');
      const result = index < 0 ? undefined : values.splice(index, 1)[0];
      const output = await web.completeMedia(toolUseId, result);
      pending.delete(toolUseId);
      return output;
    },
  };
}
export type ResearchMediaHooks = Pick<
  ReturnType<typeof createProductionResearchMedia>,
  'complete' | 'failure'
>;
