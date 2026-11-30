# GitHub Repository Analyzer

This directory contains the `github-repository-analyzer` Skill, version `1.2.0`. The host freezes the Skill resources and their content hash as part of Research authorization. The repository scanning scripts are support resources; they do not grant the model filesystem, shell, or network access.

## Execution Modes

- **README-only:** the host supplies a bounded README excerpt. Analyze only that text, do not follow links or inspect repository files.
- **Repository analysis:** source scanning is available only when the frozen authorization explicitly includes `sourcePlan.repositoryAnalysis`. The host applies the authorized read budget and records inspected files, lines, and commit.

Node.js >=20 is required for the repository scanning scripts. Git/network access is required only when the host performs a remote checkout. Target project dependencies are never installed or executed.

## Local Validation

```bash
node --test tests/smoke.test.mjs
node scripts/repo-scan.mjs --repo /path/to/local/repo --mode standard --out /tmp/research
node scripts/reading-budget.mjs init --snapshot /tmp/research/snapshot.json \
  --out /tmp/research/budget.json --mode standard --goal 'project architecture and key call paths'
node scripts/reading-budget.mjs status --state /tmp/research/budget.json
node scripts/reading-budget.mjs read --state /tmp/research/budget.json --path README.md --start 1 --end 30
```

See `SKILL.md` and `references/reading-budget.md` for script details. Token estimates are approximate and do not represent billed model usage. Evaluation cases describe expected behavior; they are not evidence of live SDK runs.

Version 1.2.0 separates bounded metadata indexing from the model-facing sample, adds directory-scoped paginated search with explicit coverage, and retains line-level progress for partial source reads. Reading hard caps and proof requirements are unchanged.
