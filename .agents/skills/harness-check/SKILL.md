---
name: harness-check
description: Self-test for the AI harness. Confirms canonical files, active rules, tool-specific adapter status, and reports any drift detected.
---

# Harness Self-Test

Run a read-only self-test of the AI workspace to verify loading integrity before work begins.

## Procedure

1. **Verify canonical `.ai/` files**:
   - `.ai/PROJECT_CONTEXT.md`
   - `.ai/SECURITY_RULES.md`
   - `.ai/AGENT_HANDOFF.md`
   - `.ai/CONVENTIONS.md`
   - `.ai/HARNESS.md`
   - `.ai/DECISIONS.md`
   - `.ai/PROJECT_INDEX.md`
   - `.ai/RETRIEVAL_INDEX.md`
   - `.ai/TOOLS_AUDIT.md`
   - `.ai/TASK_LOG.md`
   - `.ai/scripts/rotate-handoff.mjs`
   - `.ai/scripts/archive-plan.mjs`
   - `.ai/scripts/reconcile-state.mjs`

2. **Verify tool entry points and adapters**:
   - `AGENTS.md` (shared hub)
   - `CLAUDE.md` + `.claude/`
   - `opencode.json`
   - `.cursor/rules/*.mdc`
   - `.agents/` (`hooks.json`, `hooks/` scripts and tests, `skills/`, `agents/` — verify every path listed in `.ai/canonical-files.json` `antigravity_artifacts`; workspace adapter shared by Antigravity 2.0 and CLI)

3. **Produce summary**:
   - **Loaded files**: Count of canonical `.ai/` files present.
   - **Active rules digest**: 5–10 key rules from `.ai/CONVENTIONS.md` and `.ai/SECURITY_RULES.md`.
   - **Current task**: Title and status from `.ai/AGENT_HANDOFF.md`.
   - **Drift / missing artifacts**: Any inconsistency between canon and tool entry points.
   - **Pending reconciliation**: run `node .ai/scripts/reconcile-state.mjs` if Node is available and
     report the pending count and any scan errors. If the detector reports an incomplete scan or
     errors (even when `pending` is `0`), report those errors as issues. Any pending item means an
     upgrade preserved local content whose incoming scaffold is unmerged — name the files and point
     at `harness-reconcile`.
   - **Review telemetry**: Rotation count vs review threshold from `.ai/.harness-state.json` (if present).

4. **Verdict**: End with `Harness OK` only if all required files exist, there is no drift, and any reconciliation scan completed without errors; otherwise end with `Harness check found N issues — see above`.

Do not edit files during this pass; it is strictly read-only.
