import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const promptFile = new URL('./agent.md', import.meta.url);

function readContentPrompt(): string {
  let instructions: string;
  try {
    instructions = readFileSync(promptFile, 'utf8').trim();
  } catch (cause) {
    throw new Error('Content 角色提示词 agent.md 缺失或无法读取。', { cause });
  }
  if (!instructions) throw new Error('Content 角色提示词 agent.md 不能为空。');
  return instructions;
}

// One process uses one immutable instruction snapshot and its matching audit version.
const instructions = readContentPrompt();
export const CONTENT_PROMPT_VERSION = `content-v6:sha256:${createHash('sha256').update(instructions).digest('hex')}`;

export function buildContentSystemPrompt(): string {
  return instructions;
}
