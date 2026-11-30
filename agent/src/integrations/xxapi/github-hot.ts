import { randomUUID } from 'node:crypto';
import https from 'node:https';
import type { IncomingMessage } from 'node:http';
import { gunzipSync, inflateSync, brotliDecompressSync } from 'node:zlib';
import { z } from 'zod';
import { GithubHotAcquisitionSchema, type GithubHotAcquisition } from '@multi-agent-ops/shared';

export const GITHUB_HOT_API_URL = 'https://v2.xxapi.cn/api/githubhot';

export interface GithubHotSnapshot {
  provider: 'xxapi';
  requestUrl: typeof GITHUB_HOT_API_URL;
  /** Local retrieval time, not the provider's ranking date or statistics window. */
  fetchedAt: string;
  /** Preserve the provider response, including the success marker 1. No ranking schema is assumed. */
  data: unknown;
}

export class GithubHotError extends Error {
  constructor(
    readonly code:
      | 'XXAPI_KEY_MISSING'
      | 'XXAPI_CONFIGURATION_INVALID'
      | 'XXAPI_CANCELLED'
      | 'XXAPI_TIMEOUT'
      | 'XXAPI_HTTP_ERROR'
      | 'XXAPI_INVALID_JSON'
      | 'XXAPI_BUSINESS_ERROR'
      | 'XXAPI_BUSINESS_RESPONSE_INVALID'
      | 'XXAPI_REPOSITORY_INVALID'
      | 'XXAPI_DUPLICATE_REPOSITORY'
      | 'XXAPI_NETWORK_ERROR',
    message: string,
    readonly httpStatus: number | null = null,
  ) {
    super(message);
    this.name = 'GithubHotError';
  }
}

/** Preserve provider order. Invalid/duplicate rows fail explicitly; never guess or merge. */
export function parseGithubHot(snapshot: GithubHotSnapshot): GithubHotAcquisition {
  const status = z.object({ code: z.int() }).safeParse(snapshot.data);
  if (status.success && status.data.code !== 200)
    throw new GithubHotError('XXAPI_BUSINESS_ERROR', 'XXAPI 热榜服务返回业务失败，未取得榜单。');
  const envelope = z
    .object({
      code: z.literal(200),
      data: z.array(
        z.object({ title: z.string().trim().min(1), desc: z.string(), url: z.string() }),
      ),
    })
    .safeParse(snapshot.data);
  if (!envelope.success)
    throw new GithubHotError(
      'XXAPI_BUSINESS_RESPONSE_INVALID',
      '热榜业务状态、数组或候选字段无效。',
    );
  const repositories = new Set<string>();
  const items = envelope.data.data.map((item, index) => {
    let url: URL;
    try {
      url = new URL(item.url);
    } catch {
      throw new GithubHotError('XXAPI_REPOSITORY_INVALID', '热榜包含无效仓库链接。');
    }
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'github.com' ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/?$/.test(url.pathname)
    )
      throw new GithubHotError(
        'XXAPI_REPOSITORY_INVALID',
        '热榜包含范围外或无效的 GitHub 仓库链接。',
      );
    const repositoryUrl = `https://github.com${url.pathname.replace(/\/$/, '')}`;
    if (repositories.has(repositoryUrl.toLowerCase()))
      throw new GithubHotError('XXAPI_DUPLICATE_REPOSITORY', '热榜包含重复仓库；未自动合并候选。');
    repositories.add(repositoryUrl.toLowerCase());
    return {
      id: `candidate_${index + 1}`,
      title: item.title,
      description: item.desc,
      repositoryUrl,
    };
  });
  return GithubHotAcquisitionSchema.parse({
    list: {
      id: randomUUID(),
      provider: 'xxapi',
      fetchedAt: snapshot.fetchedAt,
      rankingDescription: '按 XXAPI 返回顺序展示；采集时间不代表榜单更新时间或统计周期。',
      items,
    },
    rawResponse: snapshot.data,
    parserVersion: 'xxapi-github-hot-v1',
  });
}

export interface GithubHotOptions {
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Offline tests inject a transport; production uses the project's native fetch. */
  fetch?: typeof globalThis.fetch;
  /**
   * Skip AGENT_EGRESS_PROXY and use globalThis.fetch directly.
   * Set to true when the target endpoint (v2.xxapi.cn) is reachable without
   * the agent's egress proxy — e.g. it is a domestic API that the proxy blocks.
   */
  bypassProxy?: boolean;
}

/** Native Node transport with a per-request proxy; never changes the host's global fetch. */
async function fetchThroughPinnedProxy(
  proxy: string,
  apiKey: string,
  signal: AbortSignal,
): Promise<{ response: Pick<Response, 'ok' | 'status' | 'json'>; close(): void }> {
  let url: URL;
  try {
    url = new URL(proxy);
  } catch {
    throw new GithubHotError('XXAPI_CONFIGURATION_INVALID', 'XXAPI 出站代理地址无效。');
  }
  if (!['http:', 'https:'].includes(url.protocol))
    throw new GithubHotError('XXAPI_CONFIGURATION_INVALID', 'XXAPI 出站代理必须为 HTTP(S) 地址。');
  const agent = new https.Agent({
    keepAlive: false,
    proxyEnv: { HTTPS_PROXY: proxy, https_proxy: proxy, NO_PROXY: '', no_proxy: '' },
  });
  try {
    const incoming = await new Promise<IncomingMessage>((resolve, reject) => {
      const request = https.request(
        GITHUB_HOT_API_URL,
        {
          agent,
          method: 'GET',
          signal,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            Accept: 'application/json',
            'Accept-Encoding': 'identity',
          },
        },
        resolve,
      );
      request.once('error', reject);
      request.end();
    });
    const status = incoming.statusCode ?? 502;
    return {
      close: () => {
        incoming.destroy();
        agent.destroy();
      },
      response: {
        ok: status >= 200 && status < 300,
        status,
        json: async () => {
          const chunks: Buffer[] = [];
          for await (const chunk of incoming)
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          if (!incoming.complete) throw new Error('Incomplete provider response');
          let bytes = Buffer.concat(chunks);
          const encoding = String(incoming.headers['content-encoding'] ?? 'identity').toLowerCase();
          if (encoding === 'gzip') bytes = gunzipSync(bytes);
          else if (encoding === 'deflate') bytes = inflateSync(bytes);
          else if (encoding === 'br') bytes = brotliDecompressSync(bytes);
          else if (encoding !== 'identity') throw new Error('Unsupported provider encoding');
          return JSON.parse(bytes.toString('utf8')) as unknown;
        },
      },
    };
  } catch (error) {
    agent.destroy();
    throw error;
  }
}

/** One explicit read-only request. No automatic retries, logging, or model invocation. */
export async function fetchGithubHot(options: GithubHotOptions = {}): Promise<GithubHotSnapshot> {
  const env = options.env ?? process.env;
  const apiKey = env.XXAPI_ACCESS_KEY?.trim();
  if (!apiKey) throw new GithubHotError('XXAPI_KEY_MISSING', '缺少 XXAPI_ACCESS_KEY，未发起请求。');
  const timeoutMs = options.timeoutMs ?? 15_000;
  if (/\s/.test(apiKey) || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000)
    throw new GithubHotError('XXAPI_CONFIGURATION_INVALID', 'API Key 或请求超时配置无效。');
  if (options.signal?.aborted)
    throw new GithubHotError('XXAPI_CANCELLED', 'GitHub 热榜请求已取消。');

  const controller = new AbortController();
  let closeTransport: (() => void) | undefined;
  let cancelled: GithubHotError | undefined;
  let rejectStopped: (error: GithubHotError) => void = () => {};
  const stopped = new Promise<never>((_, reject) => {
    rejectStopped = reject;
  });
  const cancel = () => {
    cancelled ??= new GithubHotError('XXAPI_CANCELLED', 'GitHub 热榜请求已取消。');
    controller.abort();
    rejectStopped(cancelled);
  };
  options.signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => {
    cancelled ??= new GithubHotError('XXAPI_TIMEOUT', 'GitHub 热榜请求超时。');
    controller.abort();
    rejectStopped(cancelled);
  }, timeoutMs);
  try {
    const request = async (): Promise<GithubHotSnapshot> => {
      const proxy = env.AGENT_EGRESS_PROXY?.trim();
      let response: Pick<Response, 'ok' | 'status' | 'json'>;
      if (!options.fetch && proxy && !options.bypassProxy) {
        const transport = await fetchThroughPinnedProxy(proxy, apiKey, controller.signal);
        closeTransport = transport.close;
        response = transport.response;
      } else
        response = await (options.fetch ?? globalThis.fetch)(GITHUB_HOT_API_URL, {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
          // The credential is only ever sent to the fixed provider endpoint.
          redirect: 'error',
          cache: 'no-store',
          signal: controller.signal,
        });
      if (controller.signal.aborted) throw cancelled;
      if (!response.ok)
        throw new GithubHotError(
          'XXAPI_HTTP_ERROR',
          `GitHub 热榜接口返回 HTTP ${response.status}。`,
          response.status,
        );
      let data: unknown;
      try {
        data = await response.json();
      } catch {
        throw new GithubHotError('XXAPI_INVALID_JSON', 'GitHub 热榜接口没有返回有效 JSON。');
      }
      if (controller.signal.aborted) throw cancelled;
      return {
        provider: 'xxapi',
        requestUrl: GITHUB_HOT_API_URL,
        fetchedAt: new Date().toISOString(),
        data,
      };
    };
    return await Promise.race([request(), stopped]);
  } catch (error) {
    if (cancelled) throw cancelled;
    if (error instanceof GithubHotError) throw error;
    // Do not propagate provider errors: they can contain request headers or response text.
    throw new GithubHotError('XXAPI_NETWORK_ERROR', 'GitHub 热榜接口请求失败，原始错误已省略。');
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', cancel);
    closeTransport?.();
  }
}
