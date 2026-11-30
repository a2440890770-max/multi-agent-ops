import assert from 'node:assert/strict';
import test from 'node:test';
import { maskSensitiveData, redactText } from './redaction.js';

test('密钥与 Bearer 令牌在文本里被替换，而不是整段丢弃', () => {
  const text =
    'sk-lf-b7928f5f-f313-47aa-b965-8428cff3a15b pk-lf-a0800dc1-98a1-4fb7-be10-b15a4e8bceaf Authorization: Bearer abc.def-123';
  const redacted = redactText(text);
  assert.equal(redacted.includes('sk-lf-b7928f5f'), false);
  assert.equal(redacted.includes('pk-lf-a0800dc1'), false);
  assert.equal(redacted.includes('abc.def-123'), false);
  assert.match(redacted, /\[redacted:secret-key\]/);
  assert.match(redacted, /Bearer \[redacted\]/);
});

test('嵌套对象与数组按值递归脱敏，非字符串原样保留', () => {
  const masked = maskSensitiveData({
    data: {
      note: 'token=sk-lf-1234567890',
      count: 3,
      nested: [{ auth: 'ANTHROPIC_AUTH_TOKEN=secret-value' }],
    },
  }) as { note: string; count: number; nested: Array<{ auth: string }> };
  assert.equal(masked.note.includes('sk-lf-1234567890'), false);
  assert.equal(masked.count, 3);
  assert.equal(masked.nested[0]?.auth, 'ANTHROPIC_AUTH_TOKEN=[redacted]');
});

test('超深层级被截断，避免单条 span 被异常结构撑爆', () => {
  let value: unknown = 'leaf';
  for (let index = 0; index < 10; index += 1) value = { child: value };
  const masked = JSON.stringify(maskSensitiveData({ data: value }));
  assert.match(masked, /truncated:depth/);
});
