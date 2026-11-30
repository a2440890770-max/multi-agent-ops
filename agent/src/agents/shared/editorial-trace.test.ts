import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { gunzipSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { EditorialRunRequest } from '@multi-agent-ops/shared';
import { runEditorialSupervisor } from '../supervisor/editorial-runtime.js';
import { loadContentAgentFixture } from '../../test-fixtures/content.js';
import { createOfflineEditorialQuery } from '../../test-fixtures/editorial.js';
import type { ObservabilityConfig } from '../../observability/config.js';
import { createObservability } from '../../observability/provider.js';
import { traceAgentRun } from '../../observability/run.js';

type OtlpSpan = {
  name: string;
  traceId: string;
  parentSpanId?: string;
  attributes?: { key: string; value: { stringValue?: string; intValue?: number } }[];
};
type OtlpBody = {
  resourceSpans?: { scopeSpans?: { spans?: OtlpSpan[] }[] }[];
};

const collect = (body: OtlpBody): OtlpSpan[] =>
  (body.resourceSpans ?? []).flatMap((resource) =>
    (resource.scopeSpans ?? []).flatMap((scope) => scope.spans ?? []),
  );

function request(): EditorialRunRequest {
  return {
    protocolVersion: 1,
    runId: randomUUID(),
    resultId: randomUUID(),
    kind: 'content',
    context: loadContentAgentFixture().context,
    lease: { executorId: randomUUID(), claimToken: randomUUID(), generation: 1 },
    limits: {
      timeoutMs: 5000,
      maxTurns: 16,
      maxBudgetUsd: 0.1,
      maxOutputTokens: 4096,
      maxOutputAttempts: 3,
    },
    maxTotalTokens: 10000,
  } as EditorialRunRequest;
}

test('Content 运行生成独立 Trace，结果只回传标识与链接', { timeout: 20_000 }, async () => {
  const bodies: string[] = [];
  const server = createServer(async (incoming, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks);
    bodies.push(
      incoming.headers['content-encoding'] === 'gzip'
        ? gunzipSync(raw).toString('utf8')
        : raw.toString('utf8'),
    );
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address() as AddressInfo;
  const config: ObservabilityConfig = {
    enabled: true,
    publicKey: 'pk-lf-observability-test',
    secretKey: 'sk-lf-observability-test',
    baseUrl: `http://127.0.0.1:${address.port}`,
    projectId: 'project-observability',
    environment: 'test',
    release: 'test',
    captureLevels: [],
    captureApprovedBy: '',
    captureApprovedAt: '',
    exportWaitMs: 5_000,
    flushAt: 1,
    flushIntervalSeconds: 1,
    spoolDir: 'artifacts/observability/spool',
    spoolMaxMb: 10,
    samplingRate: 1,
    httpsProxy: '',
    strictStartup: false,
    retentionDays: 1,
  };
  const observability = createObservability(config);
  assert.ok(observability);
  try {
    const input = request();
    let tracedId = '';
    const result = await traceAgentRun(
      config,
      {
        traceName: 'editorial.content',
        sessionId: input.context.execution.taskId,
        tags: ['editorial', 'content'],
        version: 'editorial',
        metadata: { taskId: input.context.execution.taskId, runId: input.runId },
      },
      async (handle) => {
        tracedId = handle.traceId;
        return runEditorialSupervisor(input, {
          env: { OPENCODE_API_KEY: 'offline-never-sent' },
          signal: new AbortController().signal,
          query: createOfflineEditorialQuery(),
          checkRun: async () => {},
          commitResult: async () => {},
          trace: handle,
        });
      },
    );
    await observability.forceFlush();
    const spans = bodies.flatMap((body) => collect(JSON.parse(body) as OtlpBody));
    const root = spans.find((span) => span.name === 'editorial.content');
    assert.ok(root, '应有 editorial.content 根 span');
    assert.equal(root.traceId, tracedId);
    assert.match(root.traceId, /^[0-9a-f]{32}$/);
    assert.equal(result.metadata.trace?.id, tracedId);
    assert.equal(
      result.metadata.trace?.url,
      `http://127.0.0.1:${address.port}/project/project-observability/traces/${tracedId}`,
    );
    const payload = bodies.join('\n');
    assert.ok(!payload.includes('offline-never-sent'));
    assert.ok(!payload.includes(input.context.execution.taskId + '-正文'));
  } finally {
    await observability.shutdown();
    server.close();
    await once(server, 'close');
  }
});
