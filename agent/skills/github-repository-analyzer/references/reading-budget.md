# Dynamic Reading Budget — strategy and control contract

## Intent

Prioritize **information gain per unit of read cost**, not breadth of repository coverage. Maintain a bounded context footprint, with explicit evidence quality and a reason to read each next file. A file-ranking score is merely a navigation hint.

## Modes, tranches and hard caps

| Mode | Initial soft tranche (files / lines / estimated tokens) | Expansion step | Hard ceiling (files / lines / estimated tokens / minutes) |
|---|---|---|---|
| quick | 3 / 240 / 1,500 | +2 / +200 / +1,200 | 6 / 600 / 4,000 / 10 |
| standard | 7 / 700 / 6,000 | +5 / +600 / +4,000 | 20 / 2,400 / 16,000 / 25 |
| deep | 12 / 1,500 / 9,000 | +10 / +1,400 / +9,000 | 50 / 7,000 / 45,000 / 60 |

Hard ceilings apply to the **reading-budget.mjs tool's returned content**, not overall SDK context usage. Script's `estimated_tokens = ceil(UTF-8 output bytes / 4)`. This is a planning proxy, not accurate tokenization or provider cost accounting. Total SDK tokens, runtime costs and outbound web retrievals must be measured by the Agent runner separately where possible. Elapsed time is tracked from budget initialization; CLI checks elapsed time on each budgeted operation, but cannot interrupt ongoing external calls.

Custom ceilings may be set only at initialization via `--max-files`, `--max-lines`, `--max-tokens`, `--max-minutes`. The initial soft tranche is clamped to those caps. The Agent should also honor tighter calling environment budgets.

## Candidate ranking

1. **Orient**: project README + manifests + docs index. Capture purpose, advertised behavior and build topology; label documentation claims `claimed`.
2. **Find design**: architecture / ADR / design docs and diagrams, if present. A missing architecture document is not evidence of missing architecture; reconstruct with entry points, imports and call edges.
3. **Locate actual control points**: CLI/HTTP/service entry, orchestrator, module boundaries, tool/SDK adapters.
4. **Trace question-specific path**: follow invoked symbols and data flow; prefer files with direct causal relevance. Read slices (usually 30–90 lines) instead of entire files.
5. **Verify important details**: selected tests and error paths; separate test existence from tests passing. Corroborate current external claims (metrics/issues/releases) only when relevant.

The metadata index is independent of the display sample: at most 50,000 safe file entries, 10,000 directories, and the configured depth. Reaching any cap is explicit in `index_coverage`; the directory/file index is not source evidence. The display sample is selected across top-level branches, prioritizing source/manifests within branches, rather than stopping in the first large documentation subtree.

The `init` tool ranks indexed paths using starting weights: README 100, architecture docs 95, manifest 72, entrypoint 68, markdown docs 42, implementation 35, tests 32, other 8. Implementation/architecture/security goals add 80 to source entries/implementations. Goal/path matches add up to 40; files over 150KB incur a penalty. Partially read implementations receive a continuation preference. These are navigation hints, not proof of importance or a command to read every line.

`read_progress` merges actual successful read ranges and reports `totalLines`, `complete` and `nextUnread`. A partial read never removes the file from candidates. An absent range in an older ledger is not assumed covered. Continue only relevant method windows; imports alone do not establish the implementation.

Search accepts optional `--path` (safe repository directory/file) and `--cursor`. Omit path for the root. A page examines at most 1,000 indexed files and returns at most the requested matches. The coverage line reports `complete`, `indexComplete`, skipped files and `nextCursor`; it preserves continuation within a file, so hitting the match cap does not skip remaining matching lines. Continue using only the exact issued cursor and the same query/scope. Zero hits with incomplete coverage mean the search is incomplete, not that the symbol is absent. Narrow scope can discover files outside a capped root index. All returned search text is still metered under the existing reading budget.


## The decision loop

For each candidate read, ask:

- **Research question:** Which numbered question does it answer?
- **Uncertainty:** Which current statement is `claimed`, `inferred`, or `unknown`?
- **Expected evidence:** What symbol, call edge, branch or test would upgrade confidence?
- **Cost:** Will this read remain within the *current tranche* and *hard ceiling*?
- **Stop benefit:** If found, could we stop or choose a narrow next source path?

Prioritize according to `impact × uncertainty × likelihood of useful evidence ÷ expected cost` (qualitative, not an arbitrary numeric confidence score). Do not read source just because it exists or seems impressive.

### Tranche expansion policy

Require all of:

- A **high-impact** unanswered research question materially affects the output.
- A concrete new lead exists (call site, named symbol, conflicting doc claim, or representative test).
- Another read plausibly resolves uncertainty; otherwise record a limitation instead.
- Hard ceiling and elapsed time permit it.

Call `expand --impact high --question ... --reason ...`. Script records justification and grants one small additional tranche; it never raises hard ceilings. If no clear lead, terminate and downgrade the statement.

### Stop conditions

Stop immediately when any occurs:

- Main research questions have evidence at an appropriate level for the requested depth; expected marginal learning is low.
- No credible implementation path is accessible, or repeated reads are not resolving uncertainty.
- A hard file, line, estimated-token or elapsed-time limit is hit.
- Repo is inaccessible, evidence too incomplete, or further investigation requires executing untrusted code without authorization.

When stopped: include `coverage`, commit, spent budget, `stop_reason`, key unknowns, whether scan was sampled/truncated, and statements NOT to promote to verified. Do not silently extrapolate from the sample.

## CLI recipe

```bash
node scripts/repo-scan.mjs --repo /path/to/repo --mode standard --out /tmp/research
node scripts/reading-budget.mjs init --snapshot /tmp/research/snapshot.json \
  --out /tmp/research/budget.json --goal 'Agent调度、架构、核心功能'
node scripts/reading-budget.mjs status --state /tmp/research/budget.json
node scripts/reading-budget.mjs read --state /tmp/research/budget.json \
  --path README.md --start 1 --end 60
node scripts/reading-budget.mjs search --state /tmp/research/budget.json \
  --query dispatch --path path/to/source-directory --max-matches 10
node scripts/reading-budget.mjs expand --state /tmp/research/budget.json \
  --impact high --question 'dispatch如何保证隔离？' --reason '定位到任务分发入口，需追踪子函数'
```

The `read` and `search` commands **refuse** operations that exceed the current tranche or the hard ceiling, enforce safe source paths, and pin to the repository commit when available. They record unique file count, returned line count, estimated output token volume and calls. Search counts matched output lines; internal search scanning is bounded but does not add file count. Re-reading a source window still costs tokens and lines. The ledger is not a complete audit of other retrieval tools. Run `status` at conclusion and copy the relevant summary into the report.

## Example: OpenCodeReview

Question: “Is multi-Agent review really concurrent, and how is its source context selected?”

- First read README + official architecture explanation: `claimed` concurrency.
- Rank and inspect agent dispatch orchestration: find goroutine/task launch site and result collection.
- Trace grouping/selection modules only if they answer file selection and context questions.
- Inspect a representative test or error/retry path to qualify reliability, if within budget.
- If no precise source confirms a performance benchmark, report it as **project-authored claim**, not an independently reproduced result.

If initial tranche establishes the relevant calls, stop. If dispatch behavior remains uncertain but a concrete callee is found, justify one expansion instead of exploring every source file.
