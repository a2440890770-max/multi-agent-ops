import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ContentLoadedSkill, ContentSharedStandard } from '@multi-agent-ops/shared';
import { loadDouyinPolicySkill } from '../shared/douyin-policy.js';

export const CONTENT_WRITING_SKILL_NAMES = [
  'github-project-writer',
  'real-lab-paper-promotion',
  'text-polisher',
  'skill-voice-builder',
  'humanizer',
] as const;
export type ContentWritingSkillName = (typeof CONTENT_WRITING_SKILL_NAMES)[number];
const root = new URL('../../../skills/', import.meta.url);
const digest = (text: string) => createHash('sha256').update(text).digest('hex');

export class ContentSkillError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ContentSkillError';
  }
}
export interface ContentWritingSkillMetadata {
  name: ContentWritingSkillName;
  description: string;
  version: string;
  contentSha256: string;
  bundleSha256: string;
}
interface Snapshot {
  metadata: ContentWritingSkillMetadata;
  files: Map<string, string>;
}
export interface ContentWritingSkillLibrary {
  getCatalog(): ContentWritingSkillMetadata[];
  load(name: ContentWritingSkillName): {
    metadata: ContentWritingSkillMetadata;
    instructions: string;
    resources: { path: string; contentSha256: string }[];
  };
  readResource(name: ContentWritingSkillName, path: string): string;
}

/** Parses only the fixed bundled frontmatter format, not arbitrary YAML. */
function metadata(
  document: string,
  name: string,
  files: Map<string, string>,
): ContentWritingSkillMetadata {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(document);
  const front = match?.[1] ?? '';
  const declared = /^name:\s*([^\r\n]+)$/m.exec(front)?.[1]?.trim();
  const description =
    /^description:\s*(?:[>|][-+]?\r?\n((?:[ \t]+[^\r\n]*\r?\n?)+)|([^\r\n]+))/m.exec(front);
  const text = (description?.[1] ?? description?.[2] ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ');
  if (!match || declared !== name || !text || !document.slice(match[0].length).trim())
    throw new ContentSkillError('CONTENT_SKILL_INVALID', 'Content Skill 的名称、描述或正文无效。');
  const contentSha256 = digest(document);
  const bundleSha256 = digest(
    JSON.stringify([...files].map(([path, body]) => [path, digest(body)])),
  );
  const version =
    /^\s+version:\s*['"]?([^'"\r\n]+)['"]?\s*$/m.exec(front)?.[1]?.trim() ??
    `sha256:${bundleSha256}`;
  return {
    name: name as ContentWritingSkillName,
    description: text,
    version,
    contentSha256,
    bundleSha256,
  };
}

/** Freezes all available texts on the host; only model-selected texts are delivered. */
export function createContentWritingSkillLibrary(): ContentWritingSkillLibrary {
  const snapshots = new Map<ContentWritingSkillName, Snapshot>();
  for (const name of CONTENT_WRITING_SKILL_NAMES) {
    const directory = fileURLToPath(new URL(`${name}/`, root)).replace(/\/$/, '');
    const files = new Map<string, string>();
    function read(path: string) {
      const full = resolve(directory, path);
      if (
        !full.startsWith(directory + sep) ||
        lstatSync(full).isSymbolicLink() ||
        realpathSync(full) !== full
      )
        throw new ContentSkillError(
          'CONTENT_SKILL_RESOURCE_DENIED',
          'Content Skill 不能引用目录之外的文件或符号链接。',
        );
      files.set(path, readFileSync(full, 'utf8'));
    }
    function scan(path: string) {
      const full = resolve(directory, path);
      if (lstatSync(full).isSymbolicLink() || realpathSync(full) !== full)
        throw new ContentSkillError(
          'CONTENT_SKILL_RESOURCE_DENIED',
          'Content Skill 参考目录不能是符号链接。',
        );
      for (const entry of readdirSync(full, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        const child = `${path}/${entry.name}`;
        if (entry.isSymbolicLink())
          throw new ContentSkillError(
            'CONTENT_SKILL_RESOURCE_DENIED',
            'Content Skill 参考文件不能是符号链接。',
          );
        if (entry.isDirectory()) scan(child);
        else if (entry.isFile() && entry.name.endsWith('.md')) read(child);
      }
    }
    try {
      read('SKILL.md');
      for (const folder of ['references', 'examples']) {
        if (readdirSync(directory).includes(folder)) scan(folder);
      }
      snapshots.set(name, { metadata: metadata(files.get('SKILL.md')!, name, files), files });
    } catch (error) {
      if (error instanceof ContentSkillError) throw error;
      throw new ContentSkillError(
        'CONTENT_SKILL_UNAVAILABLE',
        `Content 写作 Skill ${name} 缺失或无法读取。`,
      );
    }
  }
  const snapshot = (name: ContentWritingSkillName) => {
    const value = snapshots.get(name);
    if (!value)
      throw new ContentSkillError('CONTENT_SKILL_UNKNOWN', '未配置该 Content 写作 Skill。');
    return value;
  };
  return {
    getCatalog: () => [...snapshots.values()].map((value) => ({ ...value.metadata })),
    load(name) {
      const value = snapshot(name);
      return {
        metadata: { ...value.metadata },
        instructions: value.files.get('SKILL.md')!,
        resources: [...value.files]
          .filter(([path]) => path !== 'SKILL.md')
          .map(([path, body]) => ({ path, contentSha256: digest(body) })),
      };
    },
    readResource(name, path) {
      if (
        !/^(?:references|examples)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.md$/.test(path) ||
        path.split('/').some((part) => part === '..' || part === '.')
      )
        throw new ContentSkillError(
          'CONTENT_SKILL_RESOURCE_DENIED',
          '只允许读取 Skill 内已登记的 Markdown 参考文件。',
        );
      const body = snapshot(name).files.get(path);
      if (body === undefined)
        throw new ContentSkillError(
          'CONTENT_SKILL_RESOURCE_UNAVAILABLE',
          '该 Skill 参考文件不存在；不得假装已经读取。',
        );
      return body;
    },
  };
}

export function getContentWritingSkillMetadata() {
  return createContentWritingSkillLibrary().getCatalog();
}
export function loadContentWritingSkill(name: ContentWritingSkillName) {
  return createContentWritingSkillLibrary().load(name);
}
export function loadContentWritingSkillResource(name: ContentWritingSkillName, path: string) {
  return createContentWritingSkillLibrary().readResource(name, path);
}

/** Preload the same complete platform policy and reference as Review. */
export function loadContentSharedStandard(): {
  metadata: ContentSharedStandard;
  instructions: string;
} {
  const policy = loadDouyinPolicySkill();
  return { metadata: { ...policy.metadata }, instructions: policy.instructions };
}

export function contentSkillRecord(metadata: ContentWritingSkillMetadata): ContentLoadedSkill {
  return {
    name: metadata.name,
    version: metadata.version,
    contentSha256: metadata.contentSha256,
    resources: [],
  };
}
