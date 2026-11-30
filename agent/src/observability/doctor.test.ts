import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { runObservabilityDoctor } from './doctor.js';

type FakeCloud = {
  port: number;
  otlpRequests: number;
  close(): Promise<void>;
};

function readBody(request: IncomingMessage): Promise<void> {
  return new Promise((resolve) => {
    request.on('data', () => undefined);
    request.on('end', () => resolve());
  });
}

function json(response: ServerResponse, body: unknown): void {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

async function startCloud(options: { observations: unknown[] }): Promise<FakeCloud> {
  const state = { otlpRequests: 0 };
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/api/public/projects') {
      json(response, { data: [{ id: 'proj-test', name: 'test' }] });
      return;
    }
    if (url.pathname === '/api/public/otel/v1/traces') {
      void readBody(request).then(() => {
        state.otlpRequests += 1;
        json(response, {});
      });
      return;
    }
    if (url.pathname === '/api/public/v2/observations') {
      json(response, { data: options.observations });
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    get otlpRequests() {
      return state.otlpRequests;
    },
    close(): Promise<void> {
      server.closeAllConnections();
      return new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

function doctorEnv(port: number): NodeJS.ProcessEnv {
  return {
    LANGFUSE_PUBLIC_KEY: 'pk-lf-fixture',
    LANGFUSE_SECRET_KEY: 'sk-lf-fixture',
    LANGFUSE_BASE_URL: `http://127.0.0.1:${port}`,
    LANGFUSE_TRACING_ENVIRONMENT: 'test',
  };
}

test('doctor 在没有 PROJECT_ID 时自动读取项目，并在 Cloud 侧确认 span 可查', async () => {
  const cloud = await startCloud({ observations: [{ id: 'obs-1' }] });
  try {
    const result = await runObservabilityDoctor(doctorEnv(cloud.port), {
      verifyAttempts: 3,
      verifyIntervalMs: 10,
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.match(result.traceId, /^[0-9a-f]{32}$/);
    assert.equal(
      result.traceUrl,
      `http://127.0.0.1:${cloud.port}/project/proj-test/traces/${result.traceId}`,
    );
    assert.equal(result.observationCount, 1);
    assert.equal(cloud.otlpRequests, 1);
  } finally {
    await cloud.close();
  }
});

test('doctor 在查询不到 observation 时如实失败，不伪报成功', async () => {
  const cloud = await startCloud({ observations: [] });
  try {
    const result = await runObservabilityDoctor(doctorEnv(cloud.port), {
      verifyAttempts: 2,
      verifyIntervalMs: 1,
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.stage, 'verify');
    assert.match(result.traceId ?? '', /^[0-9a-f]{32}$/);
  } finally {
    await cloud.close();
  }
});

test('doctor 配置缺 key 时在 config 阶段失败，不发请求', async () => {
  const result = await runObservabilityDoctor({ LANGFUSE_PUBLIC_KEY: 'pk-lf-fixture' });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.stage, 'config');
  assert.match(result.message, /LANGFUSE_SECRET_KEY/);
});
