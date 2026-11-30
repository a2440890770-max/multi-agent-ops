# Report contract (`report.json`)

A report is authored by the Research Agent from source evidence, **not synthesized by the scanner**. `report.json` has this structure:

```json
{
  "schema_version": "1.0",
  "repository": { "url": null, "name": "owner/repo", "commit": "<hash-or-null>", "analyzed_at": "ISO 8601 date/time", "mode": "standard" },
  "summary": { "one_liner": "", "purpose": "", "target_users": "" },
  "tech_stack": [{ "technology": "", "role": "", "confidence": "verified", "evidence": [] }],
  "architecture": { "overview": "", "modules": [{ "name": "", "responsibility": "", "evidence": [] }] },
  "findings": [{ "claim": "", "status": "verified", "rationale": "", "evidence": [{ "path": "src/index.ts", "line_start": 1, "line_end": 20, "commit": "<hash-or-null>" }] }],
  "strengths": [""], "risks": [""], "unknowns": [""],
  "content_handoff": { "audience": "", "key_takeaways": [""], "reusable_ideas": [""], "do_not_claim": [""] },
  "limitations": [""]
}
```

Required: `schema_version`, `repository`, `summary`, `tech_stack`, `architecture`, `findings`, `content_handoff`, `limitations`.

Finding statuses:
- `verified`: requires at least one existing code/test/config evidence location; valid source file range; assertion must semantically match code.
- `claimed`: use documentation evidence, do not present claim as implemented unless verified separately.
- `inferred`: nonempty `rationale`; mark interpretation, not established truth.
- `unknown`: explain evidence gap; evidence optional.

Evidence: repository-relative `path` with safe path, integer `line_start` and `line_end` inclusive (max 300 lines per range), and `commit` matching repository commit, or null if unknown. The JSON validator checks that these ranges exist. A doc citation can use README or `.md` path. Keep `findings` focused; do not create unsupported quantities or numerical grades.

`tech_stack` confidence is `verified | claimed | inferred | unknown`. If reporting technology solely from `package.json` manifest, distinguish declared dependency from runtime usage. `content_handoff` contains non-speculative facts, highlights and warnings that Content Agent can use without re-reading the code. Do not automatically write entire source excerpts or full README into memory.

For new reports, add `content_handoff.positioning`: `{ "description": "what it does", "problem": "problem solved", "inputs": null, "outputs": null, "finding_indexes": [0] }`. Inputs/outputs may be null when unestablished. Positioning itself may be null when unsupported. Add `highlights` (zero to three): `{ "title": "design highlight", "mechanism": "how it works", "advantage": "supported advantage", "readerValue": "why the reader benefits", "finding_indexes": [0] }`. Every index refers to a non-unknown finding with actual evidence; the text must stay within those findings' scope. `key_takeaways` (up to five) and `reusable_ideas` (up to three) must copy selected finding claim strings exactly so the host can resolve them without an extra model call. The host preserves the full report, resolves these references to claim IDs, and sends Content only the selected claims, premises, supporting/refuting evidence and relevant sources, together with caveats. The application requires these sections for new analyses; use null positioning and an empty highlights array when unsupported.

## Dynamic reading budget summary (recommended optional field)

Add `reading_budget` from `reading-budget.mjs status` at the time research stops. The report schema remains `1.0` and is backward compatible:

```json
"reading_budget": {
  "mode": "standard",
  "estimated_tokens": 3120,
  "files_read": 6,
  "lines_returned": 520,
  "read_calls": 11,
  "elapsed_minutes": 8.4,
  "expansions": 0,
  "stop_reason": "Enough evidence for stated questions; additional reads unlikely to change claims",
  "coverage_note": "File map sampled; no independent benchmark reproduced"
}
```

These are **examples**, not actual measurements. Never fabricate them: copy measured values from budget status, or omit the field and explain absent instrumentation. `estimated_tokens` is the script's UTF-8 output approximation, not actual model tokens or financial cost. When the budget is exhausted, place unresolved important claims in `unknowns`/`limitations`, and make `content_handoff.do_not_claim` explicit. No report field can convert a claim into verified evidence without inspecting the referenced implementation.
