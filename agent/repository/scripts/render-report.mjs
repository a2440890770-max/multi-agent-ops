#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from './lib/common.mjs';
function main() {
  const a = parseArgs(process.argv.slice(2));
  if (!a.report || !a.out) throw new Error('Usage: --report report.json --out report.md');
  const r = JSON.parse(fs.readFileSync(a.report, 'utf8'));
  const asText = (x) => (typeof x === 'string' ? x : '');
  const bullets = (arr) =>
    Array.isArray(arr) && arr.length
      ? arr.map((s) => `- ${asText(s)}`).join('\n')
      : '- 暂无充分证据';
  const evidence = (e) => {
    if (!Array.isArray(e) || !e.length) return '无';
    return e
      .map(
        (v) =>
          `\`${v.path}:L${v.line_start}-L${v.line_end}${v.commit ? ' @ ' + v.commit.slice(0, 12) : ' @ unpinned'}\``,
      )
      .join(', ');
  };
  const blocks = [];
  blocks.push(`# ${r.repository?.name || 'Repository'} — GitHub 项目研究报告`);
  blocks.push(
    `> 模式：${r.repository?.mode || 'unknown'} | Commit：${r.repository?.commit || '未固定'} | 日期：${r.repository?.analyzed_at || '未知'}`,
  );
  blocks.push(
    '## 一句话概括',
    asText(r.summary?.one_liner),
    '## 项目定位',
    asText(r.summary?.purpose),
    '**目标用户：** ' + asText(r.summary?.target_users),
  );
  blocks.push('## 技术栈');
  if (!r.tech_stack?.length) blocks.push('暂无已核验项');
  else
    for (const t of r.tech_stack)
      blocks.push(
        `- **${t.technology}**（${t.confidence}）：${t.role || '未说明'}；证据：${evidence(t.evidence)}`,
      );
  blocks.push('## 核心架构', asText(r.architecture?.overview));
  for (const m of r.architecture?.modules || [])
    blocks.push(`- **${m.name}**：${m.responsibility}；证据：${evidence(m.evidence)}`);
  blocks.push('## 核心发现（按证据等级标记）');
  for (const f of r.findings || [])
    blocks.push(
      `### [${f.status}] ${f.claim}\n${f.rationale ? `依据/推断：${f.rationale}\n` : ''}证据：${evidence(f.evidence)}`,
    );
  blocks.push(
    '## 值得借鉴的设计',
    bullets(r.strengths),
    '## 工程风险',
    bullets(r.risks),
    '## 未确认的问题',
    bullets(r.unknowns),
  );
  blocks.push('## Content Agent Handoff');
  blocks.push(`**目标读者：** ${asText(r.content_handoff?.audience)}`);
  const positioning = r.content_handoff?.positioning;
  if (positioning)
    blocks.push(
      '**写作定位**',
      asText(positioning.description),
      `解决问题：${asText(positioning.problem)}`,
      `输入：${asText(positioning.inputs) || '尚未核实'}；输出：${asText(positioning.outputs) || '尚未核实'}`,
    );
  for (const h of r.content_handoff?.highlights || [])
    blocks.push(
      `### ${asText(h.title)}`,
      `机制：${asText(h.mechanism)}`,
      `优势：${asText(h.advantage)}`,
      `读者价值：${asText(h.readerValue)}`,
    );
  blocks.push('**可引用观点**', bullets(r.content_handoff?.key_takeaways));
  blocks.push('**可复用设计**', bullets(r.content_handoff?.reusable_ideas));
  blocks.push('**不得直接宣称**', bullets(r.content_handoff?.do_not_claim));
  if (r.reading_budget) {
    const b = r.reading_budget;
    blocks.push(
      '## 阅读预算与覆盖',
      `模式：${asText(b.mode)}；文件：${b.files_read ?? '未知'}；行数：${b.lines_returned ?? '未知'}；估算输出 Token：${b.estimated_tokens ?? '未知'}；读取调用：${b.read_calls ?? '未知'}；扩张次数：${b.expansions ?? '未知'}；用时（分钟）：${b.elapsed_minutes ?? '未知'}`,
    );
    blocks.push(
      `**停止原因：** ${asText(b.stop_reason)}`,
      `**覆盖提醒：** ${asText(b.coverage_note)}`,
    );
  }
  blocks.push('## 研究局限', bullets(r.limitations));
  fs.mkdirSync(path.dirname(path.resolve(a.out)), { recursive: true });
  fs.writeFileSync(a.out, blocks.join('\n\n') + '\n', 'utf8');
  console.log(`Wrote ${path.resolve(a.out)}`);
}
try {
  main();
} catch (e) {
  console.error(`[render-report] ${e.message}`);
  process.exitCode = 1;
}
