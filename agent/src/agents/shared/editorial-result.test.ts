import assert from 'node:assert/strict';
import test from 'node:test';
import { parseEditorialResultText } from './editorial-workflow.js';

const result = { schemaVersion: '1.0', outcome: 'needs_materials', problems: [] };

test('模型结束消息可用纯 JSON 或代码围栏包裹的报告', () => {
  assert.deepEqual(parseEditorialResultText(JSON.stringify(result)), result);
  assert.deepEqual(
    parseEditorialResultText(`\`\`\`json\n${JSON.stringify(result, null, 2)}\n\`\`\``),
    result,
  );
  assert.deepEqual(parseEditorialResultText(`\`\`\`\n${JSON.stringify(result)}\n\`\`\``), result);
  assert.deepEqual(parseEditorialResultText(`\uFEFF${JSON.stringify(result)}`), result);
});

test('模型结束消息在 JSON 前后附加说明时提取平衡的 JSON 值', () => {
  const json = JSON.stringify(result);
  assert.deepEqual(parseEditorialResultText(`结果如下。\n${json}\n同步说明：无。`), result);
  assert.deepEqual(
    parseEditorialResultText(
      `说明里提到 {不是结果} 的写法。\n${JSON.stringify({ ...result, problems: [{ description: '括号 { 在字符串内 }', relatedRefs: [] }] })}`,
    ),
    { ...result, problems: [{ description: '括号 { 在字符串内 }', relatedRefs: [] }] },
  );
  assert.deepEqual(parseEditorialResultText(`\`\`\`json\n${json}\n\`\`\`\n附加说明`), result);
});

test('没有可解析 JSON 的结束消息仍按输出无效处理', () => {
  assert.throws(() => parseEditorialResultText('invalid-json'), SyntaxError);
  assert.throws(() => parseEditorialResultText(''), SyntaxError);
  assert.throws(() => parseEditorialResultText('{"unterminated":'), SyntaxError);
});
