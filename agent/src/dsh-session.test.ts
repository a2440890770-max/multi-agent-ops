import test from 'node:test';
import { createServer } from 'node:http';
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client';
import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRepositorySession } from './agents/research/dsh-session.js';

const toolNames = [
  'repository_expand',
  'repository_read',
  'repository_repair',
  'repository_report',
  'repository_search',
  'repository_status',
  'repository_tree',
];

test(
  'real DSH process exposes only host repository tools and keeps high thinking',
  { timeout: 30000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-runtime-test-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const bodies: Record<string, unknown>[] = [];
    const api = createServer(async (request, response) => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      bodies.push(body);
      const first = bodies.length === 1;
      const tool = first
        ? { name: 'repository_read', input: { path: 'src/index.ts', start: 1, end: 2 } }
        : { name: 'repository_report', input: { submission: '{"report":{}}' } };
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const emit = (type: string, data: unknown) =>
        response.write('event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n');
      emit('message_start', {
        type: 'message_start',
        message: {
          id: 'msg-' + bodies.length,
          type: 'message',
          role: 'assistant',
          model: 'deepseek-v4.1-flash',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      });
      emit('content_block_start', {
        type: 'content_block_start',
        index: 0,
        content_block: {
          type: 'tool_use',
          id: 'tool-' + bodies.length,
          name: tool.name,
          input: {},
        },
      });
      emit('content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(tool.input) },
      });
      emit('content_block_stop', { type: 'content_block_stop', index: 0 });
      emit('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: 'tool_use', stop_sequence: null },
        usage: { output_tokens: 5 },
      });
      emit('message_stop', { type: 'message_stop' });
      response.end();
    });
    await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
    t.after(() => {
      api.closeAllConnections();
      api.close();
    });
    const address = api.address();
    assert.ok(address && typeof address !== 'string');
    const providerPatch = join(directory, 'offline-provider.yml');
    await writeFile(
      providerPatch,
      '- id: llm-deepseek\n  config:\n    baseURL: http://127.0.0.1:' + address.port + '\n',
    );
    const ops: string[] = [];
    const launch = (
      maxModelRequests: number,
      closeAfterReport: boolean,
      graphify = false,
      maxTotalTokens?: number,
      openCodeGo = false,
    ) =>
      createRepositorySession({
        directory,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          ...(openCodeGo ? { OPENCODE_API_KEY: 'offline-go' } : { OPENCODE_API_KEY: 'offline' }),
        },
        signal: AbortSignal.timeout(25000),
        prompt: 'Investigate the repository with the host tools.',
        maxModelRequests,
        maxToolCalls: 8,
        ...(maxTotalTokens === undefined ? {} : { maxTotalTokens }),
        ...(graphify
          ? {
              graphify: {
                instructions: 'GRAPHIFY_SKILL_LOADED: query then read evidence.',
                contentSha256: 'test-sha',
              },
            }
          : {}),
        handle: async (op) => {
          ops.push(op);
          if (op === 'read') return { text: 'READ_OK' };
          if (op === 'report') return { text: 'REPORT_ACCEPTED', closeAfter: closeAfterReport };
          return { text: 'OK' };
        },
        harnessFactory: (config) =>
          new DeepSeekHarness({ ...config, patches: [...config!.patches!, providerPatch] }),
      });
    const session = await launch(4, true);
    t.after(() => session.close());
    await session.completed;
    await session.close();
    assert.deepEqual(ops, ['read', 'report']);
    assert.equal(bodies.length, 2);
    assert.match(JSON.stringify(bodies[1]), /READ_OK/);
    for (const body of bodies) {
      assert.deepEqual(
        (body.tools as { name: string }[]).map((tool) => tool.name),
        toolNames,
      );
      assert.deepEqual(body.thinking, { type: 'enabled' });
      assert.deepEqual(body.output_config, { effort: 'high' });
    }
    assert.equal(session.metadata().missingUsage, false);
    assert.deepEqual(session.metadata().usage, { inputTokens: 20, outputTokens: 10 });
    bodies.length = 0;
    const limited = await launch(1, false);
    t.after(() => limited.close());
    await limited.completed;
    assert.match(limited.metadata().error ?? '', /DSH_MODEL_TURN_LIMIT/);
    await limited.close();
    assert.equal(bodies.length, 1);
    bodies.length = 0;
    const indexed = await launch(4, true, true);
    t.after(() => indexed.close());
    await indexed.completed;
    await indexed.close();
    assert.deepEqual(
      (bodies[0]!.tools as { name: string }[]).map((tool) => tool.name),
      [...toolNames, 'repository_graph'].sort(),
    );
    assert.match(JSON.stringify(bodies[0]!.system), /GRAPHIFY_SKILL_LOADED/);
    bodies.length = 0;
    const tokenLimited = await launch(4, false, false, 1);
    t.after(() => tokenLimited.close());
    await tokenLimited.completed;
    assert.equal(bodies.length, 0);
    const go = await launch(4, true, false, undefined, true);
    t.after(() => go.close());
    await go.completed;
    await go.close();
    assert.equal(go.metadata().model, 'deepseek-v4.1-flash');
    assert.equal(bodies.length, 2);
    const goPatch = await readFile(join(directory, 'repository.cordis.yml'), 'utf8');
    assert.match(goPatch, /https:\/\/opencode\.ai\/inference\/go\/anthropic/);
    for (const body of bodies) {
      assert.equal(body.model, 'deepseek-v4.1-flash');
      assert.equal(Object.hasOwn(body, 'dsh_session_log'), false);
      assert.equal(Object.hasOwn(body, 'dsh_plugin_packages'), false);
    }
  },
);

test('DSH runs once, brokers multiple host tools and accounts cached input', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-session-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let calls = 0;
  let closed = false;
  const ops: { op: string; args: unknown }[] = [];
  const session = await createRepositorySession({
    directory,
    env: { OPENCODE_API_KEY: 'offline' },
    signal: new AbortController().signal,
    prompt: 'Study the repository.',
    maxModelRequests: 4,
    maxToolCalls: 8,
    handle: async (op, args) => {
      ops.push({ op, args });
      return { text: 'result:' + op };
    },
    harnessFactory(config) {
      assert.equal(config?.profile, 'sdk-minimal');
      assert.equal(config.reasoningEffort, 'high');
      assert.equal(config.env?.DATABASE_URL, undefined);
      return {
        async run(_prompt, options) {
          calls++;
          options?.onNotification?.({
            method: 'session.event',
            params: {
              sessionId: 'test',
              event: {
                seq: 1,
                type: 'assistant/message',
                data: {
                  usage: { inputTokens: 3, outputTokens: 4, cacheReadTokens: 10 },
                },
              },
            },
          });
          for (const [op, args] of [
            ['read', { path: 'src/a.ts', start: 1, end: 3 }],
            ['status', {}],
            ['report', { submission: '{}' }],
          ] as const) {
            const response = await fetch(config!.env!.REPOSITORY_HOST_URL!, {
              method: 'POST',
              headers: { authorization: 'Bearer ' + config!.env!.REPOSITORY_HOST_TOKEN },
              body: JSON.stringify({ op, args }),
            });
            assert.equal(response.status, 200);
            await response.text();
          }
          return {
            sessionId: 'test',
            finalResponse: '',
            finishReason: 'completed',
            events: [],
            notifications: [],
          };
        },
        async close() {
          closed = true;
        },
      };
    },
  });
  await session.completed;
  await session.close();
  assert.equal(calls, 1);
  assert.equal(closed, true);
  assert.deepEqual(
    ops.map((item) => item.op),
    ['read', 'status', 'report'],
  );
  assert.deepEqual(ops[0]!.args, { path: 'src/a.ts', start: 1, end: 3 });
  assert.deepEqual(session.metadata().usage, { inputTokens: 13, outputTokens: 4 });
  const patch = await readFile(join(directory, 'repository.cordis.yml'), 'utf8');
  assert.match(patch, /persistent-bash\n {2}disabled: true/);
});

test('DSH abort releases a waiting analysis and closes the process', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-abort-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const controller = new AbortController();
  let complete!: () => void;
  const done = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const session = await createRepositorySession({
    directory,
    env: { OPENCODE_API_KEY: 'offline' },
    signal: controller.signal,
    prompt: 'Study the repository.',
    maxModelRequests: 4,
    maxToolCalls: 8,
    handle: async () => ({ text: 'OK' }),
    harnessFactory: () => ({
      async run() {
        await done;
        return {
          sessionId: 'test',
          finalResponse: '',
          finishReason: 'aborted',
          events: [],
          notifications: [],
        };
      },
      async close() {
        complete();
      },
    }),
  });
  controller.abort(new Error('cancelled'));
  await session.completed;
  assert.match(session.metadata().error ?? '', /cancelled/);
  await session.close();
});
