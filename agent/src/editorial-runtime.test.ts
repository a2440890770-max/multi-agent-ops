import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { runEditorialSupervisor } from './agents/supervisor/editorial-runtime.js';
import { loadContentAgentFixture } from './test-fixtures/content.js';
import { loadReviewAgentFixture } from './test-fixtures/review.js';
import {
  createOfflineEditorialQuery,
  editorialHook,
  offlineContent,
  offlineReview,
} from './test-fixtures/editorial.js';
import { ContentConfigurationError } from './agents/content/definition.js';
import { SupervisorError } from './agents/supervisor/types.js';
import {
  StructuredOutputDiagnosticSchema,
  buildReviewAllowedReferences,
  buildContentHandoff,
} from '@multi-agent-ops/shared';
import type { EditorialRunRequest, EditorialRunResponse } from '@multi-agent-ops/shared';

function request(kind: 'content' | 'review'): EditorialRunRequest {
  return {
    protocolVersion: 1,
    runId: randomUUID(),
    resultId: randomUUID(),
    kind,
    context:
      kind === 'content' ? loadContentAgentFixture().context : loadReviewAgentFixture().context,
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
function options(query = createOfflineEditorialQuery()) {
  const commits: EditorialRunResponse['result'][] = [];
  return {
    env: { OPENCODE_API_KEY: 'offline-never-sent' },
    signal: new AbortController().signal,
    query,
    checkRun: async () => {},
    commitResult: async (result: EditorialRunResponse['result']) => {
      commits.push(result);
    },
    commits,
  };
}
test('Supervisor 原生分派 Content，MCP 实际加载 Skill 后才提交完整策划', async () => {
  const r = request('content'),
    o = options();
  const response = await runEditorialSupervisor(r, o);
  assert.equal(response.result.id, r.resultId);
  assert.equal(o.commits.length, 1);
  assert.ok('researchResultId' in response.result);
  if ('researchResultId' in response.result)
    assert.equal(response.result.metadata.skills[0]?.name, 'github-project-writer');
  assert.equal(response.metadata.modelUsage[0]?.inputTokens, 100);
});
test('Content 模型只收到交接材料和相关证据，长短原文及完整分析均留在宿主', async () => {
  const r = request('content');
  if (r.kind !== 'content') throw new Error('expected content');
  const research = loadReviewAgentFixture().context.researchResult;
  const evidence = research.extraction.evidence[0]!;
  const material = research.materials.find((m) => m.id === evidence.materialId)!;
  material.content += 'x'.repeat(13000);
  research.extraction.technicalAnalysis = {
    schemaVersion: '2.0',
    chunks: [
      {
        materialId: material.id,
        startOffset: 0,
        endOffset: 12000,
        summary: '保存 README 解释与来源。',
        overview: { purpose: null, targetUsers: null, inputs: null, outputs: null },
        workflow: [],
        mechanisms: [research.extraction.claims[0]!.id],
        tradeoffs: [],
        useCases: [],
        observations: [],
        unknowns: [{ question: '当前片段未说明检索实现', impact: '不能宣称使用向量数据库' }],
      },
    ],
  };
  r.context.contentHandoff = buildContentHandoff(research, r.context.contentBrief);
  let observed = false;
  const o = options(
    createOfflineEditorialQuery({
      onContext(context) {
        if (!('contentHandoff' in context)) throw new Error('expected content');
        assert.equal('researchResult' in context, false);
        assert.equal('materials' in context.contentHandoff, false);
        assert.equal('technicalAnalysis' in context.contentHandoff, false);
        assert.deepEqual(context.contentHandoff.evidence, research.extraction.evidence);
        assert.ok(
          context.contentHandoff.limitations.some((s) => s.includes('不能宣称使用向量数据库')),
        );
        observed = true;
      },
    }),
  );
  await runEditorialSupervisor(r, o);
  assert.equal(observed, true);
  assert.equal(o.commits.length, 1);
});
test('Supervisor 原生分派 Review，非阻断建议保留且不改变 pass', async () => {
  const o = options();
  const response = await runEditorialSupervisor(request('review'), o);
  assert.ok('contentResultId' in response.result);
  if ('contentResultId' in response.result) {
    assert.equal(response.result.result.outcome, 'pass');
    assert.equal(response.result.result.suggestions.length, 1);
  }
  assert.equal(o.commits.length, 1);
});

test('Content 补读 Skill 期间仍禁止记忆查询，且未提交的输出不能绕过守卫', async () => {
  const r = request('content');
  if (r.kind !== 'content') throw new Error('fixture');
  r.context.execution = {
    taskId: randomUUID(),
    attemptId: randomUUID(),
    stepId: randomUUID(),
    inputSnapshotId: randomUUID(),
  };
  r.context.contentHandoff.researchExecution.taskId = r.context.execution.taskId;
  r.context.contentHandoff.researchExecution.attemptId = r.context.execution.attemptId;
  const o = options(
    createOfflineEditorialQuery({
      beforeSkillLoad: async (sdk, childId) => {
        const rejected = await editorialHook(sdk, 'SubagentStop', {
          agent_id: childId,
          last_assistant_message: JSON.stringify(offlineContent(r.context)),
        });
        assert.equal(rejected.decision, 'block');
        assert.ok(rejected.reason?.includes('CONTENT_SKILL_NOT_LOADED'));
        assert.equal(o.commits.length, 0);
        const denied = await editorialHook(sdk, 'PreToolUse', {
          agent_id: childId,
          tool_name: 'mcp__memory__search_confirmed_experience',
          tool_use_id: 'recovery-memory-denied',
          tool_input: {},
        });
        assert.equal(denied.hookSpecificOutput?.permissionDecision, 'deny');
      },
    }),
  );
  await assert.rejects(
    runEditorialSupervisor(r, {
      ...o,
      memory: {
        execution: { ...r.context.execution, callId: r.runId, ...r.lease },
        backendBaseUrl: 'http://127.0.0.1:9999',
        serviceToken: 'a'.repeat(64),
        fetch: async () => {
          throw new Error('must not query memory during skill recovery');
        },
      },
    }),
    (error: unknown) => error instanceof SupervisorError && error.code === 'EDITORIAL_TOOL_DENIED',
  );
  assert.equal(o.commits.length, 0);
});

test('Review 提示携带唯一允许清单，引用纠正指出精确错误并只提交修正后的结果', async () => {
  const r = request('review');
  if (r.kind !== 'review') throw new Error('fixture');
  const ctx = r.context;
  const invalid = offlineReview(ctx);
  invalid.basisRefs = ['douyin-policy', ctx.researchResult.extraction.evidence[0]!.id];
  let checked = false;
  const o = options(
    createOfflineEditorialQuery({
      beforeResult: async (sdk, childId) => {
        assert.ok(
          sdk.agents!.review!.prompt.includes(JSON.stringify(buildReviewAllowedReferences(ctx))),
        );
        const rejected = await editorialHook(sdk, 'SubagentStop', {
          agent_id: childId,
          last_assistant_message: JSON.stringify(invalid),
        });
        assert.equal(rejected.decision, 'block');
        assert.ok(rejected.reason?.includes('REVIEW_BASIS_REF_INVALID'));
        assert.ok(rejected.reason?.includes('basisRefs.0'));
        assert.ok(rejected.reason?.includes('douyin-policy'));
        assert.ok(rejected.reason?.includes('basisRefs.1'));
        assert.ok(rejected.reason?.includes(invalid.basisRefs[1]!));
        assert.equal(o.commits.length, 0);
        checked = true;
      },
    }),
  );
  let starts = 0;
  const response = await runEditorialSupervisor(r, {
    ...o,
    query: (input) => {
      starts++;
      return o.query(input);
    },
  });
  assert.ok(checked);
  assert.equal(starts, 1);
  assert.equal(o.commits.length, 1);
  assert.deepEqual(response.result.result, offlineReview(ctx));
});

test('Review 引用纠正用尽后保留有限诊断与拒绝历史，不提交或重开会话', async () => {
  const r = request('review');
  if (r.kind !== 'review') throw new Error('fixture');
  const invalid = offlineReview(r.context);
  invalid.basisRefs = ['humanizer'];
  invalid.summary = 'private-review-body';
  let starts = 0;
  let blocked = 0;
  const o = options(
    createOfflineEditorialQuery({
      beforeResult: async (sdk, childId) => {
        for (let i = 0; i < r.limits.maxOutputAttempts; i++) {
          const response = await editorialHook(sdk, 'SubagentStop', {
            agent_id: childId,
            last_assistant_message: JSON.stringify(invalid),
          });
          if (response.decision === 'block') blocked++;
        }
      },
    }),
  );
  await assert.rejects(
    runEditorialSupervisor(r, {
      ...o,
      query: (input) => {
        starts++;
        return o.query(input);
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof SupervisorError);
      assert.equal(error.code, 'REVIEW_BASIS_REF_INVALID');
      const d = StructuredOutputDiagnosticSchema.parse(error.diagnostic);
      assert.equal(d.errorType, 'semantic_validation_failed');
      assert.equal(d.hasStructuredOutput, true);
      assert.deepEqual(d.issues, [{ path: 'basisRefs.0', code: 'invalid_reference' }]);
      assert.equal(d.reviewReferenceFailure?.invalidReferences[0]?.value, 'humanizer');
      assert.equal(d.sdkTrace?.outputRejections?.length, r.limits.maxOutputAttempts);
      assert.ok(
        d.sdkTrace?.outputRejections?.every(
          (rejection) =>
            rejection.code === 'REVIEW_BASIS_REF_INVALID' && rejection.reviewReferenceFailure,
        ),
      );
      assert.ok(!JSON.stringify(error).includes('private-review-body'));
      return true;
    },
  );
  assert.equal(blocked, r.limits.maxOutputAttempts - 1);
  assert.equal(o.commits.length, 0);
  assert.equal(starts, 1);
});
test('阻断问题必须携带字段范围，允许的结果只提交一次', async () => {
  const o = options(createOfflineEditorialQuery({ mode: 'revise_once' }));
  const response = await runEditorialSupervisor(request('review'), o);
  if ('contentResultId' in response.result)
    assert.deepEqual(response.result.result.blockingIssues[0]?.targets, [{ field: 'body' }]);
  assert.equal(o.commits.length, 1);
});
test('Supervisor 不能调用 Content 工具或伪装为子 Agent，拒绝后无结果提交', async () => {
  for (const agentId of [undefined, 'forged-child']) {
    const o = options(
      createOfflineEditorialQuery({
        beforeResult: async (sdk) => {
          const denied = await editorialHook(sdk, 'PreToolUse', {
            ...(agentId ? { agent_id: agentId } : {}),
            tool_name: 'mcp__content_skills__load_skill',
            tool_use_id: 'forged',
            tool_input: { name: 'github-project-writer' },
          });
          assert.equal(denied.hookSpecificOutput?.permissionDecision, 'deny');
        },
      }),
    );
    await assert.rejects(runEditorialSupervisor(request('content'), o));
    assert.equal(o.commits.length, 0);
  }
});
test('执行权撤销、取消或提交失败不返回成功，不重发 SDK 会话', async () => {
  for (const mode of ['authority', 'cancel', 'commit']) {
    const abort = new AbortController();
    let starts = 0;
    const query = createOfflineEditorialQuery({
      beforeResult: async () => {
        if (mode === 'cancel') abort.abort();
      },
    });
    const o = options((input) => {
      starts++;
      return query(input);
    });
    if (mode === 'authority')
      o.checkRun = async () => {
        throw new Error('revoked');
      };
    if (mode === 'commit')
      o.commitResult = async () => {
        throw new Error('commit failed');
      };
    await assert.rejects(
      runEditorialSupervisor(request('content'), { ...o, signal: abort.signal }),
    );
    assert.ok(starts <= 1);
  }
});
test('Review 仅注册已确认经验工具，凭据不进入模型定义', async () => {
  const r = request('review');
  if (r.kind !== 'review') throw new Error('expected review');
  const ids = {
    taskId: randomUUID(),
    attemptId: randomUUID(),
    stepId: randomUUID(),
    inputSnapshotId: randomUUID(),
  };
  r.context.execution = ids;
  r.context.researchResult.execution.taskId = ids.taskId;
  r.context.researchResult.execution.attemptId = ids.attemptId;
  const o = options(
    createOfflineEditorialQuery({
      beforeResult: async (sdk) => {
        assert.deepEqual(sdk.agents!.review!.tools, ['mcp__memory__search_confirmed_experience']);
        assert.ok(sdk.mcpServers!.memory);
        assert.equal(JSON.stringify(sdk.agents).includes('a'.repeat(64)), false);
      },
    }),
  );
  await runEditorialSupervisor(r, {
    ...o,
    memory: {
      execution: { ...ids, callId: r.runId, ...r.lease },
      backendBaseUrl: 'http://127.0.0.1:9999',
      serviceToken: 'a'.repeat(64),
      fetch: async () => {
        throw new Error('no automatic retrieval');
      },
    },
  });
});

test('SDK 不配合取消时总时限仍终止等待，不重开会话', async () => {
  const r = request('review');
  r.limits.timeoutMs = 20;
  let closed = 0,
    starts = 0;
  const o = options(() => {
    starts++;
    return Object.assign(
      (async function* () {
        await new Promise(() => {});
        yield {} as never;
      })(),
      {
        close() {
          closed++;
        },
      },
    );
  });
  const start = performance.now();
  await assert.rejects(runEditorialSupervisor(r, o));
  assert.ok(performance.now() - start < 500);
  assert.equal(starts, 1);
  assert.ok(closed > 0);
  assert.equal(o.commits.length, 0);
});

test('Review 复现 Content 实际读取的写作规范，版本变化时不启动 SDK', async () => {
  const { loadContentWritingSkill } = await import('./agents/content/skills.js');
  const skill = loadContentWritingSkill('humanizer');
  const r = request('review');
  if (r.kind !== 'review') throw new Error('fixture');
  r.context.writingSkillRefs = [
    {
      name: 'humanizer',
      version: skill.metadata.version,
      contentSha256: skill.metadata.contentSha256,
      resources: [],
    },
  ];
  const o = options(
    createOfflineEditorialQuery({
      beforeResult: async (sdk) => {
        assert.ok(sdk.agents!.review!.prompt.includes(JSON.stringify(skill.instructions)));
      },
    }),
  );
  await runEditorialSupervisor(r, o);
  r.context.writingSkillRefs[0]!.contentSha256 = '0'.repeat(64);
  let starts = 0;
  await assert.rejects(
    runEditorialSupervisor(r, {
      ...o,
      query: (input) => {
        starts++;
        return o.query(input);
      },
    }),
    /写作规范/,
  );
  assert.equal(starts, 0);
});

test('Content 和 Review 超过历史 Token 上限仍交付，SDK 不接收花费上限', async () => {
  for (const kind of ['content', 'review'] as const) {
    const r = request(kind);
    r.maxTotalTokens = 1;
    r.limits.maxBudgetUsd = 0.000001;
    const offline = createOfflineEditorialQuery();
    const o = options((args) => {
      assert.equal(args.options.maxBudgetUsd, undefined);
      const base = offline(args);
      const stream = (async function* () {
        yield {
          type: 'assistant',
          message: {
            id: 'large-usage',
            content: [],
            usage: { input_tokens: 151539, output_tokens: 1 },
          },
        } as unknown as import('@anthropic-ai/claude-agent-sdk').SDKMessage;
        yield* base;
      })();
      return Object.assign(stream, { close: () => base.close() });
    });
    await runEditorialSupervisor(r, o);
    assert.equal(o.commits.length, 1);
  }
});

test('没有通过绑定子 Agent 的结束校验时，不能从工具回执自行提交 JSON', async () => {
  const o = options((sdkInput) => {
    const sdk = sdkInput.options;
    const stream = (async function* () {
      await editorialHook(sdk, 'PreToolUse', {
        tool_name: 'Agent',
        tool_use_id: 'dispatch',
        tool_input: { subagent_type: 'content', description: '创作', prompt: '注入输入' },
      });
      await editorialHook(sdk, 'SubagentStart', { agent_id: 'child', agent_type: 'content' });
      await editorialHook(sdk, 'PostToolUse', {
        tool_name: 'Agent',
        tool_use_id: 'dispatch',
        tool_response: {
          status: 'completed',
          agentId: 'child',
          content: [{ type: 'text', text: '{}' }],
        },
      });
      yield {} as never;
    })();
    return Object.assign(stream, { close() {} });
  });
  await assert.rejects(
    runEditorialSupervisor(request('content'), o),
    (error: unknown) =>
      error instanceof SupervisorError && error.code === 'EDITORIAL_RESULT_INVALID',
  );
  assert.equal(o.commits.length, 0);
});

test('创作交接保留明确错误码和安全 SDK 诊断，不泄露原始异常或重复提交', async () => {
  const o = options();
  let commits = 0;
  o.commitResult = async () => {
    commits++;
    throw new ContentConfigurationError('CONTENT_RESULT_CHANGED', 'private-provider-payload');
  };
  await assert.rejects(runEditorialSupervisor(request('content'), o), (error: unknown) => {
    assert.ok(error instanceof SupervisorError);
    assert.equal(error.code, 'CONTENT_RESULT_CHANGED');
    assert.ok(StructuredOutputDiagnosticSchema.safeParse(error.diagnostic).success);
    assert.ok(error.diagnostic?.sdkTrace);
    assert.ok(!JSON.stringify(error).includes('private-provider-payload'));
    return true;
  });
  assert.equal(commits, 1);
});

test('结束消息纠正后只提交新结果；后续校验失败不能复用旧的有效消息', async () => {
  for (const stale of [false, true]) {
    const o = options(
      createOfflineEditorialQuery({
        beforeResult: async (sdk, childId) => {
          if (stale) {
            const valid = await editorialHook(sdk, 'SubagentStop', {
              agent_id: childId,
              last_assistant_message: JSON.stringify({
                schemaVersion: '1.0',
                outcome: 'needs_materials',
                problems: [{ description: '旧消息', relatedRefs: [] }],
              }),
            });
            assert.notEqual(valid.decision, 'block');
          }
          const invalid = await editorialHook(sdk, 'SubagentStop', {
            agent_id: childId,
            last_assistant_message: 'invalid-json',
          });
          assert.equal(invalid.decision, 'block');
          if (stale)
            await editorialHook(sdk, 'PostToolUse', {
              tool_name: 'Agent',
              tool_use_id: 'dispatch-editorial',
              tool_response: { status: 'completed', agentId: childId },
            });
        },
      }),
    );
    if (stale) {
      await assert.rejects(runEditorialSupervisor(request('content'), o));
      assert.equal(o.commits.length, 0);
    } else {
      const response = await runEditorialSupervisor(request('content'), o);
      assert.equal(response.result.result.outcome, 'generated');
      assert.equal(o.commits.length, 1);
    }
  }
});

test('SDK 执行异常保存固定分类，不将 stderr、正文和凭据写入诊断', async () => {
  const o = options(({ options: sdk }) => {
    const stream = (async function* () {
      sdk.stderr?.('Authentication failed: private-api-key');
      yield { type: 'system', subtype: 'init', tools: ['Agent', 'StructuredOutput'] } as never;
      throw new Error('private-provider-response');
    })();
    return Object.assign(stream, { close() {} });
  });
  await assert.rejects(runEditorialSupervisor(request('content'), o), (error: unknown) => {
    assert.ok(error instanceof SupervisorError);
    const diagnostic = StructuredOutputDiagnosticSchema.parse(error.diagnostic);
    assert.deepEqual(diagnostic.sdkTrace?.stderrCategories, ['authentication']);
    assert.ok(!JSON.stringify(error).includes('private'));
    return true;
  });
  assert.equal(o.commits.length, 0);
});

test('SDK 主会话与子 Agent 的余额不足保留明确错误码，不提交或重发', async () => {
  for (const source of ['assistant', 'exception', 'tool'] as const) {
    let starts = 0;
    const sdkError = 'API Error: 402 Insufficient Balance (request_id: private-request-id)';
    const o = options(({ options: sdk }) => {
      starts++;
      const stream = (async function* () {
        if (source === 'assistant') {
          yield {
            type: 'assistant',
            error: 'unknown',
            message: {
              content: [{ type: 'text', text: sdkError }],
              usage: { input_tokens: 0, output_tokens: 0 },
            },
          } as never;
        } else if (source === 'exception') {
          throw new Error(`Claude Code returned an error result: ${sdkError}`);
        } else {
          await editorialHook(sdk, 'PreToolUse', {
            tool_name: 'Agent',
            tool_use_id: 'dispatch',
            tool_input: { subagent_type: 'content', description: '创作', prompt: '宿主冻结输入' },
          });
          await editorialHook(sdk, 'SubagentStart', { agent_id: 'child', agent_type: 'content' });
          await editorialHook(sdk, 'PostToolUseFailure', {
            tool_name: 'Agent',
            tool_use_id: 'dispatch',
            error: sdkError,
          });
        }
      })();
      return Object.assign(stream, { close() {} });
    });
    await assert.rejects(runEditorialSupervisor(request('content'), o), (error: unknown) => {
      assert.ok(error instanceof SupervisorError);
      assert.equal(error.code, 'EDITORIAL_MODEL_BALANCE_INSUFFICIENT', source);
      const d = StructuredOutputDiagnosticSchema.parse(error.diagnostic);
      assert.deepEqual(d.issues, [{ path: 'model.provider', code: 'insufficient_balance' }]);
      if (source === 'tool')
        assert.deepEqual(d.editorialToolFailure, {
          tool: 'Agent',
          origin: 'supervisor',
          interrupted: false,
          category: 'insufficient_balance',
        });
      assert.ok(!JSON.stringify(error).includes('private'));
      return true;
    });
    assert.equal(starts, 1);
    assert.equal(o.commits.length, 0);
  }
});

test('子 Agent 启动前失败和未知工具错误保留安全诊断，不从普通模型正文误判余额', async () => {
  for (const tool of ['Agent', 'private-tool-name']) {
    const o = options(({ options: sdk }) => {
      const stream = (async function* () {
        // Both agent_id and childId are absent before SubagentStart; this must still fail.
        const result = await editorialHook(sdk, 'PostToolUseFailure', {
          tool_name: tool,
          tool_use_id: 'failed-dispatch',
          error: 'private-tool-error',
        });
        assert.equal(result.continue, false);
        yield {} as never;
      })();
      return Object.assign(stream, { close() {} });
    });
    await assert.rejects(runEditorialSupervisor(request('review'), o), (error: unknown) => {
      assert.ok(error instanceof SupervisorError);
      assert.equal(error.code, 'EDITORIAL_TOOL_FAILED');
      assert.deepEqual(error.diagnostic?.editorialToolFailure, {
        tool: tool === 'Agent' ? 'Agent' : 'other',
        origin: 'supervisor',
        interrupted: false,
        category: 'unknown',
      });
      assert.ok(!JSON.stringify(error).includes('private'));
      return true;
    });
    assert.equal(o.commits.length, 0);
  }
  const o = options(({ options: sdk }) => {
    const offline = createOfflineEditorialQuery()({ options: sdk, prompt: 'offline' });
    const stream = (async function* () {
      yield {
        type: 'assistant',
        message: {
          content: [{ type: 'text', text: '文案示例 API Error: 402 Insufficient Balance' }],
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      } as never;
      yield* offline;
    })();
    return Object.assign(stream, { close: () => offline.close() });
  });
  await runEditorialSupervisor(request('review'), o);
  assert.equal(o.commits.length, 1);
});

test('结束消息带代码围栏或附加说明时仍接收其中的 JSON 结果', async () => {
  const cases = [
    (value: unknown) =>
      `\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\`\n\n同步说明：已按交接材料生成。`,
    (value: unknown) => `结果如下。\n${JSON.stringify(value)}\n以上内容仅供参考。`,
    (value: unknown) => `\`\`\`\n${JSON.stringify(value)}\n\`\`\``,
  ];
  for (const encode of cases) {
    const o = options(createOfflineEditorialQuery({ encode }));
    const response = await runEditorialSupervisor(request('content'), o);
    assert.ok('researchResultId' in response.result);
    assert.equal(o.commits.length, 1);
  }
});
