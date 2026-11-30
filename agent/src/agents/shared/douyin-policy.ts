import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const DOUYIN_POLICY_SKILL_NAME = 'douyin-policy';
const directory = new URL('../../../share-skills/douyin-policy/', import.meta.url);
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

export class DouyinPolicySkillError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

/** Builds a frozen bundle from host-read texts, without granting model file access. */
export function parseDouyinPolicySkill(document: string, summary: string) {
  const header = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(document);
  if (
    !header ||
    !/^name:\s*douyin-policy\s*$/m.test(header[1]!) ||
    !/^description:\s*\S/m.test(header[1]!) ||
    !document.slice(header[0].length).trim() ||
    !summary.trim()
  )
    throw new DouyinPolicySkillError('DOUYIN_POLICY_INVALID');
  const instructions = `${document}\n\n<douyin-policy-reference path="references/rule-summary.md">\n${summary}\n</douyin-policy-reference>`;
  const contentSha256 = hash(instructions);
  return {
    metadata: {
      name: DOUYIN_POLICY_SKILL_NAME as 'douyin-policy',
      version: `sha256:${contentSha256}`,
      contentSha256,
    },
    instructions,
    resources: [
      { path: 'SKILL.md', contentSha256: hash(document) },
      { path: 'references/rule-summary.md', contentSha256: hash(summary) },
    ],
  };
}

/** Both agents preload exactly this bundle; a reference-only edit changes its version. */
export function loadDouyinPolicySkill() {
  let document: string;
  let summary: string;
  try {
    document = readFileSync(new URL('SKILL.md', directory), 'utf8');
    summary = readFileSync(new URL('references/rule-summary.md', directory), 'utf8');
  } catch {
    throw new DouyinPolicySkillError('DOUYIN_POLICY_UNAVAILABLE');
  }
  return parseDouyinPolicySkill(document, summary);
}
