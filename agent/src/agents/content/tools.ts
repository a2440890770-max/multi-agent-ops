import { createHash } from 'node:crypto';
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  MemoryQueryInputSchema,
  type ContentContext,
  type ContentLoadedSkill,
} from '@multi-agent-ops/shared';
import {
  createMemoryQueryTool,
  MEMORY_QUERY_GUIDANCE,
  MEMORY_QUERY_TOOL_NAME,
} from '../../memory/query-tool.js';
import { mediaCallSignal } from '../../tools/media-registration.js';
import {
  CONTENT_WRITING_SKILL_NAMES,
  ContentSkillError,
  contentSkillRecord,
  type ContentWritingSkillLibrary,
  type ContentWritingSkillName,
} from './skills.js';

export const CONTENT_LOAD_SKILL_TOOL = 'mcp__content_skills__load_skill';
export const CONTENT_READ_SKILL_RESOURCE_TOOL = 'mcp__content_skills__read_skill_resource';
export type ContentToolName =
  | typeof CONTENT_LOAD_SKILL_TOOL
  | typeof CONTENT_READ_SKILL_RESOURCE_TOOL
  | typeof MEMORY_QUERY_TOOL_NAME;
const loadSchema = z.strictObject({ name: z.enum(CONTENT_WRITING_SKILL_NAMES) });
const resourceSchema = z.strictObject({
  name: z.enum(CONTENT_WRITING_SKILL_NAMES),
  path: z.string().min(1).max(300),
});
export interface ContentToolOptions {
  context: ContentContext;
  library: ContentWritingSkillLibrary;
  /** Must check the actual current execution and caller identity on every tool call. */
  authorizeTool(request: {
    execution: ContentContext['execution'];
    toolName: ContentToolName;
    signal: AbortSignal;
  }): Promise<boolean>;
  memory?: Parameters<typeof createMemoryQueryTool>[0];
}
export class ContentToolError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export function createContentToolRegistration(options: ContentToolOptions) {
  if (typeof options.authorizeTool !== 'function')
    throw new ContentToolError('CONTENT_TOOL_AUTHORIZER_REQUIRED');
  const execution = structuredClone(options.context.execution);
  if (
    options.memory &&
    (['taskId', 'attemptId', 'stepId', 'inputSnapshotId'] as const).some(
      (key) => options.memory!.execution[key] !== execution[key],
    )
  )
    throw new ContentToolError('CONTENT_MEMORY_SCOPE_INVALID');
  const memory = options.memory ? createMemoryQueryTool(options.memory) : undefined;
  const loaded = new Map<ContentWritingSkillName, ContentLoadedSkill>();
  let closed = false;
  let pending = 0;
  const toolNames: ContentToolName[] = [
    CONTENT_LOAD_SKILL_TOOL,
    CONTENT_READ_SKILL_RESOURCE_TOOL,
    ...(memory ? ([MEMORY_QUERY_TOOL_NAME] as const) : []),
  ];
  async function guard(name: ContentToolName, signal: AbortSignal) {
    signal.throwIfAborted();
    if (closed || !toolNames.includes(name)) throw new ContentToolError('CONTENT_TOOL_DENIED');
    if (
      !(await options.authorizeTool({
        execution: structuredClone(execution),
        toolName: name,
        signal,
      }))
    )
      throw new ContentToolError('CONTENT_EXECUTION_INVALID');
    signal.throwIfAborted();
    if (closed) throw new ContentToolError('CONTENT_TOOL_DENIED');
  }
  async function invoke(
    name: ContentToolName,
    input: unknown,
    signal: AbortSignal,
  ): Promise<unknown> {
    await guard(name, signal);
    pending++;
    try {
      let result: unknown;
      if (name === CONTENT_LOAD_SKILL_TOOL) {
        const { name: skillName } = loadSchema.parse(input);
        const skill = options.library.load(skillName);
        result = skill;
        await guard(name, signal);
        if (!loaded.has(skillName)) loaded.set(skillName, contentSkillRecord(skill.metadata));
      } else if (name === CONTENT_READ_SKILL_RESOURCE_TOOL) {
        const { name: skillName, path } = resourceSchema.parse(input);
        if (!loaded.has(skillName)) throw new ContentToolError('CONTENT_SKILL_NOT_LOADED');
        const content = options.library.readResource(skillName, path);
        const contentSha256 = createHash('sha256').update(content).digest('hex');
        result = { name: skillName, path, content, contentSha256 };
        await guard(name, signal);
        const record = loaded.get(skillName)!;
        if (!record.resources.some((resource) => resource.path === path))
          record.resources.push({ path, contentSha256 });
      } else if (name === MEMORY_QUERY_TOOL_NAME && memory) {
        result = await memory.query(MemoryQueryInputSchema.parse(input), signal);
        await guard(name, signal);
      } else throw new ContentToolError('CONTENT_TOOL_DENIED');
      return result;
    } finally {
      pending--;
    }
  }
  async function response(name: ContentToolName, input: unknown, signal: AbortSignal) {
    try {
      const result = await invoke(name, input, signal);
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result) }],
        structuredContent: result as Record<string, unknown>,
        isError:
          name === MEMORY_QUERY_TOOL_NAME &&
          (result as { semanticUnavailable?: boolean }).semanticUnavailable === true,
      };
    } catch (error) {
      const code =
        error instanceof ContentToolError || error instanceof ContentSkillError
          ? error.code
          : signal.aborted
            ? 'CONTENT_CANCELLED'
            : 'CONTENT_TOOL_FAILED';
      return {
        content: [{ type: 'text' as const, text: JSON.stringify({ error: { code } }) }],
        isError: true,
      };
    }
  }
  return {
    toolNames: [...toolNames],
    execution: structuredClone(execution),
    invoke,
    getLoadedSkills: () => structuredClone([...loaded.values()]),
    seal() {
      if (pending) throw new ContentToolError('CONTENT_TOOLS_STILL_RUNNING');
      closed = true;
    },
    createServers(signal: AbortSignal) {
      const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
      const servers: Record<string, ReturnType<typeof createSdkMcpServer>> = {
        content_skills: createSdkMcpServer({
          name: 'content_skills',
          version: '1.0.0',
          tools: [
            tool(
              'load_skill',
              '根据当前写作需要，读取固定目录中某个 Skill 的完整正文及参考文件清单；无固定加载顺序。',
              loadSchema.shape,
              (input, extra) =>
                response(CONTENT_LOAD_SKILL_TOOL, input, mediaCallSignal(signal, extra)),
              { annotations },
            ),
            tool(
              'read_skill_resource',
              '按需读取已加载 Skill 的参考规则或案例；只接受该 Skill 清单内的 Markdown 文件。',
              resourceSchema.shape,
              (input, extra) =>
                response(CONTENT_READ_SKILL_RESOURCE_TOOL, input, mediaCallSignal(signal, extra)),
              { annotations },
            ),
          ],
        }),
      };
      if (memory)
        servers.memory = createSdkMcpServer({
          name: 'memory',
          version: '1.0.0',
          timeout: 62_000,
          tools: [
            tool(
              'search_confirmed_experience',
              MEMORY_QUERY_GUIDANCE,
              MemoryQueryInputSchema.shape,
              (input, extra) =>
                response(MEMORY_QUERY_TOOL_NAME, input, mediaCallSignal(signal, extra)),
              { annotations: { ...annotations, openWorldHint: true } },
            ),
          ],
        });
      return servers;
    },
  };
}
export type ContentToolRegistration = ReturnType<typeof createContentToolRegistration>;
