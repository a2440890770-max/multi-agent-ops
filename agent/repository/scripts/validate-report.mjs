#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, relativeSafe, readSourceWindow } from './lib/common.mjs';
import { execFileSync } from 'node:child_process';
const VALID = new Set(['verified', 'claimed', 'inferred', 'unknown']);
const codeFile = (p) =>
  !/\.(md|mdx|rst|txt)$/i.test(p) && !/^(README|CHANGELOG|LICENSE)(\.|$)/i.test(path.basename(p));
function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.repo || !args.report)
    throw new Error('Usage: --repo <repository-root> --report <report.json> [--strict true]');
  const root = fs.realpathSync(path.resolve(args.repo));
  const report = JSON.parse(fs.readFileSync(args.report, 'utf8'));
  const errors = [],
    warnings = [];
  for (const f of [
    'schema_version',
    'repository',
    'summary',
    'tech_stack',
    'architecture',
    'findings',
    'content_handoff',
    'limitations',
  ])
    if (!(f in report)) errors.push(`Missing field: ${f}`);
  if (report.schema_version !== '1.0') errors.push('schema_version must be 1.0');
  if (!report.repository || !['quick', 'standard', 'deep'].includes(report.repository.mode))
    errors.push('repository.mode must be quick, standard, deep');
  if (!Array.isArray(report.findings)) errors.push('findings must be an array');
  if (!Array.isArray(report.tech_stack)) errors.push('tech_stack must be an array');
  if (!Array.isArray(report.limitations)) errors.push('limitations must be an array');
  if (typeof report.summary?.one_liner !== 'string' || !report.summary.one_liner.trim())
    errors.push('summary.one_liner missing');
  const commit = report.repository?.commit ?? null;
  if (commit !== null && !/^[0-9a-f]{40,64}$/.test(commit))
    errors.push('repository.commit must be 40–64 hex characters or null');
  try {
    const actual = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (/^[a-f0-9]{40,64}$/.test(actual) && commit !== actual)
      errors.push('repository.commit does not match checked-out HEAD');
  } catch {
    /* Non-git local directory: commit may legitimately be null. */
  }
  const evidenceCheck = (e, loc) => {
    if (!e || typeof e.path !== 'string') {
      errors.push(`${loc}: invalid evidence path`);
      return false;
    }
    let source;
    try {
      source = relativeSafe(root, e.path);
    } catch (err) {
      errors.push(`${loc}: ${err.message}: ${e.path}`);
      return false;
    }
    if (
      !Number.isInteger(e.line_start) ||
      !Number.isInteger(e.line_end) ||
      e.line_start < 1 ||
      e.line_end < e.line_start ||
      e.line_end - e.line_start >= 300
    ) {
      errors.push(`${loc}: invalid line range`);
      return false;
    }
    if (e.commit !== commit) errors.push(`${loc}: evidence commit differs from report commit`);
    try {
      const { count } = readSourceWindow(source, e.line_start, e.line_end);
      if (e.line_end > count)
        errors.push(`${loc}: line_end ${e.line_end} exceeds file line count ${count}`);
    } catch (err) {
      errors.push(`${loc}: cannot inspect evidence: ${err.message}`);
    }
    return true;
  };
  if (Array.isArray(report.findings))
    report.findings.forEach((f, i) => {
      const loc = `findings[${i}]`;
      if (typeof f.claim !== 'string' || !f.claim.trim()) errors.push(`${loc}: claim required`);
      if (!VALID.has(f.status)) errors.push(`${loc}: invalid status ${f.status}`);
      if (!Array.isArray(f.evidence)) errors.push(`${loc}: evidence must be an array`);
      const es = Array.isArray(f.evidence) ? f.evidence : [];
      es.forEach((e, j) => evidenceCheck(e, `${loc}.evidence[${j}]`));
      if (f.status === 'verified' && !es.some((e) => e?.path && codeFile(e.path)))
        errors.push(`${loc}: verified claim requires code/config/test evidence`);
      if (f.status === 'claimed' && !es.some((e) => e?.path && !codeFile(e.path)))
        warnings.push(`${loc}: claimed finding lacks documentation evidence`);
      if (f.status === 'inferred' && (typeof f.rationale !== 'string' || !f.rationale.trim()))
        errors.push(`${loc}: inferred status requires rationale`);
      if (f.status === 'unknown' && !f.claim.trim())
        errors.push(`${loc}: unknown finding needs explicit gap`);
    });
  if (Array.isArray(report.tech_stack))
    report.tech_stack.forEach((t, i) => {
      if (!VALID.has(t.confidence)) errors.push(`tech_stack[${i}]: invalid confidence`);
      if (Array.isArray(t.evidence))
        t.evidence.forEach((e, j) => evidenceCheck(e, `tech_stack[${i}].evidence[${j}]`));
      if (t.confidence === 'verified' && (!Array.isArray(t.evidence) || t.evidence.length === 0))
        errors.push(`tech_stack[${i}]: verified technology requires evidence`);
    });
  if (Array.isArray(report.architecture?.modules))
    report.architecture.modules.forEach((m, i) => {
      if (Array.isArray(m.evidence))
        m.evidence.forEach((e, j) => evidenceCheck(e, `architecture.modules[${i}].evidence[${j}]`));
    });

  if (report.reading_budget !== undefined) {
    const b = report.reading_budget;
    if (!b || typeof b !== 'object' || Array.isArray(b))
      errors.push('reading_budget: expected object');
    else {
      if (!['quick', 'standard', 'deep'].includes(b.mode))
        errors.push('reading_budget.mode invalid');
      for (const k of [
        'estimated_tokens',
        'files_read',
        'lines_returned',
        'read_calls',
        'elapsed_minutes',
        'expansions',
      ])
        if (!Number.isFinite(b[k]) || b[k] < 0)
          errors.push(`reading_budget.${k}: nonnegative number required`);
      for (const k of ['stop_reason', 'coverage_note'])
        if (typeof b[k] !== 'string' || !b[k].trim())
          errors.push(`reading_budget.${k}: nonempty text required`);
      if (report.repository?.mode && b.mode !== report.repository.mode)
        errors.push('reading_budget.mode must match repository.mode');
    }
  }
  if (args.strict === 'true') {
    if (!Array.isArray(report.findings) || report.findings.length === 0)
      errors.push('strict: no findings in report');
    if (warnings.length) errors.push(...warnings.map((w) => `strict: ${w}`));
  }
  const result = {
    valid: errors.length === 0,
    errors,
    warnings,
    findings: report.findings?.length || 0,
  };
  console.log(JSON.stringify(result, null, 2));
  if (errors.length) process.exitCode = 1;
}
try {
  main();
} catch (e) {
  console.error(`[validate-report] ${e.message}`);
  process.exitCode = 1;
}
