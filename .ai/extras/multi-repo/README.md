# Multi-repo retrieval extra

Adds support for retrieving the smallest relevant context from sibling repositories that
participate in a multi-codebase runtime system. Adopt this when your project is one piece of
a larger runtime (e.g., TV app + mobile wrapper + controller + cloud services that
communicate at runtime), not for unrelated repositories.

## What this adds

- `.ai/RETRIEVAL_INDEX.md` — canonical map of triggers to first-retrieval targets.
- `multi-repo-context.md` — a Claude Code subagent definition for focused sibling-repo
  reads. Belongs at `.claude/agents/multi-repo-context.md` after install.
- `settings-snippet.json` — example `Read(...)` allow patches for `.claude/settings.json`
  to grant read-only access to specific sibling-repo paths.

## Install

1. Copy `RETRIEVAL_INDEX.md` to `.ai/RETRIEVAL_INDEX.md`. Fill in the sibling table for
   your runtime.
2. Copy `multi-repo-context.md` to `.claude/agents/multi-repo-context.md`. Edit the
   sibling-repo table and trigger map to match your `.ai/RETRIEVAL_INDEX.md`.
3. Merge the `Read(...)` allow paths from `settings-snippet.json` into
   `.claude/settings.json` `permissions.allow`. Use absolute paths for sibling repos.
   Note: updating the harness with `--force` / `-Force` replaces `.claude/settings.json`,
   so re-apply these `Read(...)` entries after every forced update.
4. Update the architecture map and runtime repository context in `.ai/PROJECT_CONTEXT.md`
   to reference the multi-repo pattern.
5. Run `/harness-check` (or `node .claude/hooks/session-start-status.mjs`) to confirm
   `.ai/RETRIEVAL_INDEX.md` is detected alongside the 9 canonical files.

You do not need to edit `CLAUDE.md`, `AGENTS.md`, `.cursor/rules/harness-bootstrap.mdc`,
`opencode.json`, `.ai/canonical-files.json`, `.claude/commands/harness-check.md`, or
`.ai/HARNESS.md`. Those kit-managed files already load or detect `.ai/RETRIEVAL_INDEX.md`
when present and are replaced by `--force` updates.

## When NOT to adopt

- Single-repo project. The default scaffold already supports this; multi-repo adds dead
  weight.
- Unrelated repositories that don't share runtime contracts. Multi-repo retrieval is
  meant for cross-runtime contract preservation, not cross-project navigation.
- Monorepo projects. A monorepo is one repo; use directory-scoped rules (path-scoped
  Claude rules under `.claude/rules/`) instead of multi-repo retrieval.
