import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { propagateAttributes, startObservation } from '@langfuse/tracing';
import { readObservabilityConfig } from './config.js';
import { createObservability, type ObservabilityHandle } from './provider.js';

type CapturedRequest = {
  path: string;
  headers: IncomingMessage['headers'];
  body: string;
};

type FakeReceiver = {
  port: number;
  waitForRequest(): Promise<CapturedRequest>;
  close(): Promise<void>;
};

/** 本地假 OTLP 接收器：不联网，只验证「客户端确实按 Langfuse 协议发了」。 */
async function startReceiver(): Promise<FakeReceiver> {
  const requests: CapturedRequest[] = [];
  const events = new EventEmitter();
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      let body = Buffer.concat(chunks);
      if (request.headers['content-encoding'] === 'gzip') body = gunzipSync(body);
      requests.push({
        path: request.url ?? '',
        headers: request.headers,
        body: body.toString('utf8'),
      });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{}');
      events.emit('request');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    port,
    waitForRequest(): Promise<CapturedRequest> {
      if (requests.length > 0) return Promise.resolve(requests[0]!);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('10s 内没有收到 OTLP 请求')), 10_000);
        events.once('request', () => {
          clearTimeout(timer);
          resolve(requests[0]!);
        });
      });
    },
    close(): Promise<void> {
      server.closeAllConnections();
      return new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

function enabledConfig(port: number) {
  return readObservabilityConfig({
    LANGFUSE_TRACING_ENABLED: 'true',
    LANGFUSE_PUBLIC_KEY: 'pk-lf-fixture',
    LANGFUSE_SECRET_KEY: 'sk-lf-fixture',
    LANGFUSE_BASE_URL: `http://127.0.0.1:${port}`,
    LANGFUSE_FLUSH_AT: '1',
    LANGFUSE_FLUSH_INTERVAL: '0.1',
  });
}

test('关闭时不注册 provider，也不产生任何网络客户端', () => {
  assert.equal(createObservability(readObservabilityConfig({})), null);
});

test('开启后 span 以 OTLP/HTTP 发到 /api/public/otel/v1/traces，带 ingestion version 且 body 不含密钥', async () => {
  const receiver = await startReceiver();
  const handle: ObservabilityHandle | null = createObservability(enabledConfig(receiver.port), {
    exportMode: 'immediate',
  });
  assert.ok(handle);

  const traceId = await propagateAttributes(
    { traceName: 'provider.smoke', sessionId: 'session-1', tags: ['test'] },
    async () => {
      const span = startObservation('provider.smoke', {
        metadata: { probe: 'test', leakedKey: 'sk-lf-fixture' },
      });
      const id = span.traceId;
      span.end();
      return id;
    },
  );

  assert.match(traceId, /^[0-9a-f]{32}$/);
  await handle.forceFlush();
  const request = await receiver.waitForRequest();
  await handle.shutdown();
  await receiver.close();

  assert.ok(request.path.startsWith('/api/public/otel/v1/traces'), request.path);
  assert.equal(request.headers['x-langfuse-ingestion-version'], '4');
  assert.equal(
    request.headers.authorization,
    `Basic ${Buffer.from('pk-lf-fixture:sk-lf-fixture').toString('base64')}`,
  );
  assert.ok(request.body.includes(traceId));
  assert.ok(request.body.includes('provider.smoke'));
  assert.equal(request.body.includes('sk-lf-fixture'), false);
  assert.equal(request.body.includes('pk-lf-fixture'), false);
});
