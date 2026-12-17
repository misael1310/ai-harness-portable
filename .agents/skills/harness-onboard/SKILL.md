---
name: harness-onboard
description: One-time onboarding for the AI harness. Performs project detection, populates canonical templates, and conducts tool-native gap audit.
---

# Harness Onboard

One-time onboarding routine executed when a new tool or workspace first adopts the harness.

## Phase 1 — Project Detection & Canonical Population

1. **Inspect Host Project**:
   - Detect language, runtime, frameworks, build tools, and test suites from repository manifests (`package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, etc.).
   - Scan architecture, entry points, and sensitive areas (auth, secrets, payment, deployment).

2. **Populate Canonical Files**:
   - Fill in `.ai/PROJECT_CONTEXT.md` (purpose, stack, architecture map, verification commands, constraints).
   - Fill in `.ai/PROJECT_INDEX.md` (key files, entry points, sensitive components).
   - Remove `[TBD]` placeholders in canonical files and tool entry points (`AGENTS.md`, `CLAUDE.md`, `.cursor/rules/*.mdc`).

3. Report a summary of populated fields to the human.

## Phase 2 — Tool-Native Gap Audit

1. Audit active tool configuration (permissions, sandbox, hooks, skills, agents).
2. Surface findings table (severity, type, finding, proposed remediation).
3. Apply remediations only after explicit per-finding human confirmation.
4. Record findings and applied fixes in `.ai/TOOLS_AUDIT.md`.
5. Update `.ai/.harness-state.json` with `last_review_iso` timestamp and reset `rotation_count_since_last_review: 0`.
