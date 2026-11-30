import { join } from 'node:path';
import {
  FetchVideoResultSchema,
  ExtractAudioSucceededSchema,
  TranscribeAudioSucceededSchema,
  FetchVideoInputSchema,
  ExtractAudioInputSchema,
  TranscribeAudioInputSchema,
} from '@multi-agent-ops/shared';
import type { ResearchMediaServices } from '../agents/research/media.js';
import type { VideoExecution } from '../tools/fetch-video/types.js';
import { readFetchVideoConfig } from '../tools/fetch-video/config.js';
import { readExtractAudioConfig } from '../tools/extract-audio/config.js';
import { readTranscribeAudioConfig } from '../tools/transcribe-audio/config.js';

/** Offline fixtures keep real schemas and execution/asset ownership checks. */
export function projectMediaFixture(
  execution: VideoExecution,
  options: {
    root: string;
    fail?: (sourceId: string) => boolean;
    onFetch?: (sourceId: string) => void;
    lines?: string[];
    platform?: (sourceId: string) => 'bilibili' | 'xiaohongshu';
  },
): ResearchMediaServices {
  const videos = new Map<string, ReturnType<typeof FetchVideoResultSchema.parse>>();
  const audios = new Map<string, ReturnType<typeof ExtractAudioSucceededSchema.parse>>();
  const transcripts = new Map<string, ReturnType<typeof TranscribeAudioSucceededSchema.parse>>();
  return {
    video: {
      execution,
      config: { ...readFetchVideoConfig({}), mediaRoot: options.root },
      fetch: async (value) => {
        const { sourceId } = FetchVideoInputSchema.parse(value);
        options.onFetch?.(sourceId);
        if (options.fail?.(sourceId))
          return {
            schemaVersion: '1.0',
            status: 'failed',
            sourceId,
            code: 'DOWNLOAD_FAILED',
            message: '离线模拟该视频读取失败。',
            retryable: true,
          };
        const result = FetchVideoResultSchema.parse({
          schemaVersion: '1.0',
          status: 'succeeded',
          sourceId,
          videoAssetId: `video-${sourceId}`,
          platform: options.platform?.(sourceId) ?? 'bilibili',
          durationSeconds: 2,
          sizeBytes: 10,
          width: 720,
          height: 480,
          container: 'mp4',
          hasAudio: true,
          sha256: 'a'.repeat(64),
          fetchedAt: new Date().toISOString(),
          reused: false,
        });
        videos.set(result.status === 'succeeded' ? result.videoAssetId : '', result);
        return result;
      },
      getAsset: async (id) => {
        const result = videos.get(id);
        return result?.status === 'succeeded'
          ? {
              taskId: execution.taskId,
              execution,
              filePath: join(options.root, 'video.mp4'),
              result,
            }
          : null;
      },
    },
    audio: {
      execution,
      config: { ...readExtractAudioConfig({}), mediaRoot: options.root },
      extract: async (value) => {
        const { videoAssetId } = ExtractAudioInputSchema.parse(value);
        const video = videos.get(videoAssetId);
        if (!video || video.status !== 'succeeded') throw new Error('fixture video missing');
        const result = ExtractAudioSucceededSchema.parse({
          schemaVersion: '1.0',
          status: 'succeeded',
          sourceId: video.sourceId,
          videoAssetId,
          audioAssetId: `audio-${video.sourceId}`,
          selectedAudioStreamIndex: 0,
          format: 'wav',
          codec: 'pcm_s16le',
          sampleRateHz: 16000,
          channels: 1,
          durationSeconds: 2,
          sizeBytes: 10,
          sourceTimeOffsetSeconds: 0,
          sha256: 'b'.repeat(64),
          extractedAt: new Date().toISOString(),
          reused: false,
        });
        audios.set(result.audioAssetId, result);
        return result;
      },
      getAsset: async (id) => {
        const result = audios.get(id);
        return result
          ? {
              taskId: execution.taskId,
              execution,
              filePath: join(options.root, 'audio.wav'),
              result,
            }
          : null;
      },
    },
    transcriber: {
      execution,
      config: { ...readTranscribeAudioConfig({}), mediaRoot: options.root },
      transcribe: async (value) => {
        const { audioAssetId } = TranscribeAudioInputSchema.parse(value);
        const audio = audios.get(audioAssetId);
        if (!audio) throw new Error('fixture audio missing');
        const lines = options.lines ?? [
          '提供的视频介绍了项目使用方法。',
          '这是自动语音转写，未经人工核验。',
        ];
        const result = TranscribeAudioSucceededSchema.parse({
          schemaVersion: '1.0',
          status: 'succeeded',
          sourceId: audio.sourceId,
          videoAssetId: audio.videoAssetId,
          audioAssetId,
          transcriptAssetId: `transcript-${audio.sourceId}`,
          engine: 'whisper.cpp',
          engineVersion: '1.9.5',
          modelSha256: 'c'.repeat(64),
          requestedLanguage: 'auto',
          detectedLanguage: 'zh',
          inputScope: 'entire_audio',
          durationSeconds: 2,
          sourceTimeOffsetSeconds: 0,
          text: lines.join('\n'),
          segments: lines.map((text, index) => ({
            id: `segment-${index}`,
            text,
            audioStartSeconds: (index * 2) / lines.length,
            audioEndSeconds: ((index + 1) * 2) / lines.length,
            videoStartSeconds: (index * 2) / lines.length,
            videoEndSeconds: ((index + 1) * 2) / lines.length,
          })),
          empty: false,
          warnings: [
            { code: 'ASR_UNVERIFIED', message: '自动转写未经人工核实。' },
            { code: 'TIMESTAMPS_ESTIMATED', message: '时间定位为估计值。' },
          ],
          transcribedAt: new Date().toISOString(),
          reused: false,
        });
        transcripts.set(result.transcriptAssetId, result);
        return result;
      },
      getAsset: async (id) => {
        const result = transcripts.get(id);
        return result
          ? {
              taskId: execution.taskId,
              execution,
              filePath: join(options.root, 'transcript.json'),
              result,
            }
          : null;
      },
    },
  };
}
