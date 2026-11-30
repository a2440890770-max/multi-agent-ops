# Progressive repository analysis playbook

## Quick: orientation

1. Record repo identity + commit. State only what can be observed.
2. Read the README and docs index (purpose, advertised features, examples, license).
3. Classify the file tree by package/domain. Inspect manifests (`package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`, etc.).
4. Distinguish **advertised** capabilities from **implemented** ones.
5. Produce 100–300 word explanation, top stack entries and 3 things to verify next.

## Standard: verify mechanisms

1. Identify true entry points (CLI, HTTP handler, SDK export, job/worker), not simply a file named `main`.
2. Choose up to ~3 highest-impact features; search for API routes, exported symbols, invocations and tests.
3. Trace request -> orchestration -> core operation -> storage/external API -> result/error.
4. Check configuration, persistent state, authentication boundaries, retries and async execution where relevant.
5. Note proof levels for every significant statement. Produce an architecture overview and references to exact source lines.

## Deep: focused source research

1. Confirm a specific investigation goal. Pick 1–2 call chains, not all modules.
2. Trace implemented flows end to end. Identify branch/error handling, concurrency, transaction and caching boundaries, and conditions under which claims may fail.
3. Compare docs with code for contradictions. Inspect representative CI workflows and tests for *coverage indications*, not pass rates.
4. For projects with active remote access, corroborate maintenance via dated commits/releases/issues; if inaccessible, explicitly say unknown.
5. Identify reusable patterns, integration costs, and interfaces, with evidence links; propose experiments rather than making untested performance claims.

## What to read first

- JavaScript / TypeScript: `package.json`, `tsconfig.json`, `src/index.ts`, `src/main.ts`, `src/server.ts`, exported modules, test configs.
- Python: `pyproject.toml`, `setup.py`, `__main__.py`, `src/`, `tests/`.
- Go: `go.mod`, `cmd/`, `internal/`.
- Rust: `Cargo.toml`, `src/main.rs`, `src/lib.rs`.
- Monorepos: workspaces, root tooling, app/service packages, shared contracts; avoid generated output.

## Evidence wording

- `verified`: “源码 X 在 ... 调用了 ...”（源码证实，精确到代码范围）
- `claimed`: “README 声称支持 ...”（尚未独立验证）
- `inferred`: “从模块 A/B 的关联推测 ...，尚未追踪完整路径”（附依据）
- `unknown`: “当前未找到 ... 的实现/证据”（不等于该能力绝对不存在）

## Goal-aware file ranking and context control

Initialize the `reading-budget.mjs` ledger immediately after `repo-scan` and inspect its ranked candidates. The ranking uses README, architecture docs, manifests, entrypoints, goal words and small-file preference; override it when a concrete source call edge provides stronger relevance. Read `references/reading-budget.md` before any tranche expansion. The source list is bounded, so absence in a sampled file map is not proof of absence from the repository. Use the budgeted `read` and `search` commands for tracked source retrieval.

## Escalation

If the repo is larger than the scan cap, first identify the packages likely answering the user question. Use targeted symbol searching and source windows. When source access or credentials fail, explain the limitation and never replace missing source evidence with assumption.
