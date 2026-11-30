import assert from 'node:assert/strict';
import test from 'node:test';
import { createModelOptions, OPENCODE_GO_BASE_URL, readAgentModelConfig } from './model-config.js';

test('只使用 OpenCode Go 的 endpoint、key 和 Flash 模型', () => {
  const env = { OPENCODE_API_KEY: 'go-fixture', DEEPSEEK_API_KEY: 'must-not-be-used' };
  const options = createModelOptions(readAgentModelConfig(env), 'primary', env);
  assert.equal(options.model, 'deepseek-v4.1-flash');
  assert.equal(options.env?.ANTHROPIC_BASE_URL, OPENCODE_GO_BASE_URL);
  assert.equal(options.env?.ANTHROPIC_AUTH_TOKEN, 'go-fixture');
  assert.equal(options.env?.OPENCODE_API_KEY, undefined);
});

test('仅配置旧 DeepSeek 官方凭证时必须失败', () => {
  assert.throws(
    () => readAgentModelConfig({ DEEPSEEK_API_KEY: 'official-fixture' }),
    /OPENCODE_API_KEY/,
  );
  assert.throws(
    () => readAgentModelConfig({ OPENAI_API_KEY: 'old-key', ANTHROPIC_AUTH_TOKEN: 'old-token' }),
    /OPENCODE_API_KEY/,
  );
  assert.throws(() => readAgentModelConfig({ OPENCODE_API_KEY: '   ' }), /OPENCODE_API_KEY/);
});

test('默认主模型与审核模型均为 Flash；拒绝非 OpenCode Go 模型标识', () => {
  const config = readAgentModelConfig({ OPENCODE_API_KEY: 'fixture-key' });
  assert.equal(createModelOptions(config).model, 'deepseek-v4.1-flash');
  assert.equal(createModelOptions(config, 'review').model, 'deepseek-v4.1-flash');
  for (const role of ['primary', 'review'] as const) {
    const options = createModelOptions(config, role);
    assert.deepEqual(options.thinking, { type: 'enabled' });
    assert.equal(options.effort, 'high');
  }
  assert.throws(
    () =>
      readAgentModelConfig({ OPENCODE_API_KEY: 'fixture-key', OPENCODE_GO_MODEL: 'gpt-6.1-sol' }),
    /deepseek-v4.1-flash/,
  );
});

test('审核模型可单独指定，但仍限制在 OpenCode Go 模型内', () => {
  const config = readAgentModelConfig({
    OPENCODE_API_KEY: 'fixture-key',
    OPENCODE_GO_REVIEW_MODEL: 'deepseek-v4-pro',
  });
  assert.equal(config.model, 'deepseek-v4.1-flash');
  assert.equal(config.reviewModel, 'deepseek-v4-pro');
  assert.throws(
    () =>
      readAgentModelConfig({
        OPENCODE_API_KEY: 'fixture-key',
        OPENCODE_GO_REVIEW_MODEL: 'claude-sonnet',
      }),
    /OPENCODE_GO_REVIEW_MODEL/,
  );
});

test('宿主旧网关设置不能改变 SDK 地址、认证、模型或附加凭证', () => {
  const runtime = {
    ANTHROPIC_BASE_URL: 'https://old-gateway.invalid',
    ANTHROPIC_AUTH_TOKEN: 'old-token',
    ANTHROPIC_API_KEY: 'old-key',
    ANTHROPIC_CUSTOM_HEADERS: 'x-old-route: wrong',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus',
    CLAUDE_CODE_USE_BEDROCK: '1',
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1',
    DATABASE_URL: 'private-database',
    CLAUDE_CODE_EXTRA_BODY: JSON.stringify({
      thinking: { type: 'disabled' },
      output_config: { effort: 'low' },
      tools: [],
    }),
    OPENAI_API_KEY: 'other-key',
    HTTP_PROXY: 'http://127.0.0.1:7890',
    PATH: '/test/bin',
  };
  const config = readAgentModelConfig({
    OPENCODE_API_KEY: 'go-fixture',
    OPENCODE_GO_REVIEW_MODEL: 'deepseek-v4-pro',
  });
  const options = createModelOptions(config, 'review', runtime);
  assert.equal(options.model, 'deepseek-v4-pro');
  assert.equal(options.env?.ANTHROPIC_BASE_URL, OPENCODE_GO_BASE_URL);
  assert.equal(options.env?.ANTHROPIC_AUTH_TOKEN, 'go-fixture');
  assert.equal(options.env?.ANTHROPIC_DEFAULT_OPUS_MODEL, 'deepseek-v4-pro');
  assert.equal(options.env?.CLAUDE_CODE_SUBAGENT_MODEL, 'deepseek-v4-pro');
  assert.equal(options.env?.HTTP_PROXY, runtime.HTTP_PROXY);
  for (const key of [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_CUSTOM_HEADERS',
    'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST',
    'DATABASE_URL',
    'OPENAI_API_KEY',
  ]) {
    assert.equal(options.env?.[key], undefined, key);
  }
  assert.deepEqual(JSON.parse(options.env!.CLAUDE_CODE_EXTRA_BODY!), {
    thinking: { type: 'enabled' },
    output_config: { effort: 'high' },
  });
  assert.deepEqual(options.tools, []);
  assert.deepEqual(options.settingSources, []);
});

const config = {
  provider: 'opencode-go' as const,
  apiKey: 'offline-key',
  model: 'deepseek-v4.1-flash',
  reviewModel: 'deepseek-v4.1-flash',
};

test('显式指定模型代理时去掉冲突的供应商 NO_PROXY，保留本机及其他域名和端口', () => {
  const env = {
    AGENT_EGRESS_PROXY: 'http://127.0.0.1:12450',
    NO_PROXY: 'localhost,127.0.0.1,API.OPENCODE.AI,.opencode.ai,example.com,api.opencode.ai:8443',
    no_proxy: 'localhost,opencode.ai:443,static.example.org',
  };
  const result = createModelOptions(config, 'primary', env).env!;
  assert.equal(result.HTTPS_PROXY, env.AGENT_EGRESS_PROXY);
  assert.equal(result.https_proxy, env.AGENT_EGRESS_PROXY);
  assert.equal(
    result.NO_PROXY,
    'localhost,127.0.0.1,API.OPENCODE.AI,example.com,api.opencode.ai:8443',
  );
  assert.equal(result.no_proxy, 'localhost,static.example.org');
  assert.ok(env.NO_PROXY.includes('API.OPENCODE.AI'));
});

test('没有显式代理配置时保留原有直连策略', () => {
  const env = { NO_PROXY: 'api.opencode.ai,localhost', no_proxy: '*' };
  const result = createModelOptions(config, 'primary', env).env!;
  assert.equal(result.NO_PROXY, env.NO_PROXY);
  assert.equal(result.no_proxy, env.no_proxy);
});

test('显式代理配置也覆盖会绕过全部代理的通配符', () => {
  const result = createModelOptions(config, 'primary', {
    AGENT_EGRESS_PROXY: 'http://127.0.0.1:12450',
    NO_PROXY: '*,localhost',
    no_proxy: '*.opencode.ai,127.0.0.1',
  }).env!;
  assert.equal(result.NO_PROXY, 'localhost');
  assert.equal(result.no_proxy, '127.0.0.1');
});
