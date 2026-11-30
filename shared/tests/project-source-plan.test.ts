import assert from 'node:assert/strict';
import test from 'node:test';
import { ProjectSourcePlanSchema } from '../src/index.js';
const plan = {
  mode: 'provided' as const,
  materials: [
    {
      clientRef: 'one',
      label: '视频',
      text: null,
      sourceUrl: 'https://www.bilibili.com/video/BV1test',
      confirmFirstHand: false,
    },
  ],
  readmeText: null,
  skipSourceIds: [],
  continueWithAvailable: false,
};
test('显式资料仅允许 B 站和小红书视频，拒绝其他站点、凭据和端口', () => {
  for (const sourceUrl of [
    'https://www.bilibili.com/video/BV1test',
    'https://b23.tv/abc',
    'https://www.xiaohongshu.com/explore/test',
    'https://xhslink.com/abc',
  ])
    assert.ok(
      ProjectSourcePlanSchema.safeParse({
        ...plan,
        materials: [{ ...plan.materials[0], sourceUrl }],
      }).success,
    );
  for (const sourceUrl of [
    'https://www.douyin.com/video/123',
    'https://bilibili.com.evil.example/video/1',
    'https://user:password@bilibili.com/video/1',
    'https://bilibili.com:8443/video/1',
    'http://bilibili.com/video/1',
    'https://127.0.0.1/',
  ])
    assert.equal(
      ProjectSourcePlanSchema.safeParse({
        ...plan,
        materials: [{ ...plan.materials[0], sourceUrl }],
      }).success,
      false,
    );
});
test('仅 README 模式不能夹带补充材料，也不接受额外工具授权或伪造已保存的记录', () => {
  assert.equal(ProjectSourcePlanSchema.safeParse({ ...plan, mode: 'readme_only' }).success, false);
  assert.equal(ProjectSourcePlanSchema.safeParse({ ...plan, tools: ['WebSearch'] }).success, false);
  assert.equal(ProjectSourcePlanSchema.safeParse({ ...plan, records: [] }).success, false);
  assert.equal(
    ProjectSourcePlanSchema.safeParse({
      ...plan,
      materials: [plan.materials[0], plan.materials[0]],
    }).success,
    false,
  );
});
