import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTraceUrl, DEFAULT_LANGFUSE_BASE_URL, readObservabilityConfig } from './config.js';

const ENABLED = {
  LANGFUSE_TRACING_ENABLED: 'true',
  LANGFUSE_PUBLIC_KEY: 'pk-lf-fixture',
  LANGFUSE_SECRET_KEY: 'sk-lf-fixture',
};

test('默认关闭：不要求密钥，也不改变任何默认值', () => {
  const config = readObservabilityConfig({});
  assert.equal(config.enabled, false);
  assert.equal(config.baseUrl, DEFAULT_LANGFUSE_BASE_URL);
  assert.equal(config.environment, 'development');
  assert.equal(config.samplingRate, 1);
  assert.equal(config.flushAt, 20);
  assert.deepEqual(config.captureLevels, []);
});

test('开启后缺 key、key 填反都会在启动阶段失败', () => {
  assert.throws(
    () =>
      readObservabilityConfig({ LANGFUSE_TRACING_ENABLED: 'true', LANGFUSE_SECRET_KEY: 'sk-lf-x' }),
    /LANGFUSE_PUBLIC_KEY/,
  );
  assert.throws(
    () =>
      readObservabilityConfig({ LANGFUSE_TRACING_ENABLED: 'true', LANGFUSE_PUBLIC_KEY: 'pk-lf-x' }),
    /LANGFUSE_SECRET_KEY/,
  );
  assert.throws(
    () =>
      readObservabilityConfig({
        LANGFUSE_TRACING_ENABLED: 'true',
        LANGFUSE_PUBLIC_KEY: 'sk-lf-swapped',
        LANGFUSE_SECRET_KEY: 'pk-lf-swapped',
      }),
    /secret key 填进来|public key 填进来/,
  );
});

test('非回环地址必须 https，回环地址允许本地假接收器', () => {
  assert.throws(
    () => readObservabilityConfig({ ...ENABLED, LANGFUSE_BASE_URL: 'http://cloud.langfuse.com' }),
    /必须使用 https/,
  );
  const local = readObservabilityConfig({
    ...ENABLED,
    LANGFUSE_BASE_URL: 'http://127.0.0.1:4318/',
  });
  assert.equal(local.baseUrl, 'http://127.0.0.1:4318');
});

test('production 环境没有 PROJECT_ID 时拒绝启动', () => {
  assert.throws(
    () => readObservabilityConfig({ ...ENABLED, LANGFUSE_TRACING_ENVIRONMENT: 'production' }),
    /LANGFUSE_PROJECT_ID/,
  );
  const config = readObservabilityConfig({
    ...ENABLED,
    LANGFUSE_TRACING_ENVIRONMENT: 'production',
    LANGFUSE_PROJECT_ID: 'proj-1',
  });
  assert.equal(config.projectId, 'proj-1');
});

test('上报内容分级需要审批：L0 拒绝，缺审批人拒绝，审批通过后落 ISO 时间', () => {
  assert.throws(
    () => readObservabilityConfig({ ...ENABLED, LANGFUSE_CAPTURE_LEVELS: 'L0,L2' }),
    /L0 密钥永不上送/,
  );
  assert.throws(
    () => readObservabilityConfig({ ...ENABLED, LANGFUSE_CAPTURE_LEVELS: 'L2' }),
    /LANGFUSE_CAPTURE_APPROVED_BY/,
  );
  const config = readObservabilityConfig({
    ...ENABLED,
    LANGFUSE_CAPTURE_LEVELS: 'l2, L3',
    LANGFUSE_CAPTURE_APPROVED_BY: 'owner',
    LANGFUSE_CAPTURE_APPROVED_AT: '2026-11-17T08:00:00+08:00',
  });
  assert.deepEqual(config.captureLevels, ['L2', 'L3']);
  assert.equal(config.captureApprovedAt, '2026-11-17T00:00:00.000Z');
});

test('数值越界不会静默取默认值', () => {
  assert.throws(
    () => readObservabilityConfig({ ...ENABLED, LANGFUSE_SAMPLING_RATE: '2' }),
    /LANGFUSE_SAMPLING_RATE/,
  );
  assert.throws(
    () => readObservabilityConfig({ ...ENABLED, LANGFUSE_FLUSH_AT: '0' }),
    /LANGFUSE_FLUSH_AT/,
  );
});

test('Trace 链接与 Cloud 控制台保持一致', () => {
  assert.equal(
    buildTraceUrl('https://us.cloud.langfuse.com/', 'proj-1', 'abc123'),
    'https://us.cloud.langfuse.com/project/proj-1/traces/abc123',
  );
});
