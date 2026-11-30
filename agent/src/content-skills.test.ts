import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  CONTENT_WRITING_SKILL_NAMES,
  ContentSkillError,
  createContentWritingSkillLibrary,
  getContentWritingSkillMetadata,
  loadContentSharedStandard,
  type ContentWritingSkillName,
} from './agents/content/index.js';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
test('五个 Content Skill 的目录和正文与当前文件一致，分页 Skill 已解绑', () => {
  const library = createContentWritingSkillLibrary();
  assert.deepEqual(
    library.getCatalog().map((item) => item.name),
    [...CONTENT_WRITING_SKILL_NAMES],
  );
  assert.throws(
    () => library.load('skill-carousel-planner' as ContentWritingSkillName),
    (error: unknown) =>
      error instanceof ContentSkillError && error.code === 'CONTENT_SKILL_UNKNOWN',
  );
  for (const item of library.getCatalog()) {
    assert.ok(item.description.length > 0);
    assert.equal('instructions' in item, false);
    const loaded = library.load(item.name);
    assert.equal(
      loaded.instructions,
      readFileSync(new URL(`../skills/${item.name}/SKILL.md`, import.meta.url), 'utf8'),
    );
    assert.equal(hash(loaded.instructions), item.contentSha256);
    for (const resource of loaded.resources)
      assert.equal(hash(library.readResource(item.name, resource.path)), resource.contentSha256);
  }
  assert.equal(library.getCatalog().find((item) => item.name === 'humanizer')!.version, '4.0.0');
  const writer = library.load('github-project-writer');
  assert.deepEqual(
    writer.resources.map((resource) => resource.path),
    ['references/writing-examples.md'],
  );
  const example = library.readResource('github-project-writer', 'references/writing-examples.md');
  assert.ok(example.includes('本日Github热榜｜OpenCodeReview'));
  assert.ok(writer.instructions.includes('标题字段固定为：`本日Github热榜`'));
  assert.ok(writer.instructions.includes('不是新项目的证据来源'));
});
test('同次 Skill 快照及返回元数据相互隔离，不把外部修改当成已读内容', () => {
  const library = createContentWritingSkillLibrary();
  const catalog = library.getCatalog();
  catalog[0]!.description = 'changed';
  const loaded = library.load('text-polisher');
  loaded.metadata.version = 'changed';
  loaded.resources.length = 0;
  assert.notEqual(library.getCatalog()[0]!.description, 'changed');
  assert.notEqual(library.load('text-polisher').metadata.version, 'changed');
  assert.ok(library.load('text-polisher').resources.length > 0);
  assert.equal(getContentWritingSkillMetadata().length, 5);
});
test('只允许该 Skill 内实际存在的 Markdown 资源，缺失案例不伪造成功', () => {
  const library = createContentWritingSkillLibrary();
  for (const path of [
    '/etc/passwd',
    '../humanizer/SKILL.md',
    'references/../SKILL.md',
    'references/%2e%2e/a.md',
    'references\\checklist.md',
    'scripts/promotion.py',
    'README.md',
  ])
    assert.throws(
      () => library.readResource('text-polisher', path),
      (error: unknown) =>
        error instanceof ContentSkillError && error.code === 'CONTENT_SKILL_RESOURCE_DENIED',
    );
  assert.throws(
    () => library.readResource('text-polisher', 'references/absent.md'),
    (error: unknown) =>
      error instanceof ContentSkillError && error.code === 'CONTENT_SKILL_RESOURCE_UNAVAILABLE',
  );
  assert.throws(
    () => library.load('unknown' as ContentWritingSkillName),
    (error: unknown) =>
      error instanceof ContentSkillError && error.code === 'CONTENT_SKILL_UNKNOWN',
  );
});
test('共享规范完整加载 douyin-policy，包含摘要而非仅入口', () => {
  const standard = loadContentSharedStandard();
  assert.equal(standard.metadata.name, 'douyin-policy');
  assert.match(standard.metadata.version, /^sha256:[a-f0-9]{64}$/);
  assert.equal(hash(standard.instructions), standard.metadata.contentSha256);
  assert.ok(
    standard.instructions.includes(
      readFileSync(
        new URL('../share-skills/douyin-policy/references/rule-summary.md', import.meta.url),
        'utf8',
      ),
    ),
  );
});
