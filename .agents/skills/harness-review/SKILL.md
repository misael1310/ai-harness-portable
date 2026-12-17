---
name: harness-review
description: Periodic harness maintenance. Detects drift, redundant rules, superseded decisions, and gaps across .ai/ and tool configs. Read-only review.
---

# Harness Review

Periodic maintenance review to detect policy drift, contradictions, and gaps before they compound.

## Procedure

1. **Read Canonical Canon & Tool Configurations**:
   - `.ai/PROJECT_CONTEXT.md`, `.ai/SECURITY_RULES.md`, `.ai/CONVENTIONS.md`, `.ai/HARNESS.md`, `.ai/DECISIONS.md`, `.ai/PROJECT_INDEX.md`, `.ai/RETRIEVAL_INDEX.md`, `.ai/TOOLS_AUDIT.md`, `.ai/AGENT_HANDOFF.md`, `.ai/TASK_LOG.md`.
   - Tool entry points: `AGENTS.md`, `CLAUDE.md`, `opencode.json`, `.cursor/rules/*.mdc`, `.agents/hooks.json`.

2. **Detect Drift in 7 Dimensions**:
   - **Rule duplication**: Same rule repeated with diverging wording.
   - **Rule contradiction**: Opposing instructions across files.
   - **Superseded decisions**: Obsolete `DECISIONS.md` records not marked as superseded.
   - **Tool-coverage gaps**: Canonical conventions missing from tool configs or permission maps.
   - **Stale references**: Quoted paths or symbols that no longer exist.
   - **Bloat**: Files exceeding ~200 lines (adherence threshold) or `TASK_LOG.md` exceeding ~500 lines.
   - **Orphan rules**: Inactive rules that are never referenced or enforced.

3. **Output Findings**:
   - Present a structured findings table (Type, Files, Suggested Fix, Severity).
   - End with verdict: `Harness clean` or `Harness has N findings — see above`.

4. **Remediation**:
   - Do NOT edit files automatically. Present findings and ask the human which to apply.
   - After the review completes (whether clean or after confirmed fixes), ask the human to confirm updating `.ai/.harness-state.json` (`last_review_iso` and reset `rotation_count_since_last_review` to `0`).
