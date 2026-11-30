import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ContentSharedStandardSchema } from '@multi-agent-ops/shared';
import { createContentAgentDefinition, loadContentSharedStandard } from './agents/content/index.js';
import { createReviewAgentDefinition, loadReviewPolicySkill } from './agents/review/index.js';
import {
  DouyinPolicySkillError,
  loadDouyinPolicySkill,
  parseDouyinPolicySkill,
} from './agents/shared/douyin-policy.js';

const document = readFileSync(
  new URL('../share-skills/douyin-policy/SKILL.md', import.meta.url),
  'utf8',
);
const summary = readFileSync(
  new URL('../share-skills/douyin-policy/references/rule-summary.md', import.meta.url),
  'utf8',
);

test('Content 与 Review 加载同一份完整政策正文和规则摘要，版本覆盖两个文件', () => {
  const content = loadContentSharedStandard();
  const review = loadReviewPolicySkill();
  const policy = loadDouyinPolicySkill();
  assert.equal(content.instructions, review.instructions);
  assert.equal(content.metadata.name, review.metadata.name);
  assert.equal(content.metadata.version, review.metadata.version);
  assert.equal(
    content.metadata.contentSha256,
    createHash('sha256').update(content.instructions).digest('hex'),
  );
  assert.ok(content.instructions.includes(document));
  assert.ok(content.instructions.includes(summary));
  assert.equal(policy.resources.length, 2);
  assert.ok(ContentSharedStandardSchema.safeParse(content.metadata).success);
  const c = createContentAgentDefinition({ maxTurns: 5 });
  const r = createReviewAgentDefinition({ maxTurns: 5 });
  assert.ok(c.prompt.includes(policy.instructions));
  assert.ok(r.prompt.includes(policy.instructions));
  assert.deepEqual(r.tools, []);
});

test('规则摘要更新即改变版本，已创建的 bundle 不随后续解析修改', () => {
  const original = parseDouyinPolicySkill(document, summary);
  const revised = parseDouyinPolicySkill(
    document,
    summary + '\nAdditional source clarification.\n',
  );
  assert.notEqual(original.metadata.version, revised.metadata.version);
  assert.notEqual(original.metadata.contentSha256, revised.metadata.contentSha256);
  assert.equal(original.resources[0]!.contentSha256, revised.resources[0]!.contentSha256);
  assert.notEqual(original.resources[1]!.contentSha256, revised.resources[1]!.contentSha256);
  assert.equal(original.instructions.includes('Additional source clarification.'), false);
});

test('缺少有效政策入口或规则摘要拒绝，不降级成占位标准', () => {
  for (const [entry, reference] of [
    [document, ''],
    ['', summary],
    [document.replace('name: douyin-policy', 'name: unrelated-skill'), summary],
  ]) {
    assert.throws(
      () => parseDouyinPolicySkill(entry!, reference!),
      (error: unknown) =>
        error instanceof DouyinPolicySkillError && error.code === 'DOUYIN_POLICY_INVALID',
    );
  }
});
