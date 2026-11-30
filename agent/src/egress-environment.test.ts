import assert from 'node:assert/strict';
import test from 'node:test';
import { createEgressEnvironment } from './egress-environment.js';

test('explicit egress replaces every proxy alias, removes target bypasses and preserves parent/loopback', () => {
  const env = Object.freeze({
    AGENT_EGRESS_PROXY: ' http://127.0.0.1:19002 ',
    HTTP_PROXY: 'http://127.0.0.1:19001',
    HTTPS_PROXY: 'http://127.0.0.1:19001',
    ALL_PROXY: 'socks5://127.0.0.1:19001',
    http_proxy: 'http://127.0.0.1:19001',
    https_proxy: 'http://127.0.0.1:19001',
    all_proxy: 'socks5://127.0.0.1:19001',
    NO_PROXY:
      '*,localhost,127.0.0.1,[::1],GITHUB.COM,.github.com,api.github.com:443,github.com:8443,example.org',
    no_proxy: '*.github.com,api.opencode.ai',
  });
  const result = createEgressEnvironment(env, ['https://github.com', 'https://api.github.com']);
  for (const key of [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'http_proxy',
    'https_proxy',
    'all_proxy',
  ])
    assert.equal(result[key], 'http://127.0.0.1:19002', key);
  assert.equal(result.NO_PROXY, 'localhost,127.0.0.1,[::1],github.com:8443,example.org');
  assert.equal(result.no_proxy, 'api.opencode.ai');
  assert.equal(result.NODE_USE_ENV_PROXY, '1');
  assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:19001');
});

test('without explicit egress, inherited proxy and direct-access policy are unchanged', () => {
  const env = {
    HTTPS_PROXY: 'http://existing.invalid:8080',
    NO_PROXY: '*',
    AGENT_EGRESS_PROXY: ' ',
  };
  assert.deepEqual(createEgressEnvironment(env, ['https://github.com']), env);
});
