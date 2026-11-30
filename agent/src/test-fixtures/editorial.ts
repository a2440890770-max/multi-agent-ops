import assert from 'node:assert/strict';
import type { Options, SDKMessage, HookCallback } from '@anthropic-ai/claude-agent-sdk';
import {
  ContentContextSchema,
  ReviewContextSchema,
  type ContentContext,
  type ReviewContext,
  type ContentResult,
  type ReviewResult,
} from '@multi-agent-ops/shared';
import type { SupervisorQuery } from '../agents/supervisor/types.js';

export async function editorialHook(
  options: Options,
  event: string,
  values: Record<string, unknown>,
) {
  let output: Awaited<ReturnType<HookCallback>> = {};
  for (const group of options.hooks?.[event as keyof NonNullable<Options['hooks']>] ?? [])
    for (const callback of group.hooks)
      output = await callback(
        {
          hook_event_name: event,
          session_id: 'offline-editorial',
          cwd: options.cwd,
          ...values,
        } as Parameters<HookCallback>[0],
        values.tool_use_id as string | undefined,
        { signal: options.abortController!.signal },
      );
  return output as {
    continue?: boolean;
    decision?: string;
    reason?: string;
    hookSpecificOutput?: {
      permissionDecision?: string;
      updatedInput?: { prompt: string };
      updatedToolOutput?: unknown;
    };
  };
}
export function offlineContent(context: ContentContext): ContentResult {
  const plan = context.revision
    ? structuredClone(context.revision.reviewContext.content.plan)
    : {
        schemaVersion: '1.0' as const,
        projectName: context.selectedProject.name,
        title: '项目使用介绍',
        body: '介绍项目可以处理的任务及使用限制。',
        projectLink: context.selectedProject.repositoryUrl,
        claimRefs: context.contentHandoff.claims
          .filter((claim) => context.contentBrief.usableClaimIds.includes(claim.id))
          .map((claim) => ({ claimId: claim.id, role: claim.kind })),
      };
  if (context.revision)
    plan.body = `根据阻断修正正文 ${context.revision.reviewContext.content.revisionRound + 1}`;
  return {
    schemaVersion: '1.0',
    outcome: 'generated',
    plan,
    changes: context.revision
      ? [...new Set(context.revision.targets.map((t) => t.issueId))].map((issueId) => ({
          issueId,
          description: '只修正阻断对应的正文。',
        }))
      : [],
  };
}
export function offlineReview(context: ReviewContext, mode = 'pass'): ReviewResult {
  const blocked =
    mode === 'exhaust' ||
    mode === 'manual' ||
    (mode === 'revise_once' && context.content.revisionRound === 0);
  return {
    schemaVersion: '1.0',
    outcome: mode === 'manual' ? 'manual_required' : blocked ? 'changes_required' : 'pass',
    summary: blocked ? '正文存在阻断。' : '本版本满足交接要求。',
    checks: [
      {
        id: 'check-package',
        label: '策划包',
        status: blocked ? 'fail' : 'pass',
        detail: '离线结构验证',
      },
    ],
    blockingIssues: blocked
      ? [
          {
            id: `issue-${context.content.revisionRound}`,
            kind: 'deterministic',
            message: '正文需要修正。',
            relatedRefs: [context.content.id],
            suggestion: '修正正文对应表述。',
            targets: [{ field: 'body' }],
          },
        ]
      : [],
    suggestions: [
      {
        id: 'optional-wording',
        message: '可选措辞建议，不自动修改。',
        relatedRefs: [context.content.id],
      },
    ],
    scores: [],
    basisRefs: [context.content.id],
  };
}
export function createOfflineEditorialQuery(
  options: {
    mode?: string;
    onContext?: (context: ContentContext | ReviewContext) => void;
    beforeSkillLoad?: (sdk: Options, childId: string) => Promise<void>;
    beforeResult?: (sdk: Options, childId: string) => Promise<void>;
    result?: (context: ContentContext | ReviewContext, kind: 'content' | 'review') => unknown;
    encode?: (result: unknown) => string;
  } = {},
): SupervisorQuery {
  return ({ options: sdk }) => {
    const stream = (async function* (): AsyncGenerator<SDKMessage> {
      const kind = sdk.agents?.content ? 'content' : 'review';
      const callId = 'dispatch-editorial',
        childId = 'offline-child';
      const pre = await editorialHook(sdk, 'PreToolUse', {
        tool_name: 'Agent',
        tool_use_id: callId,
        tool_input: {
          subagent_type: kind,
          description: '执行当前阶段',
          prompt: '宿主替换输入',
          run_in_background: false,
        },
      });
      assert.equal(pre.hookSpecificOutput?.permissionDecision, 'allow');
      const context = (kind === 'content' ? ContentContextSchema : ReviewContextSchema).parse(
        JSON.parse(pre.hookSpecificOutput!.updatedInput!.prompt.split('\n').slice(1).join('\n')),
      );
      options.onContext?.(context);
      await editorialHook(sdk, 'SubagentStart', { agent_type: kind, agent_id: childId });
      if (kind === 'content') {
        await options.beforeSkillLoad?.(sdk, childId);
        const allow = await editorialHook(sdk, 'PreToolUse', {
          agent_id: childId,
          tool_name: 'mcp__content_skills__load_skill',
          tool_use_id: 'load-skill',
          tool_input: { name: 'github-project-writer' },
        });
        assert.equal(allow.hookSpecificOutput?.permissionDecision, 'allow');
        const config = sdk.mcpServers!.content_skills!;
        if (!('instance' in config)) throw new Error('missing SDK MCP');
        type Transport = Parameters<typeof config.instance.connect>[0];
        let resolve: (value: unknown) => void = () => {};
        const transport: Transport = {
          start: async () => {},
          close: async () => {},
          send: async (message) => {
            if ('id' in message) resolve(message);
          },
        };
        await config.instance.connect(transport);
        let id = 0;
        const rpc = async (method: string, params: Record<string, unknown>) => {
          const done = new Promise<unknown>((r) => {
            resolve = r;
          });
          transport.onmessage?.({ jsonrpc: '2.0', id: ++id, method, params });
          return done;
        };
        await rpc('initialize', {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'offline', version: '1' },
        });
        for (const [toolName, toolInput] of [
          ['load_skill', { name: 'github-project-writer' }],
          [
            'read_skill_resource',
            {
              name: 'github-project-writer',
              path: 'references/writing-examples.md',
            },
          ],
        ] as const) {
          const toolCall = await editorialHook(sdk, 'PreToolUse', {
            agent_id: childId,
            tool_name: `mcp__content_skills__${toolName}`,
            tool_use_id: `content-${toolName}`,
            tool_input: toolInput,
          });
          assert.equal(toolCall.hookSpecificOutput?.permissionDecision, 'allow');
          const response = (await rpc('tools/call', {
            name: toolName,
            arguments: toolInput,
          })) as { result: { isError?: boolean } };
          assert.notEqual(response.result.isError, true);
          await editorialHook(sdk, 'PostToolUse', {
            agent_id: childId,
            tool_name: `mcp__content_skills__${toolName}`,
            tool_use_id: `content-${toolName}`,
            tool_response: response.result,
          });
        }
        await config.instance.close();
      }
      await options.beforeResult?.(sdk, childId);
      const result = options.result
        ? options.result(context, kind)
        : kind === 'content'
          ? options.mode === 'needs_materials'
            ? {
                schemaVersion: '1.0',
                outcome: 'needs_materials',
                problems: [{ description: '需要额外输入', relatedRefs: [] }],
              }
            : offlineContent(context as ContentContext)
          : offlineReview(context as ReviewContext, options.mode);
      if (options.mode === 'failure') throw new Error('offline model failure');
      const stopped = await editorialHook(sdk, 'SubagentStop', {
        agent_id: childId,
        agent_type: kind,
        last_assistant_message: (options.encode ?? ((value: unknown) => JSON.stringify(value)))(
          result,
        ),
        stop_hook_active: false,
      });
      assert.notEqual(stopped.continue, false);
      assert.notEqual(stopped.decision, 'block');
      const post = await editorialHook(sdk, 'PostToolUse', {
        tool_name: 'Agent',
        tool_use_id: callId,
        tool_response: {
          status: 'completed',
          agentId: childId,
          content: [{ type: 'text', text: JSON.stringify(result) }],
        },
      });
      assert.notEqual(post.continue, false);
      const final = await editorialHook(sdk, 'PreToolUse', {
        tool_name: 'StructuredOutput',
        tool_use_id: 'editorial-output',
        tool_input: { completed: true },
      });
      assert.equal(final.hookSpecificOutput?.permissionDecision, 'allow');
      yield {
        type: 'result',
        subtype: 'success',
        is_error: false,
        session_id: 'offline-editorial',
        modelUsage: {
          'deepseek-v4.1-flash': {
            inputTokens: 100,
            outputTokens: 50,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
          },
        },
        structured_output: { completed: true },
      } as unknown as SDKMessage;
    })();
    return Object.assign(stream, { close() {} });
  };
}
