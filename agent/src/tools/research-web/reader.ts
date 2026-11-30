import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request, type RequestOptions } from 'node:https';
import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import type { IncomingMessage } from 'node:http';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { createHash } from 'node:crypto';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import type { ResearchWebConfig } from '@multi-agent-ops/shared';
import { isPublicVideoAddress } from '../fetch-video/network.js';
import { ResearchWebError } from './config.js';
import { canonicalWebUrl } from './scope.js';

export interface OriginalPage {
  finalUrl: string;
  redirects: string[];
  text: string;
  truncated: boolean;
  responseSha256: string;
  links: readonly string[];
  textOffset?: number;
  nextOffset?: number | null;
  mediaKind: 'text' | 'mixed' | 'video';
}
export type OriginalReader = (
  url: string,
  options: {
    config: ResearchWebConfig;
    signal: AbortSignal;
    allowed: (url: string) => boolean;
    offset?: number;
  },
) => Promise<OriginalPage>;

/** Returns only the text actually extracted, not a model's summary of the HTML. */
export function extractPage(body: string, html: boolean, base: string, limit: number, offset = 0) {
  const links: string[] = [];
  const chunks: string[] = [];
  let hasVideo = false;
  if (html) {
    const document = parse(body);
    const detectVideo = (node: DefaultTreeAdapterTypes.Node): boolean => {
      if ('tagName' in node) {
        if (node.tagName === 'video') return true;
        if (node.tagName === 'meta') {
          const property = node.attrs
            .find((a) => ['property', 'name'].includes(a.name))
            ?.value.toLowerCase();
          const content = node.attrs.find((a) => a.name === 'content')?.value.trim() ?? '';
          if (
            (property === 'og:type' && /^video(?:[./]|$)/i.test(content)) ||
            (['og:video', 'og:video:url', 'og:video:secure_url', 'twitter:player:stream'].includes(
              property ?? '',
            ) &&
              /^https?:\/\//i.test(content))
          )
            return true;
        }
      }
      return 'childNodes' in node && node.childNodes.some(detectVideo);
    };
    hasVideo = detectVideo(document);
    const skip = new Set([
      'head',
      'script',
      'style',
      'noscript',
      'template',
      'iframe',
      'svg',
      'canvas',
      'nav',
      'footer',
      'aside',
      'form',
      'button',
    ]);
    const visit = (node: DefaultTreeAdapterTypes.Node) => {
      if (node.nodeName === '#text') {
        chunks.push((node as DefaultTreeAdapterTypes.TextNode).value);
        return;
      }
      if ('tagName' in node) {
        if (node.tagName === 'video') hasVideo = true;
        if (
          skip.has(node.tagName) ||
          node.attrs.some(
            (a) => a.name === 'hidden' || (a.name === 'aria-hidden' && a.value === 'true'),
          )
        )
          return;
        if (node.tagName === 'a' && links.length < 1000) {
          const href = node.attrs.find((a) => a.name === 'href')?.value;
          if (href)
            try {
              links.push(canonicalWebUrl(new URL(href, base).href));
            } catch {
              /* Unusable links are not source permissions. */
            }
        }
        if (
          ['p', 'div', 'li', 'br', 'section', 'article', 'h1', 'h2', 'h3', 'pre', 'tr'].includes(
            node.tagName,
          )
        )
          chunks.push('\n');
      }
      if ('childNodes' in node) for (const child of node.childNodes) visit(child);
      if (
        'tagName' in node &&
        ['p', 'div', 'li', 'section', 'article', 'pre', 'tr'].includes(node.tagName)
      )
        chunks.push('\n');
    };
    // GitHub repository/file HTML is not article text: isolate the rendered README.
    if (new URL(base).hostname === 'github.com') {
      const findMarkdown = (
        node: DefaultTreeAdapterTypes.Node,
      ): DefaultTreeAdapterTypes.Node | undefined => {
        if (
          'tagName' in node &&
          ['article', 'div'].includes(node.tagName) &&
          node.attrs.some(
            (a) => a.name === 'class' && a.value.split(/\s+/).includes('markdown-body'),
          )
        )
          return node;
        if ('childNodes' in node)
          for (const child of node.childNodes) {
            const found = findMarkdown(child);
            if (found) return found;
          }
        return undefined;
      };
      const readme = findMarkdown(document);
      if (!readme) throw new ResearchWebError('GITHUB_README_NOT_FOUND');
      visit(readme);
    } else visit(document);
  } else chunks.push(body);
  const full = chunks
    .join('')
    .replace(/\r\n?/g, '\n')
    .replace(/[\t\u00a0 ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  // Offsets in material text use UTF-16; avoid ending a retained prefix inside a surrogate pair.
  let start = Math.min(offset, full.length);
  if (start > 0 && /[\uDC00-\uDFFF]/.test(full[start] ?? '')) start--;
  let text = full.slice(start, start + limit);
  if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
  return {
    text,
    truncated: start > 0 || start + text.length < full.length,
    textOffset: start,
    nextOffset: start + text.length < full.length ? start + text.length : null,
    links: [...new Set(links)],
    mediaKind: hasVideo ? (text ? 'mixed' : 'video') : 'text',
  } as const;
}

export interface OriginalReaderDependencies {
  resolve?: (hostname: string) => Promise<string[]>;
  exchange?: (url: URL, address: string, signal: AbortSignal) => Promise<IncomingMessage>;
  openThroughProxy?: (
    url: URL,
    proxy: EgressProxy,
    signal: AbortSignal,
  ) => Promise<IncomingMessage>;
}

/**
 * Transparent-DNS proxies (Clash/Surge fake-ip) answer every A record from 198.18.0.0/15.
 * Such an answer is not a real destination: it means "the egress proxy resolves names",
 * so the address guard cannot judge reachability and the proxy must do the resolution.
 */
export function isSyntheticWebAddress(address: string): boolean {
  const parts = address.split('.').map(Number);
  return parts.length === 4 && parts[0] === 198 && (parts[1] === 18 || parts[1] === 19);
}

export interface EgressProxy {
  host: string;
  port: number;
  authorization?: string;
}

const noProxyMatch = (hostname: string, value: string): boolean => {
  const host = hostname.toLowerCase();
  for (const raw of value.split(',')) {
    const entry = raw.trim().toLowerCase();
    if (!entry) continue;
    if (entry === '*') return true;
    const [name, port] = entry.split(':');
    if (port && Number(port) !== 443 && Number(port) !== 80) continue;
    const suffix = name!.replace(/^\*?\./, '');
    if (host === suffix || host.endsWith(`.${suffix}`)) return true;
  }
  return false;
};

/** Reads the HTTP(S) proxy that this machine actually uses for egress, if any. */
export function readEgressProxy(
  url: URL,
  env: NodeJS.ProcessEnv = process.env,
): EgressProxy | null {
  const explicit = env.AGENT_EGRESS_PROXY?.trim();
  const raw = (
    explicit ||
    (url.protocol === 'https:'
      ? (env.HTTPS_PROXY ?? env.https_proxy)
      : (env.HTTP_PROXY ?? env.http_proxy))
  )?.trim();
  if (!raw) return null;
  if (!explicit && noProxyMatch(url.hostname, (env.NO_PROXY ?? env.no_proxy ?? '').trim()))
    return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:') return null;
  const port = Number(parsed.port || 80);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return {
    host: parsed.hostname,
    port,
    ...(parsed.username
      ? {
          authorization: `Basic ${Buffer.from(
            `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`,
          ).toString('base64')}`,
        }
      : {}),
  };
}

// These fixed public origins can use the explicitly configured proxy's DNS. Other
// hosts, including redirect targets, still need local public-address validation.
function explicitGithubProxy(url: URL, env: NodeJS.ProcessEnv): EgressProxy | null {
  return env.AGENT_EGRESS_PROXY?.trim() &&
    ['github.com', 'raw.githubusercontent.com'].includes(url.hostname)
    ? readEgressProxy(url, env)
    : null;
}

const isIpLiteral = (hostname: string): boolean => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname);

/**
 * Decides how one host may be reached.
 * - `direct`: every resolved address is public, or the name resolves into the fake-ip range
 *   (then a TUN/transparent proxy owns egress and the address carries no reachability meaning).
 * - `proxy`: fake-ip name plus a configured HTTP(S) proxy, so the proxy must resolve it.
 * - `denied`: private/link-local/reserved address, or a fake-ip *literal* (no name to verify).
 */
export type WebAddressVerdict = 'direct' | 'proxy' | 'denied';
export function judgeWebAddress(
  url: URL,
  addresses: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): WebAddressVerdict {
  if (!addresses.length) return 'denied';
  const synthetic =
    !isIpLiteral(url.hostname) && addresses.every((address) => isSyntheticWebAddress(address));
  if (synthetic) return readEgressProxy(url, env) ? 'proxy' : 'direct';
  return addresses.some((address) => !isPublicVideoAddress(address)) ? 'denied' : 'direct';
}

async function connectTunnel(
  proxy: EgressProxy,
  target: URL,
  signal: AbortSignal,
): Promise<Socket> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const socket = netConnect(proxy.port, proxy.host);
    let buffered = '';
    const fail = () => {
      socket.destroy();
      reject(new ResearchWebError(signal.aborted ? 'CANCELLED' : 'NETWORK_ERROR'));
    };
    signal.addEventListener('abort', fail, { once: true });
    socket.once('close', () => {
      signal.removeEventListener('abort', fail);
      reject(new ResearchWebError(signal.aborted ? 'CANCELLED' : 'NETWORK_ERROR'));
    });
    socket.on('error', fail);
    socket.once('connect', () => {
      const authority = `${target.hostname}:443`;
      socket.write(
        `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n` +
          `${proxy.authorization ? `Proxy-Authorization: ${proxy.authorization}\r\n` : ''}\r\n`,
      );
    });
    const onData = (chunk: Buffer) => {
      buffered += chunk.toString('latin1');
      if (buffered.length > 32768) return fail();
      const end = buffered.indexOf('\r\n\r\n');
      if (end < 0) return;
      socket.removeListener('data', onData);
      if (!/^HTTP\/1\.[01] 2\d\d/.test(buffered.slice(0, buffered.indexOf('\r\n')))) return fail();
      const remaining = Buffer.from(buffered.slice(end + 4), 'latin1');
      if (remaining.length) socket.unshift(remaining);
      resolve(socket);
    };
    socket.on('data', onData);
    if (signal.aborted) fail();
  });
}

async function openThroughProxy(
  url: URL,
  proxy: EgressProxy,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  signal.throwIfAborted();
  const headers = {
    Accept: 'text/html,application/xhtml+xml,text/plain,text/markdown',
    'Accept-Encoding': 'gzip, deflate, br',
    'User-Agent': 'MultiAgentOps-Research/1.0',
  };
  if (url.protocol === 'http:')
    return new Promise((resolve, reject) => {
      const req = httpRequest(
        {
          host: proxy.host,
          port: proxy.port,
          method: 'GET',
          path: url.href,
          agent: false,
          signal,
          maxHeaderSize: 32768,
          headers: {
            ...headers,
            Host: url.host,
            ...(proxy.authorization ? { 'Proxy-Authorization': proxy.authorization } : {}),
          },
        },
        resolve,
      );
      req.once('error', () =>
        reject(new ResearchWebError(signal.aborted ? 'CANCELLED' : 'NETWORK_ERROR')),
      );
      req.end();
    });
  const tunnel = await connectTunnel(proxy, url, signal);
  const secure = tlsConnect({ socket: tunnel, servername: url.hostname });
  const abort = () => secure.destroy(new ResearchWebError('CANCELLED'));
  signal.addEventListener('abort', abort, { once: true });
  secure.once('close', () => signal.removeEventListener('abort', abort));
  await new Promise<void>((resolve, reject) => {
    secure.once('secureConnect', resolve);
    secure.once('error', () => {
      secure.destroy();
      reject(new ResearchWebError(signal.aborted ? 'CANCELLED' : 'NETWORK_ERROR'));
    });
    if (signal.aborted) abort();
  });
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        port: 443,
        defaultPort: 443,
        signal,
        maxHeaderSize: 32768,
        headers,
        // Omit agent: false: Node otherwise creates an agent and ignores this tunnel.
        createConnection: () => secure,
      } as RequestOptions,
      (response) => {
        response.once('close', () => secure.destroy());
        resolve(response);
      },
    );
    req.once('error', () => {
      secure.destroy();
      reject(new ResearchWebError(signal.aborted ? 'CANCELLED' : 'NETWORK_ERROR'));
    });
    req.end();
  });
}

export async function assertPublicWebHost(
  value: string,
  env: NodeJS.ProcessEnv = process.env,
  deps: Pick<OriginalReaderDependencies, 'resolve'> = {},
): Promise<void> {
  const url = new URL(canonicalWebUrl(value));
  if (explicitGithubProxy(url, env)) return;
  const addresses = await resolveAddresses(url, deps);
  if (judgeWebAddress(url, addresses, env) === 'denied')
    throw new ResearchWebError('PRIVATE_ADDRESS_DENIED');
}
async function resolveAddresses(url: URL, deps: Pick<OriginalReaderDependencies, 'resolve'>) {
  try {
    return await (deps.resolve?.(url.hostname) ??
      lookup(url.hostname, { all: true, family: 4 }).then((records) =>
        records.map((r) => r.address),
      ));
  } catch {
    throw new ResearchWebError('DNS_LOOKUP_FAILED');
  }
}
async function open(
  url: URL,
  signal: AbortSignal,
  deps: OriginalReaderDependencies,
  env: NodeJS.ProcessEnv,
): Promise<IncomingMessage> {
  signal.throwIfAborted();
  const explicit = explicitGithubProxy(url, env);
  if (explicit) return (deps.openThroughProxy ?? openThroughProxy)(url, explicit, signal);
  const addresses = await resolveAddresses(url, deps);
  signal.throwIfAborted();
  const verdict = judgeWebAddress(url, addresses, env);
  if (verdict === 'denied') throw new ResearchWebError('PRIVATE_ADDRESS_DENIED');
  const proxy = readEgressProxy(url, env);
  if (env.AGENT_EGRESS_PROXY?.trim() && proxy)
    return (deps.openThroughProxy ?? openThroughProxy)(url, proxy, signal);
  const direct = (deps.exchange ?? exchange)(url, addresses[0]!, signal);
  if (verdict !== 'proxy' || !proxy) return direct;
  // Direct egress through a TUN interface works for synthetic (fake-ip) answers; the CONNECT
  // tunnel is the fallback for networks that only expose an HTTP proxy.
  try {
    return await direct;
  } catch (error) {
    if (signal.aborted) throw error;
    return (deps.openThroughProxy ?? openThroughProxy)(url, proxy, signal);
  }
}
async function exchange(url: URL, address: string, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const opts: RequestOptions = {
      method: 'GET',
      agent: false,
      family: 4,
      signal,
      maxHeaderSize: 32768,
      headers: {
        Accept: 'text/html,application/xhtml+xml,text/plain,text/markdown',
        'Accept-Encoding': 'gzip, deflate, br',
        'User-Agent': 'MultiAgentOps-Research/1.0',
      },
      // Pin this validated IPv4 address; TLS still validates the original hostname.
      lookup: (_host, _options, callback) => callback(null, address, 4),
    };
    const req = request(url, opts, resolve);
    req.once('error', () =>
      reject(new ResearchWebError(signal.aborted ? 'CANCELLED' : 'NETWORK_ERROR')),
    );
    req.end();
  });
}
async function readBody(res: IncomingMessage, cap: number, signal: AbortSignal): Promise<Buffer> {
  const encoding = String(res.headers['content-encoding'] ?? 'identity').toLowerCase();
  const decoder =
    encoding === 'gzip'
      ? createGunzip()
      : encoding === 'br'
        ? createBrotliDecompress()
        : encoding === 'deflate'
          ? createInflate()
          : null;
  if (!decoder && encoding !== 'identity') {
    res.destroy();
    throw new ResearchWebError('CONTENT_ENCODING_UNSUPPORTED');
  }
  const stream = decoder ? res.pipe(decoder) : res;
  const abort = () => {
    res.destroy();
    stream.destroy(new ResearchWebError('CANCELLED'));
  };
  const responseError = () => stream.destroy(new ResearchWebError('NETWORK_ERROR'));
  res.on('error', responseError);
  signal.addEventListener('abort', abort, { once: true });
  const parts: Buffer[] = [];
  let bytes = 0;
  try {
    signal.throwIfAborted();
    for await (const chunk of stream) {
      const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += part.length;
      if (bytes > cap) throw new ResearchWebError('RESPONSE_TOO_LARGE');
      parts.push(part);
    }
    if (!res.complete) throw new ResearchWebError('INCOMPLETE_RESPONSE');
    signal.throwIfAborted();
    return Buffer.concat(parts);
  } finally {
    signal.removeEventListener('abort', abort);
    res.removeListener('error', responseError);
    res.destroy();
    stream.destroy();
  }
}

/**
 * Independent verification only: no browser, Cookie or proxy credentials beyond the host's own
 * AGENT_EGRESS_PROXY / HTTP(S)_PROXY, and no automatic retries. Only fixed GitHub origins
 * delegate DNS to an explicit proxy; other hosts retain public-address validation.
 */
export function createOriginalReader(
  deps: OriginalReaderDependencies = {},
  env: NodeJS.ProcessEnv = process.env,
): OriginalReader {
  return async (value, { config, signal, allowed, offset }) => {
    let current = canonicalWebUrl(value);
    const redirects: string[] = [];
    try {
      for (let i = 0; i <= config.maxRedirects; i++) {
        if (!allowed(current)) throw new ResearchWebError('REDIRECT_SCOPE_DENIED');
        const response = await open(new URL(current), signal, deps, env);
        const code = response.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(code)) {
          const location = response.headers.location;
          response.destroy();
          if (!location || i === config.maxRedirects) throw new ResearchWebError('REDIRECT_LIMIT');
          current = canonicalWebUrl(new URL(location, current).href);
          redirects.push(current);
          continue;
        }
        if (code !== 200) {
          response.destroy();
          throw new ResearchWebError(`HTTP_${code}`);
        }
        const contentType = String(response.headers['content-type'] ?? '').toLowerCase();
        if (!/^(text\/(?:html|plain|markdown)|application\/xhtml\+xml)(?:;|$)/.test(contentType)) {
          response.destroy();
          throw new ResearchWebError('CONTENT_TYPE_UNSUPPORTED');
        }
        const charset = /charset\s*=\s*["']?([^;\s"']+)/i.exec(contentType)?.[1] ?? 'utf-8';
        if (!['utf-8', 'utf8', 'us-ascii'].includes(charset)) {
          response.destroy();
          throw new ResearchWebError('CHARSET_UNSUPPORTED');
        }
        const bytes = await readBody(response, config.maxResponseBytes, signal);
        let body: string;
        try {
          body = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch {
          throw new ResearchWebError('TEXT_DECODE_FAILED');
        }
        const extracted = extractPage(
          body,
          /html/.test(contentType),
          current,
          Number.MAX_SAFE_INTEGER,
          offset,
        );
        if (!extracted.text) throw new ResearchWebError('NO_TEXT');
        return {
          finalUrl: current,
          redirects,
          responseSha256: createHash('sha256').update(bytes).digest('hex'),
          ...extracted,
        };
      }
      throw new ResearchWebError('REDIRECT_LIMIT');
    } catch (error) {
      throw error instanceof ResearchWebError
        ? error
        : new ResearchWebError(signal.aborted ? 'CANCELLED' : 'NETWORK_ERROR');
    }
  };
}
export const readOriginalPage = createOriginalReader();
