import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readAgentConfiguration } from './agent-execution-config.js';
import { researchSourcePromptVersion } from '@multi-agent-ops/shared';

test('Research 授权冻结版本取自实际 agent.md，源资料工作流沿用同一角色指纹', () => {
  const role = readFileSync(
    new URL('../../agent/src/agents/research/agent.md', import.meta.url),
    'utf8',
  ).trim();
  const config = readAgentConfiguration({
    TASK_RESEARCH_ENABLED: 'true',
    TASK_WEB_REQUEST_MICROS_CNY: '5000',
    TASK_MODEL_PRICING_VERSION: 'offline',
    TASK_MODEL_INPUT_MICROS_CNY_PER_MILLION: '2000000',
    TASK_MODEL_OUTPUT_MICROS_CNY_PER_MILLION: '8000000',
  });
  const version = `research-v10:sha256:${createHash('sha256').update(role).digest('hex')}`;
  assert.equal(config.research!.policy.promptVersion, version);
  assert.equal(researchSourcePromptVersion(version), `${version}:sources-v3`);
});
