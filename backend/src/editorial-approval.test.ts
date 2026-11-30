import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import type { Approval, ContentPlan, ReviewCycle } from '@multi-agent-ops/shared';
import { contentApprovalIssues, planRecheckEligible, reviewEligible } from './manual-review.js';

const plan = JSON.parse(
  readFileSync(new URL('../../shared/tests/fixtures/review.json', import.meta.url), 'utf8'),
).content.plan as ContentPlan;
test('图文策划审核检查标题和正文的禁止词，保留策划的长度规则', () => {
  const p = { ...structuredClone(plan), body: '内容'.repeat(200) };
  assert.equal(contentApprovalIssues({ body: p.body, plan: p }, []).length, 0);
  assert.equal(contentApprovalIssues({ body: p.body }, []).length, 1);
  assert.equal(contentApprovalIssues({ body: p.body, plan: p }, ['内容']).length, 1);
  p.title = '禁止标题';
  assert.equal(contentApprovalIssues({ body: p.body, plan: p }, ['禁止标题']).length, 1);
});
test('自动周期批准只看当前版本最后审核，旧阻断保留且 manual_required 不可放行', () => {
  const record = {
    id: 'review-current',
    cycleId: 'cycle',
    contentVersionId: 'current',
    outcome: 'pass' as const,
    checks: [],
    blockingIssues: [],
    scores: [],
    sourceRefs: [],
    createdAt: '2026-11-12T00:00:00Z',
  };
  const cycle: ReviewCycle = {
    id: 'cycle',
    taskId: 'task',
    attemptId: 'attempt',
    trigger: 'initial_generation',
    inputVersionId: 'initial',
    currentVersionId: 'current',
    status: 'completed',
    records: [
      {
        ...record,
        id: 'review-old',
        contentVersionId: 'initial',
        outcome: 'changes_required',
        blockingIssues: [{ id: 'old', kind: 'factual', message: '旧阻断', resolved: false }],
      },
      record,
    ],
    requestedBy: 'member',
    configVersion: 1,
    createdAt: record.createdAt,
    finishedAt: record.createdAt,
    error: null,
  };
  assert.equal(reviewEligible(cycle), true);
  const content = {
    id: 'current',
    body: plan.body,
    contentHash: 'a'.repeat(64),
    plan,
    planHash: 'b'.repeat(64),
  };
  const approval: Approval = {
    id: 'approval',
    taskId: 'task',
    accountId: 'account',
    contentVersionId: 'current',
    contentHash: content.contentHash,
    planHash: content.planHash,
    reviewCycleId: 'cycle',
    status: 'invalidated',
    approvedBy: 'member',
    approvedAt: record.createdAt,
    invalidatedAt: record.createdAt,
    invalidatedReason: '账号变更',
  };
  assert.equal(planRecheckEligible(content, approval, cycle), true);
  assert.equal(planRecheckEligible({ ...content, id: 'different' }, approval, cycle), false);
  assert.equal(planRecheckEligible({ ...content, planHash: 'changed' }, approval, cycle), false);
  assert.equal(planRecheckEligible(content, { ...approval, status: 'approved' }, cycle), false);
  assert.equal(planRecheckEligible(content, null, cycle), false);
  assert.equal(cycle.records[0]!.blockingIssues.length, 1);
  cycle.records[1] = { ...record, outcome: 'manual_required' };
  assert.equal(reviewEligible(cycle), false);
  assert.equal(planRecheckEligible(content, approval, cycle), false);
  cycle.records[1] = { ...record, contentVersionId: 'other' };
  assert.equal(reviewEligible(cycle), false);
});
