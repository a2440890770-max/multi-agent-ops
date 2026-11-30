import assert from 'node:assert/strict';
import test from 'node:test';
import https from 'node:https';
import { createServer, type IncomingMessage } from 'node:http';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import type { Socket } from 'node:net';
import { fetchGithubHot, parseGithubHot, GithubHotError, GITHUB_HOT_API_URL } from './index.js';
import type { GithubHotSnapshot } from './index.js';

const env = { XXAPI_ACCESS_KEY: 'offline-fixture-key' };
const errorCode = (code: string) => (error: unknown) =>
  error instanceof GithubHotError && error.code === code;

test('XXAPI 非成功业务码与响应格式错误区分，失败空数组不能当成正常空榜单', () => {
  const snapshot = (data: unknown): GithubHotSnapshot => ({
    provider: 'xxapi' as const,
    requestUrl: GITHUB_HOT_API_URL,
    fetchedAt: new Date().toISOString(),
    data,
  });
  for (const code of [-2, 401, 429, 500]) {
    assert.throws(
      () =>
        parseGithubHot(
          snapshot({ code, msg: `private-provider-body ${env.XXAPI_ACCESS_KEY}`, data: [] }),
        ),
      (error: unknown) => {
        assert.ok(error instanceof GithubHotError);
        assert.equal(error.code, 'XXAPI_BUSINESS_ERROR');
        assert.ok(!error.message.includes('private'));
        assert.ok(!error.message.includes(env.XXAPI_ACCESS_KEY));
        return true;
      },
    );
  }
  for (const data of [1, {}, { code: '-2', data: [] }, { code: 200, data: null }])
    assert.throws(
      () => parseGithubHot(snapshot(data)),
      errorCode('XXAPI_BUSINESS_RESPONSE_INVALID'),
    );
  assert.equal(parseGithubHot(snapshot({ code: 200, data: [] })).list.items.length, 0);
});

test('GitHub 热榜以固定地址和 Bearer 头请求，原样保留成功标记 1', async () => {
  let calls = 0;
  const result = await fetchGithubHot({
    env,
    fetch: async (url, options) => {
      calls += 1;
      assert.equal(url, GITHUB_HOT_API_URL);
      assert.equal(options?.method, 'GET');
      assert.equal(options?.redirect, 'error');
      const headers = new Headers(options?.headers);
      assert.equal(headers.get('Authorization'), `Bearer ${env.XXAPI_ACCESS_KEY}`);
      assert.equal(headers.get('Accept'), 'application/json');
      return Response.json(1);
    },
  });
  assert.equal(result.provider, 'xxapi');
  assert.equal(result.data, 1);
  assert.equal(Number.isNaN(Date.parse(result.fetchedAt)), false);
  assert.equal(JSON.stringify(result).includes(env.XXAPI_ACCESS_KEY), false);
  assert.equal(calls, 1);
});

test('未知返回结构保持原样，不臆造榜单、名次、时间窗口或 Star 指标', async () => {
  const payload = { providerSpecificField: [{ anything: 'offline fixture' }] };
  const result = await fetchGithubHot({ env, fetch: async () => Response.json(payload) });
  assert.deepEqual(result.data, payload);
});

test('缺少密钥、非法头内容或无界超时时不发起网络请求', async () => {
  let calls = 0;
  const transport: typeof fetch = async () => {
    calls += 1;
    return Response.json(1);
  };
  await assert.rejects(
    fetchGithubHot({ env: {}, fetch: transport }),
    errorCode('XXAPI_KEY_MISSING'),
  );
  for (const options of [
    { env: { XXAPI_ACCESS_KEY: 'key\r\nOther: value' } },
    { env, timeoutMs: 0 },
    { env, timeoutMs: Number.POSITIVE_INFINITY },
    { env, timeoutMs: 120_001 },
  ]) {
    await assert.rejects(
      fetchGithubHot({ ...options, fetch: transport }),
      errorCode('XXAPI_CONFIGURATION_INVALID'),
    );
  }
  assert.equal(calls, 0);
});

test('HTTP 错误不重试、不返回供应商错误正文或密钥', async () => {
  let calls = 0;
  await assert.rejects(
    fetchGithubHot({
      env,
      fetch: async () => {
        calls += 1;
        return new Response(`private-provider-body ${env.XXAPI_ACCESS_KEY}`, { status: 401 });
      },
    }),
    (error: unknown) =>
      error instanceof GithubHotError &&
      error.httpStatus === 401 &&
      !error.message.includes(env.XXAPI_ACCESS_KEY) &&
      !error.message.includes('private-provider-body'),
  );
  assert.equal(calls, 1);
});

test('网络错误和非 JSON 响应使用安全错误码', async () => {
  await assert.rejects(
    fetchGithubHot({
      env,
      fetch: async () => {
        throw new Error(`request Authorization: Bearer ${env.XXAPI_ACCESS_KEY}`);
      },
    }),
    (error: unknown) =>
      error instanceof GithubHotError &&
      error.code === 'XXAPI_NETWORK_ERROR' &&
      !error.message.includes(env.XXAPI_ACCESS_KEY),
  );
  await assert.rejects(
    fetchGithubHot({ env, fetch: async () => new Response('<html>error</html>') }),
    errorCode('XXAPI_INVALID_JSON'),
  );
});

test('调用前取消不发请求，运行中取消和超时不采用迟到结果', async () => {
  const aborted = new AbortController();
  aborted.abort();
  let calls = 0;
  const transport: typeof fetch = async () => {
    calls += 1;
    return Response.json(1);
  };
  await assert.rejects(
    fetchGithubHot({ env, signal: aborted.signal, fetch: transport }),
    errorCode('XXAPI_CANCELLED'),
  );
  assert.equal(calls, 0);

  const slow: typeof fetch = async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
    return Response.json(1);
  };
  await assert.rejects(
    fetchGithubHot({ env, timeoutMs: 5, fetch: slow }),
    errorCode('XXAPI_TIMEOUT'),
  );
  const controller = new AbortController();
  const pending = fetchGithubHot({ env, signal: controller.signal, fetch: slow });
  controller.abort();
  await assert.rejects(pending, errorCode('XXAPI_CANCELLED'));
});

test('XXAPI 显式代理覆盖继承的 NO_PROXY，CONNECT 不泄露供应商密钥且失败不重试', async (t) => {
  const proxy = createServer();
  const sockets = new Set<Socket>();
  proxy.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  let connects = 0;
  proxy.on('connect', (request, socket) => {
    connects++;
    assert.equal(request.url, 'v2.xxapi.cn:443');
    assert.equal(request.headers.authorization, undefined);
    assert.ok(!JSON.stringify(request.headers).includes(env.XXAPI_ACCESS_KEY));
    socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
  });
  const address = proxy.address();
  assert.ok(address && typeof address !== 'string');
  await assert.rejects(
    fetchGithubHot({
      env: { ...env, AGENT_EGRESS_PROXY: `http://127.0.0.1:${address.port}`, NO_PROXY: '*' },
      timeoutMs: 1000,
    }),
    errorCode('XXAPI_NETWORK_ERROR'),
  );
  assert.equal(connects, 1);
});

test('显式代理请求仍只向固定 HTTPS 端点发送 Bearer，支持压缩 JSON 并保持数据原样', async (t) => {
  let calls = 0;
  t.mock.method(https, 'request', ((_url, options, respond) => {
    calls++;
    assert.equal(_url, GITHUB_HOT_API_URL);
    assert.equal(options.method, 'GET');
    const headers = new Headers(options.headers as Record<string, string>);
    assert.equal(headers.get('Authorization'), `Bearer ${env.XXAPI_ACCESS_KEY}`);
    assert.equal(headers.get('Proxy-Authorization'), null);
    const request = new EventEmitter() as EventEmitter & { end(): void };
    request.end = () => {
      const response = Readable.from([
        gzipSync(JSON.stringify({ providerField: '原始内容' })),
      ]) as IncomingMessage;
      response.statusCode = 200;
      response.headers = { 'content-encoding': 'gzip' };
      response.complete = true;
      assert.ok(respond);
      queueMicrotask(() => respond!(response));
    };
    return request;
  }) as typeof https.request);
  const result = await fetchGithubHot({
    env: { ...env, AGENT_EGRESS_PROXY: 'http://127.0.0.1:12450' },
  });
  assert.deepEqual(result.data, { providerField: '原始内容' });
  assert.equal(calls, 1);
});

test('代理分支收到重定向时不跟随带密钥请求', async (t) => {
  let calls = 0;
  t.mock.method(https, 'request', ((_url, _options, respond) => {
    calls++;
    const request = new EventEmitter() as EventEmitter & { end(): void };
    request.end = () => {
      const response = Readable.from([]) as IncomingMessage;
      response.statusCode = 302;
      response.headers = { location: 'https://other.invalid/steal' };
      response.complete = true;
      assert.ok(respond);
      queueMicrotask(() => respond!(response));
    };
    return request;
  }) as typeof https.request);
  await assert.rejects(
    fetchGithubHot({ env: { ...env, AGENT_EGRESS_PROXY: 'http://127.0.0.1:12450' } }),
    errorCode('XXAPI_HTTP_ERROR'),
  );
  assert.equal(calls, 1);
});
