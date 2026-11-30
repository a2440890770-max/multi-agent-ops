import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { validateStructuredResult, StructuredOutputValidationError } from './structured-model.js';
// Exercise the real SDK consumer without starting a process or contacting a provider.
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import {
  queryStructured,
  StructuredModelExecutionError,
  type ModelRunMetadata,
} from './structured-model.js';
import { access } from 'node:fs/promises';

const schema = z.strictObject({
  versionId: z.string(),
  decision: z.enum(['pass', 'revise']),
  issues: z.array(z.strictObject({ blocking: z.boolean(), reason: z.string() })),
});
const data = {
  versionId: 'v2',
  decision: 'revise',
  issues: [{ blocking: true, reason: 'Test issue' }],
};
const success = { subtype: 'success', is_error: false } as const;

test('结构化失败保留存在性、类型和字段路径，既不泄露值也不保存普通文本', () => {
  assert.throws(
    () => validateStructuredResult(success, schema),
    (e: unknown) => {
      assert.ok(e instanceof StructuredOutputValidationError);
      assert.deepEqual(e.diagnostic, {
        hasStructuredOutput: false,
        outputType: 'undefined',
        errorType: 'missing_structured_output',
        issues: [],
      });
      return true;
    },
  );
  assert.throws(
    () =>
      validateStructuredResult(
        {
          ...success,
          structured_output: {
            ...data,
            issues: [{ blocking: 'private-value', reason: 'secret-text' }],
          },
        },
        schema,
      ),
    (e: unknown) => {
      assert.ok(e instanceof StructuredOutputValidationError);
      assert.deepEqual(e.diagnostic, {
        hasStructuredOutput: true,
        outputType: 'object',
        errorType: 'schema_validation_failed',
        issues: [{ path: 'issues.0.blocking', code: 'invalid_type' }],
      });
      assert.ok(!JSON.stringify(e.diagnostic).includes('private-value'));
      assert.ok(!e.message.includes('secret-text'));
      return true;
    },
  );
});

test('只有 SDK 成功且 structured_output 通过 Schema 才返回可用数据', () => {
  assert.deepEqual(validateStructuredResult({ ...success, structured_output: data }, schema), data);
});

test('SDK 的 success 子类型携带 is_error=true 时仍必须拒绝', () => {
  assert.throws(
    () =>
      validateStructuredResult(
        { subtype: 'success', is_error: true, structured_output: data },
        schema,
      ),
    /SDK 调用失败/,
  );
  assert.throws(
    () =>
      validateStructuredResult(
        { subtype: 'error_max_structured_output_retries', is_error: true, structured_output: data },
        schema,
      ),
    /SDK 调用失败/,
  );
});

test('缺少 structured_output 时不得退回解析普通 JSON 文本', () => {
  const ordinaryTextResult = { ...success, result: JSON.stringify(data) };
  assert.throws(
    () => validateStructuredResult(ordinaryTextResult, schema),
    /没有返回 structured_output/,
  );
});

test('拒绝缺失字段、错误类型、非法枚举、额外字段及 JSON 字符串', () => {
  for (const value of [
    { decision: 'pass', issues: [] },
    { ...data, versionId: 2 },
    { ...data, decision: 'approved' },
    { ...data, extra: true },
    { ...data, issues: [{ blocking: 'yes', reason: 'private rejected content' }] },
    JSON.stringify(data),
  ]) {
    assert.throws(
      () => validateStructuredResult({ ...success, structured_output: value }, schema),
      /校验失败/,
    );
  }
});

test('校验错误不输出被拒绝的业务内容', () => {
  assert.throws(
    () =>
      validateStructuredResult(
        { ...success, structured_output: { ...data, decision: 'private rejected content' } },
        schema,
      ),
    (error: unknown) =>
      error instanceof Error && !error.message.includes('private rejected content'),
  );
});

type SDKQuery = NonNullable<NonNullable<Parameters<typeof queryStructured>[2]>['query']>;
function sdk(messages: unknown[], inspect?: (args: Parameters<SDKQuery>[0]) => void) {
  let closed = false;
  const query: SDKQuery = (args) => {
    inspect?.(args);
    return Object.assign(
      (async function* () {
        for (const message of messages) yield message as SDKMessage;
      })(),
      {
        close: () => {
          closed = true;
        },
      },
    ) as ReturnType<typeof query>;
  };
  return { query, closed: () => closed };
}
const sdkResult = (subtype: string, value?: unknown) => ({
  type: 'result',
  subtype,
  is_error: subtype !== 'success',
  num_turns: 4,
  stop_reason: 'max_tokens',
  structured_output: value,
  modelUsage: { 'deepseek-v4.1-flash': { inputTokens: 100, outputTokens: 50 } },
});

test('SDK 内部耗尽保存流式停止原因、截断、工具失败和用量，拒绝失败结果中的数据', async () => {
  let metadata: ModelRunMetadata | undefined;
  let directory = '';
  const fake = sdk(
    [
      {
        type: 'assistant',
        error: 'max_output_tokens',
        message: { content: [{ type: 'text', text: 'private-response' }], stop_reason: null },
      },
      {
        type: 'stream_event',
        event: { type: 'message_delta', delta: { stop_reason: 'max_tokens' } },
      },
      {
        type: 'user',
        message: {
          content: [{ type: 'tool_result', is_error: true, content: 'private-validation-error' }],
        },
      },
      sdkResult('error_max_turns', data),
    ],
    ({ options }) => {
      directory = options!.cwd!;
      assert.equal(options!.includePartialMessages, true);
      assert.equal(options!.maxTurns, 4);
    },
  );
  await assert.rejects(
    queryStructured('private prompt', schema, {
      env: { OPENCODE_API_KEY: 'fake-not-sent' },
      query: fake.query,
      onMetadata: (m) => {
        metadata = m;
      },
    }),
    (e: unknown) => {
      assert.ok(e instanceof StructuredModelExecutionError);
      assert.ok(!(e instanceof StructuredOutputValidationError));
      return true;
    },
  );
  assert.deepEqual(metadata!.stopReasons, ['max_tokens', 'max_tokens']);
  assert.deepEqual(metadata!.assistantErrors, ['max_output_tokens']);
  assert.equal(metadata!.toolResultErrors, 1);
  assert.equal(metadata!.modelUsage![0]!.inputTokens, 100);
  assert.equal(metadata!.resultSubtype, 'error_max_turns');
  assert.ok(!JSON.stringify(metadata).includes('private'));
  assert.ok(fake.closed());
  await assert.rejects(access(directory));
});

test('SDK 正常结构化结果仍校验；纯文本、缺少结果和越权工具不被挽救', async () => {
  const env = { OPENCODE_API_KEY: 'fake-not-sent' };
  const fake = sdk([sdkResult('success', data)]);
  assert.deepEqual((await queryStructured('test', schema, { env, query: fake.query })).data, data);
  for (const messages of [
    [{ type: 'assistant', message: { content: [{ type: 'text', text: JSON.stringify(data) }] } }],
    [sdkResult('success')],
    [{ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } }],
  ]) {
    const invalid = sdk(messages);
    await assert.rejects(queryStructured('test', schema, { env, query: invalid.query }));
    assert.ok(invalid.closed());
  }
});

test('已取消的调用不启动 SDK，且保持取消原因', async () => {
  const controller = new AbortController();
  const reason = new Error('cancelled-by-user');
  controller.abort(reason);
  const fake = sdk([], () => assert.fail('must not start'));
  await assert.rejects(
    queryStructured('test', schema, {
      env: { OPENCODE_API_KEY: 'fake-not-sent' },
      signal: controller.signal,
      query: fake.query,
    }),
    (e) => e === reason,
  );
});
