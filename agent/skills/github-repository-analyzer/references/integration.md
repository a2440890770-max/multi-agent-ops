# Claude Agent SDK / OpenClaw integration

## Installation

Copy the `github-repository-analyzer` folder to your Research Agent's configured skills directory. Common Claude Code / Claude Agent SDK project layout: `.claude/skills/github-repository-analyzer/`; common OpenClaw user layout: `~/.openclaw/skills/github-repository-analyzer/`. Verify the actual skill-loading configuration of your installed agent runtime. Do not assume a directory copy alone activates the skill.

Dependencies: Node.js 20+; Git and outbound GitHub access for remote repositories. No third-party npm packages required.

Run a local smoke test from the skill directory:

```bash
node --test tests/smoke.test.mjs
```

To study a repository in Standard mode, ask Research Agent:

> 用 github-repository-analyzer 的 standard 模式分析 https://github.com/owner/repo，重点回答项目用途、核心功能、技术架构，并给出可复核的源码证据；分别标记 verified、claimed、inferred、unknown，生成 report.json 和 report.md。

Route results through `content_handoff` when Content Agent needs source-backed material. Ask Research Agent for targeted verification if a content draft would introduce unsupported claims.

Remote cloning only handles public repositories accessible to Git; private repository access is subject to explicit permission and configured authentication. Remote scans also request GitHub repository metadata for Star count and primary language, recording source and capture time. Failed requests preserve null values and a missing reason; local scans do not infer popularity or primary language from sampled files. Issues, PRs and release cadence are not queried.


## Dynamic reading budget integration

After `repo-scan` writes `snapshot.json`, call `reading-budget.mjs init` with the exact `snapshot.json` and a goal-specific research question. Use its `status`, `read`, `search` and `expand` operations instead of untracked bulk file reads. This script meters its own outputs; it does **not** replace Claude Agent SDK's `maxTurns`, tool permissions, global token accounting or Temporal workflow deadlines. Configure those independently.

If a user already has this Skill installed, replace the existing Skill **after backing it up**; keep the original `github-repository-analyzer` name and ensure `.claude/skills` points to the updated folder. The sandbox creation of an updated Skill does not automatically modify a user's macOS project.

## Multi-Agent Ops host adapter

The application loads this Skill and its references explicitly, fingerprints the bundled scripts, and executes only the fixed `repo-scan`, `reading-budget`, `validate-report`, and `render-report` entry points. The model selects bounded read/search/expand operations and returns a report, not a shell command. `RepositoryScan`, `RepositoryRead`, and `RepositorySearch` are host audit labels, not general SDK tools. Existing WebFetch README restrictions remain on the legacy collection path.

`sourcePlan.repositoryAnalysis` selects depth and optional reading caps independently of `readme_only` / `provided` (legacy names for supplemental material choice). The host uses `standard` for new authorizations. A complete README is not a prerequisite for this path.

The application report action also returns `answers: [{questionId, findingIndexes, gap}]` and `stopReason`. Indexes are zero-based references to report findings. Each authorized question appears exactly once; an unresolved question carries a concrete gap. These adapter fields are outside the standalone report 1.0 document.

The host reserves a bounded part of the existing turn limit for report validation. After a candidate report fails, return `repair` with `patches: [{path, value}]`, using dot paths from the host's `issues` list. Replace only those fields or their descendants; do not regenerate the report, reorder findings, or change valid siblings. Fix all listed issues together where possible. The host retains and revalidates the candidate and records diagnostics. These corrections are bounded by the configured output-attempt limit.

Reading errors include a stable code and, for budget limits, usage, requested cost, remaining allowance and a conservative `suggestedEnd` when a smaller read fits. Adjust the range or justify a tranche expansion; do not repeat an unchanged rejected request. Continuous windows from the same repository, commit and file may jointly support a citation; the host splits it into traceable excerpts, rejecting any unread gap.

Only actually read source windows can become evidence. The host assigns source/material/claim IDs, converts references into the application `extraction.repositoryAnalysis` contract, and links Content handoff items to claims. Unlinked narrative handoff strings do not become new facts. Read budget measurements are host-owned and distinct from model usage and money. Static source verification never asserts tests or benchmarks were executed. Reports are retained under the configured research root in `repository-reports/<task-attempt-authorization-hash>/report.json` and `report.md`; temporary checkouts are removed.

The backend keeps the complete accepted research result in the database. Content input 2.0 contains a self-contained `contentHandoff`, writing requirements and policy; it does not carry `researchResult`, materials, tool calls, reading budgets or the full analysis. Selected conclusions retain their verification status, caveats, premise claims and supporting/refuting excerpts. Review obtains the full research result separately from storage. Revision input contains the previous content and actual review issues without embedding the review's full research package. Content input 1.0 is no longer supported; existing historical records are not rewritten.


## Navigation protocol 1.2.0

Snapshot `file_map` remains a bounded display sample; `file_index` and `index_coverage` provide a separate bounded metadata index. `directory_map` gives top-level branch hints. These fields only guide navigation and never constitute read evidence. Source lookup and sampling contain no repository-specific paths.

A search action accepts optional `path` and `cursor`. The host passes both to the fixed budget script and records the query, scope and cursor in its audit label. Read the coverage line and follow the exact returned cursor or narrow the directory; root searches omit path. Search remains a clue until an actual source window is read. Budget `read_progress` and candidate `nextUnread` retain partial files, merge adjacent/overlapping windows, and do not imply that reading imports answered a core implementation question.

New authorizations freeze this version and its resource fingerprint; historical authorizations/results are not rewritten. Read/time caps, high-effort thinking, evidence binding and strict report validation continue to apply.
