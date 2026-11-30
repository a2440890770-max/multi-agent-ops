import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { query } from '@anthropic-ai/claude-agent-sdk';
import {
  StructuredOutputDiagnosticSchema,
  buildContentRevision,
  type EditorialRunRequest,
  type EditorialRunResponse,
} from '@multi-agent-ops/shared';
import { SupervisorError } from './agents/supervisor/types.js';
import { runEditorialSupervisor } from './agents/supervisor/editorial-runtime.js';
import { loadContentAgentFixture } from './test-fixtures/content.js';
import { loadReviewAgentFixture } from './test-fixtures/review.js';
import { offlineContent, offlineReview } from './test-fixtures/editorial.js';

// Exercise the pinned SDK's native Agent result envelope against loopback only.
// The provider, execution checks and commits are isolated from business services.
for (const scenario of [
  'content',
  'content-skill-recovery',
  'content-revision-skill-recovery',
  'content-skill-missing',
  'review',
  'review-correction',
  'content-balance',
  'parent-balance',
] as const) {
  const kind = scenario.startsWith('content') ? 'content' : 'review';
  const correction = scenario === 'review-correction';
  const balance = scenario.endsWith('-balance');
  const skillRecovery = scenario.endsWith('skill-recovery');
  const skillMissing = scenario === 'content-skill-missing';
  test(
    balance
      ? `真实 SDK ${scenario} 返回 402 时明确报告余额不足，不提交或重试`
      : correction
        ? '真实 SDK Review 在同一子 Agent 会话按精确引用诊断纠正后提交'
        : `真实 SDK ${scenario} 交接接受已校验 JSON，忽略 SDK 附加工具说明`,
    { timeout: 30000 },
    async () => {
      const contentContext = loadContentAgentFixture().context;
      if (scenario === 'content-revision-skill-recovery') {
        const prior = loadReviewAgentFixture();
        contentContext.revision = buildContentRevision(
          prior.context,
          { ...prior.result, result: offlineReview(prior.context, 'revise_once') },
          [{ issueId: 'issue-0', field: 'body' }],
        );
      }
      const childResult =
        kind === 'content'
          ? offlineContent(contentContext)
          : loadReviewAgentFixture().result.result;
      let calls = 0;
      let delegated = false;
      let loadedSkill = false;
      let childCalls = 0;
      let correctionReceived = false;
      let skillRecoveryReceived = false;
      let skillToolAvailable = false;
      let envelope: unknown;
      let sessions = 0;
      const commits: EditorialRunResponse['result'][] = [];
      const server = createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          tools?: { name: string }[];
          stream?: boolean;
        };
        if (!req.url?.includes('/messages')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ input_tokens: 100 }));
          return;
        }
        if (++calls > 8) {
          res.writeHead(429);
          res.end('{}');
          return;
        }
        const parent = body.tools?.some((tool) => tool.name === 'Agent');
        if (balance && (scenario === 'parent-balance' || !parent)) {
          res.writeHead(402, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              type: 'error',
              error: {
                type: 'billing_error',
                message: 'Insufficient Balance private-provider-message',
              },
            }),
          );
          return;
        }
        if (!parent) {
          childCalls++;
          if (skillRecovery && childCalls === 2) {
            skillRecoveryReceived = JSON.stringify(body).includes('CONTENT_SKILL_NOT_LOADED');
            skillToolAvailable = !!body.tools?.some(
              (tool) => tool.name === 'mcp__content_skills__load_skill',
            );
          }
          if (correction && childCalls > 1) {
            const requestText = JSON.stringify(body);
            correctionReceived =
              requestText.includes('REVIEW_BASIS_REF_INVALID') &&
              requestText.includes('basisRefs.0') &&
              requestText.includes('allowedReferences');
          }
        }
        const dispatch = parent && !delegated;
        if (dispatch) delegated = true;
        const input = dispatch
          ? {
              subagent_type: kind,
              description: '执行当前步骤',
              prompt: '宿主注入输入',
              run_in_background: false,
            }
          : { completed: true };
        const loadSkill =
          kind === 'content' &&
          !parent &&
          !loadedSkill &&
          !skillMissing &&
          (!skillRecovery || childCalls === 2);
        const readExample =
          kind === 'content' && !parent && loadedSkill && childCalls === (skillRecovery ? 3 : 2);
        if (loadSkill) loadedSkill = true;
        const blocks: (
          | { type: 'tool_use'; id: string; name: string; input: unknown }
          | { type: 'text'; text: string }
        )[] = parent
          ? [
              {
                type: 'tool_use',
                id: `toolu_editorial_${calls}`,
                name: dispatch ? 'Agent' : 'StructuredOutput',
                input,
              },
            ]
          : loadSkill
            ? [
                { type: 'text', text: '先读取写作规范，再生成完整策划。' },
                {
                  type: 'tool_use',
                  id: `toolu_editorial_${calls}`,
                  name: 'mcp__content_skills__load_skill',
                  input: { name: 'github-project-writer' },
                },
              ]
            : readExample
              ? [
                  {
                    type: 'tool_use',
                    id: `toolu_editorial_${calls}`,
                    name: 'mcp__content_skills__read_skill_resource',
                    input: {
                      name: 'github-project-writer',
                      path: 'references/writing-examples.md',
                    },
                  },
                ]
              : [
                  {
                    type: 'text',
                    text: JSON.stringify(
                      correction && childCalls === 1
                        ? { ...childResult, basisRefs: ['douyin-policy'] }
                        : childResult,
                    ),
                  },
                ];
        const message = {
          id: `msg_editorial_${calls}`,
          type: 'message',
          role: 'assistant',
          model: 'deepseek-v4.1-flash',
          content: blocks,
          stop_reason: parent || loadSkill ? 'tool_use' : 'end_turn',
          stop_sequence: null,
          usage: {
            input_tokens: 100,
            output_tokens: 40,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        };
        if (!body.stream) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(message));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const emit = (event: string, data: unknown) =>
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        emit('message_start', {
          type: 'message_start',
          message: {
            ...message,
            content: [],
            stop_reason: null,
            usage: { ...message.usage, output_tokens: 0 },
          },
        });
        blocks.forEach((block, index) => {
          const tool = block.type === 'tool_use';
          emit('content_block_start', {
            type: 'content_block_start',
            index,
            content_block: tool ? { ...block, input: {} } : { type: 'text', text: '' },
          });
          emit('content_block_delta', {
            type: 'content_block_delta',
            index,
            delta: tool
              ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
              : { type: 'text_delta', text: block.text },
          });
          emit('content_block_stop', { type: 'content_block_stop', index });
        });
        emit('message_delta', {
          type: 'message_delta',
          delta: { stop_reason: message.stop_reason, stop_sequence: null },
          usage: { output_tokens: 40 },
        });
        emit('message_stop', { type: 'message_stop' });
        res.end();
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      try {
        const execution = runEditorialSupervisor(
          {
            protocolVersion: 1,
            runId: randomUUID(),
            resultId: randomUUID(),
            kind,
            context: kind === 'content' ? contentContext : loadReviewAgentFixture().context,
            lease: { executorId: randomUUID(), claimToken: randomUUID(), generation: 1 },
            limits: {
              timeoutMs: 20000,
              maxTurns: 8,
              maxOutputTokens: 4096,
              maxOutputAttempts: 3,
              maxBudgetUsd: null,
            },
            maxTotalTokens: null,
          } as EditorialRunRequest,
          {
            env: {
              PATH: process.env.PATH,
              HOME: process.env.HOME,
              OPENCODE_API_KEY: 'offline-dummy',
            },
            signal: new AbortController().signal,
            checkRun: async () => {},
            commitResult: async (result) => {
              commits.push(result);
            },
            query: ({ prompt, options }) => {
              sessions++;
              options.env = {
                ...options.env,
                ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}`,
                NO_PROXY: '127.0.0.1,localhost',
                DISABLE_TELEMETRY: '1',
                DISABLE_ERROR_REPORTING: '1',
              };
              options.hooks!.PostToolUse!.unshift({
                hooks: [
                  async (input) => {
                    if (input.hook_event_name === 'PostToolUse' && input.tool_name === 'Agent')
                      envelope = input.tool_response;
                    return {};
                  },
                ],
              });
              return query({ prompt, options });
            },
          },
        );
        if (balance) {
          await assert.rejects(execution, (error: unknown) => {
            assert.ok(error instanceof SupervisorError);
            assert.equal(error.code, 'EDITORIAL_MODEL_BALANCE_INSUFFICIENT');
            const diagnostic = StructuredOutputDiagnosticSchema.parse(error.diagnostic);
            assert.deepEqual(diagnostic.issues, [
              { path: 'model.provider', code: 'insufficient_balance' },
            ]);
            if (scenario === 'content-balance')
              assert.deepEqual(diagnostic.editorialToolFailure, {
                tool: 'Agent',
                origin: 'supervisor',
                interrupted: false,
                category: 'insufficient_balance',
              });
            assert.ok(!JSON.stringify(error).includes('private-provider-message'));
            return true;
          });
          assert.equal(commits.length, 0);
          assert.equal(calls, scenario === 'parent-balance' ? 1 : 2);
          return;
        }
        if (skillMissing) {
          await assert.rejects(execution, (error: unknown) => {
            assert.ok(error instanceof SupervisorError);
            assert.equal(error.code, 'CONTENT_SKILL_NOT_LOADED');
            return true;
          });
          assert.equal(commits.length, 0);
          assert.equal(childCalls, 3);
          assert.equal(sessions, 1);
          return;
        }
        const response = await execution;
        assert.deepEqual(response.result.result, childResult);
        assert.equal(commits.length, 1);
        assert.equal(sessions, 1);
        assert.equal(calls, skillRecovery ? 6 : kind === 'content' ? 5 : correction ? 4 : 3);
        if (correction) assert.ok(correctionReceived);
        if (skillRecovery) {
          assert.ok(skillRecoveryReceived);
          assert.ok(skillToolAvailable);
          assert.equal(response.result.metadata.skills[0]?.name, 'github-project-writer');
        }
        if (scenario === 'content-revision-skill-recovery') {
          assert.ok('revisionRound' in response.result);
          assert.equal(response.result.revisionRound, 1);
          assert.equal(
            response.result.parentContentId,
            contentContext.revision!.reviewContext.content.id,
          );
        }
        assert.ok(envelope);
        if (kind === 'content') {
          const text = (envelope as { content: { text: string }[] }).content
            .map((part) => part.text)
            .join('\n');
          assert.ok(text.startsWith('<tools-used-before-summary>'));
          // This is exactly what the old rawText + JSON.parse path consumed.
          assert.throws(() => JSON.parse(text), SyntaxError);
        }
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  );
}
