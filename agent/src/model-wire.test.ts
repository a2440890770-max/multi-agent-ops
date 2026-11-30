import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import http from 'node:http';
import { once } from 'node:events';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  queryStructured,
  StructuredModelExecutionError,
  type ModelRunMetadata,
} from './structured-model.js';

/** Real SDK + bundled CLI against loopback HTTP. No provider calls or real credentials. */
async function wire(t: TestContext, value: unknown | ((call: number) => unknown)) {
  const requests: Record<string, unknown>[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push(body);
    const id = `msg_${requests.length}`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const events = [
      {
        type: 'message_start',
        message: {
          id,
          type: 'message',
          role: 'assistant',
          model: body.model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 1 },
        },
      },
      {
        type: 'content_block_start',
        index: 0,
        content_block: {
          type: 'tool_use',
          id: `tool_${requests.length}`,
          name: 'StructuredOutput',
          input: {},
        },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: {
          type: 'input_json_delta',
          partial_json: JSON.stringify(
            typeof value === 'function' ? value(requests.length) : value,
          ),
        },
      },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'message_delta',
        delta: { stop_reason: 'tool_use', stop_sequence: null },
        usage: { output_tokens: 10 },
      },
      { type: 'message_stop' },
    ];
    for (const event of events)
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const adapter: typeof query = (args) =>
    query({
      ...args,
      options: {
        ...args.options,
        env: {
          ...args.options?.env,
          ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}`,
        },
      },
    });
  return { requests, adapter };
}

for (const model of ['deepseek-v4.1-flash', 'deepseek-v4-pro']) {
  test(`真实 SDK HTTP 请求显式开启 ${model} 思考并固定 high`, async (t) => {
    const { requests, adapter } = await wire(t, { answer: 42 });
    const result = await queryStructured(
      'Return answer=42 using StructuredOutput.',
      z.strictObject({ answer: z.int() }),
      {
        env: {
          OPENCODE_API_KEY: 'synthetic-not-a-real-key',
          OPENCODE_GO_MODEL: model,
          PATH: process.env.PATH,
        },
        timeoutMs: 10000,
        query: adapter,
      },
    );
    assert.deepEqual(result.data, { answer: 42 });
    assert.ok(requests.length > 0);
    for (const request of requests) {
      assert.equal(request.model, model);
      assert.equal((request.thinking as { type: string }).type, 'enabled');
      assert.equal((request.output_config as { effort: string }).effort, 'high');
    }
  });
}

test('真实 SDK 内部字段校验连续失败会先耗尽四轮，宿主尚未拿到候选', async (t) => {
  const { requests, adapter } = await wire(t, { answer: 'invalid-type' });
  let metadata: ModelRunMetadata | undefined;
  await assert.rejects(
    queryStructured(
      'Return answer=42 using StructuredOutput.',
      z.strictObject({ answer: z.int() }),
      {
        env: { OPENCODE_API_KEY: 'synthetic-not-a-real-key', PATH: process.env.PATH },
        timeoutMs: 10000,
        query: adapter,
        onMetadata: (m) => {
          metadata = m;
        },
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof StructuredModelExecutionError);
      assert.equal(error.resultSubtype, 'error_max_turns');
      return true;
    },
  );
  assert.ok(requests.length > 1);
  assert.equal(metadata!.resultSubtype, 'error_max_turns');
  assert.ok(metadata!.toolResultErrors! > 0);
  assert.deepEqual(metadata!.structuredOutputDiagnostics![0]!.diagnostic.issues, [
    { path: 'answer', code: 'invalid_type' },
  ]);
  assert.ok(!JSON.stringify(metadata).includes('invalid-type'));
});

test('真实 SDK 拒绝额外字段后按同一契约纠正，仅交付修正后的结果', async (t) => {
  const valid = { architecture: { overview: 'static import', modules: [] } };
  const invalid = {
    architecture: { ...valid.architecture, modules_extra_note: 'unsupported-field' },
  };
  const { requests, adapter } = await wire(t, (call: number) => (call === 1 ? invalid : valid));
  const result = await queryStructured(
    'Return the architecture using StructuredOutput.',
    z.strictObject({
      architecture: z.strictObject({ overview: z.string(), modules: z.array(z.string()) }),
    }),
    {
      env: { OPENCODE_API_KEY: 'synthetic-not-a-real-key', PATH: process.env.PATH },
      timeoutMs: 10000,
      query: adapter,
    },
  );
  assert.deepEqual(result.data, valid);
  assert.equal(requests.length, 2);
  assert.match(JSON.stringify(requests[1]!.messages), /modules_extra_note/);
  assert.equal(
    result.metadata.structuredOutputDiagnostics![0]!.diagnostic.errorType,
    'schema_validation_failed',
  );
  assert.equal(result.metadata.resultSubtype, 'success');
});
