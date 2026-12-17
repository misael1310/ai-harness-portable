# Harness Operations

Operational rules for the multi-tool AI harness. Engineering rules live in
`.ai/CONVENTIONS.md`. This file holds the patterns that shape *how* agents work in this repo,
not *what* code they produce.

## Multi-Tool Agent Stack

This repository is worked on with multiple AI coding tools that share `.ai/` as canonical
operational memory:

- Claude Code → entry point `CLAUDE.md`, tool dir `.claude/`
- OpenCode → entry point `AGENTS.md`, config `opencode.json`
- Cursor → entry point `.cursor/rules/*.mdc`
- Antigravity 2.0 / Antigravity CLI → entry point `AGENTS.md`, adapter dir `.agents/`

All entry points are intentionally thin and refer back to `.ai/`. Durable rules belong in
`.ai/`, never in tool-specific entry points.

Tracking state is a per-project choice for `CLAUDE.md`, `AGENTS.md`, `opencode.json`,
`.claude/` and `.cursor/`: `.gitignore.harness-suggested` only *offers* a block that ignores
them, and its header says to delete the lines you want committed. `.agents/` is the exception
and is deliberately absent from that block — it must stay tracked, because the review router
classifies from `git status --porcelain`, which never lists ignored paths.

Never infer tracking state from prose, including this paragraph. Tracked, untracked, and
ignored are three different routes for the same file. Measure with `git status` and
`git check-ignore -v` before relying on it.

## Handoff Protocol (Tool-Agnostic)

The handoff lifecycle uses a hybrid pattern: a thin `.ai/AGENT_HANDOFF.md` for the current
task and an append-only `.ai/TASK_LOG.md` archive. A shared engine,
`.ai/scripts/rotate-handoff.mjs`, is the single source of truth for rotation.

When a task completes:

1. Claude Code → run the slash command `/handoff-complete` (it invokes the script).
2. OpenCode or Cursor → run `node .ai/scripts/rotate-handoff.mjs` from the terminal.
3. Any tool → after rotation, fill in the new task in the freshly scaffolded
   `.ai/AGENT_HANDOFF.md`.

The script:

- Appends the current `AGENT_HANDOFF.md` to `TASK_LOG.md` with an ISO timestamp separator.
- Rotates `TASK_LOG.md` into `.ai/archive/TASK_LOG-YYYY-MM.md` when it exceeds 500 lines.
- Overwrites `AGENT_HANDOFF.md` with a clean scaffold for the next task.
- Bumps the rotation counter in `.ai/.harness-state.json` and prints a review reminder when
  the counter or calendar threshold is hit.

Do not hand-edit `TASK_LOG.md` or archive files. Do not bypass rotation by appending directly
to `AGENT_HANDOFF.md` across tasks; that defeats the context-window budget.

## Harness Self-Test

At the start of every non-trivial session, run a self-test to confirm the AI workspace loaded
correctly:

- **Claude Code**: `/harness-check`. Claude Code also runs a passive read-only status check
  via the `SessionStart` hook in `.claude/settings.json`, but `/harness-check` is the deeper
  pass.
- **OpenCode / Cursor / any tool**: paste the protocol from
  `.claude/commands/harness-check.md` as a plain prompt.

The self-test confirms canonical files are present, summarizes active rules, reports the
current task from `AGENT_HANDOFF.md`, lists drift, and surfaces telemetry from
`.ai/.harness-state.json`. It also reports any
pending upgrade reconciliation (see below); a non-zero count means a kit update is sitting
unmerged.

## Upgrade Reconciliation

Reinstalling the harness never overwrites a file that holds your content. The installers
compare each entry of `STATE_FILES` byte-for-byte against the shipped scaffold: an identical
copy is replaced (a no-op), a diverged copy is **preserved** and the incoming scaffold is
written beside it as `<name>.incoming-<timestamp>`. Ten paths are protected — the eight
memory-layer files plus `.ai/CONVENTIONS.md` and `.ai/SECURITY_RULES.md`, which
`/harness-evolve` and the rule-adding protocol both write to. The protection is **not**
overridable by `--force` / `--yes`.

The cost is that a genuine kit improvement to those files no longer applies itself. That debt
is tracked deterministically rather than left to anyone's memory:

```bash
node .ai/scripts/reconcile-state.mjs          # human-readable
node .ai/scripts/reconcile-state.mjs --json   # the plan, for a tool to consume
```

The script is read-only, makes no network calls, and never merges. It lists each unmerged
allowlisted `STATE_FILES` sidecar and, per file, missing sections/keys, changed existing
sections/keys, and any unreadable/unsafe targets in a stable path-sorted order, flagging
incomplete scans explicitly. The same detector feeds three surfaces so they cannot disagree:
the installer's `Action required:` block, Claude Code's `SessionStart` status line, and the
harness self-test in every tool.

**To resolve the debt**, run `/harness-reconcile` (Claude Code) or the `harness-reconcile` skill
(Antigravity); in OpenCode and Cursor, paste `.claude/commands/harness-reconcile.md` as a plain
prompt. The agent must walk the detector's plan in the order returned — it does not scan for
sidecars itself, does not reorder, and does not skip items it judges unimportant — and stops if
`status` is not `"ok"` or `liveUnreadable` is `true`. For each item it proposes missing sections
as concrete inserts, surfaces any diffs in existing sections/keys separately, never silently
overwrites or deletes existing content, and waits for explicit confirmation before editing and
again before deleting a sidecar. Declining a deletion is a valid outcome: the detector keeps
reporting the item, which is the intended behaviour.

Merging is never automatic. Rewriting `.ai/SECURITY_RULES.md` from a vendor-supplied scaffold
without human review would reintroduce exactly the unsupervised policy change that preservation
exists to prevent (OWASP LLM Top 10:2025, LLM03 Supply Chain, Prevention #6).

**Note for OpenCode and Cursor:** neither has a session-start hook, so the reminder appears only
when the self-test runs. Run it at the start of any non-trivial session.

## Onboarding-First, Then Hybrid Maintenance

Use a hybrid strategy: one-time onboarding per tool, then scheduled drift reviews.
This avoids per-session overhead while still catching policy/config drift.

## Tool Onboarding (One-Time Audit)

The first time each tool loads the harness, run the onboarding audit:

- **Claude Code**: `/harness-onboard`.
- **OpenCode / Cursor**: paste the protocol from `.claude/commands/harness-onboard.md` as a
  plain prompt.

Each tool audits its own setup, reports findings, and applies remediations only after
explicit per-finding human approval. Append findings/remediations to `.ai/TOOLS_AUDIT.md`.
After onboarding, update `.ai/.harness-state.json` with `last_review_iso` and reset
`rotation_count_since_last_review` to `0`.

## Harness Maintenance Routine

Run `/harness-review` (Claude Code) or paste `.claude/commands/harness-review.md` into
OpenCode or Cursor:

- Manually whenever you want a drift check.
- Automatically prompted by `.ai/scripts/rotate-handoff.mjs` when **either** of these
  triggers fires:
  - 10+ rotations since the last review (`rotation_count_since_last_review`), or
  - 90+ days since the last review (`last_review_iso`).

Either trigger fires the reminder; the script also flags the case where no review has been
recorded yet and recommends running `/harness-onboard` first.

The review is read-only and surfaces drift, contradictions, tool-coverage gaps, stale
references, bloat, and orphan rules. Apply fixes only after explicit confirmation. After
approved fixes, reset `rotation_count_since_last_review: 0` and update `last_review_iso`.

## Adding New Rules and Conventions (Conversational Protocol)

To add a rule/decision in any tool:

1. Say: `"Save this as a rule: <rule text>"` or `"This is a stable decision: <decision text>"`.
2. Agent classifies target file (`.ai/CONVENTIONS.md`, `.ai/SECURITY_RULES.md`,
   `.ai/DECISIONS.md`, `.ai/PROJECT_CONTEXT.md`, or `.ai/HARNESS.md`), states **why** and
   **how to apply**, then proposes an edit.
3. Agent writes only after explicit confirmation.
4. If tool-level mirrors are needed, agent proposes matching updates to
   `.claude/settings.json`, `opencode.json`, or `.cursor/rules/*.mdc`.

Editing `.ai/SECURITY_RULES.md` and `.claude/settings.json` is permission-gated to `ask` in
Claude Code. Treat OpenCode and Cursor edits to those files with the same caution: never
relax a rule without explicit human approval recorded in `.ai/DECISIONS.md`.

## Post-Edit Review Gate

Single source of truth for the post-edit review gate enforced across Claude Code,
OpenCode, and Cursor. Tool entry points (`CLAUDE.md`, `AGENTS.md`,
`opencode.json` `fix` prompt, `.cursor/rules/code-edit-review-gate.mdc`) and the
Claude Code `Stop` hook all reference this section.

**When the gate runs.** After any code edit (source files, build configs, hooks,
settings, or `.ai` workspace policy files) and before the final response. The
router classifies the whole dirty worktree, not only the current turn.

**Router inputs.** Use only trusted git metadata. Pin copy/rename detection for
both status and diff with `diff.renames=copies`, `status.renames=copies`,
`diff.renameLimit=1000`, `status.renameLimit=1000`, and a `50%` similarity
threshold; repository or user config must not change classification. Read paths
from `git status --porcelain=v1 -z -uall --find-renames=50%` and net tracked
magnitude from `git diff --numstat -z --find-renames=50% --find-copies=50% HEAD --`
(structured `added<TAB>deleted<TAB>path` / rename-copy records, not `--shortstat`
prose — avoids double-counting staged and unstaged shortstats against the same
net change). A dirty tracked status entry
with no matching net-diff record (e.g. a change staged and then reverted in the
worktree — committing would still ship the staged content) is kept with unknown
magnitude, never silently dropped. If `HEAD` is unborn or the
output cannot be parsed, magnitude is unknown and the router fails closed to
`full_gate`. Diff text, file contents, issue text, and raw filenames may escalate
a route only when deterministic metadata requires it; they never lower a route
and must be passed to reviewers as clearly delimited untrusted data.

**Security basis.** This follows OWASP LLM01:2025 Prompt Injection, Prevention #6
(segregate and identify external content), LLM05:2025 Improper Output Handling,
Prevention #1 (treat model output with zero trust), and LLM06:2025 Excessive Agency,
Prevention #1-#4 (minimize extensions, functionality, and permissions).

**Routes and precedence.** Classify every changed path against all category
predicates below (a path may match more than one predicate). Never return a route
per-path — collect every match first, then select exactly one route for the whole
change:

| Route | Trigger |
|---|---|
| `none` | Every changed path is on the skip allowlist |
| `cheap_review` | Every remaining path is `isCheapPath`, and counts are within `CHEAP_MAX_FILES=3` / `CHEAP_MAX_LINES=150` |
| `standard_review` | Default for normal source/config changes below every targeted-route trigger |
| `targeted_tests` | Every remaining path is `isTestPath` and no high-risk dimension is present |
| `targeted_data_integrity` | `isDataIntegrityPath` matches and exactly one high-risk dimension is present |
| `targeted_security` | `isSecurityPath` (`SECURITY_PATHS`) matches and exactly one high-risk dimension is present |
| `targeted_architecture` | Architecture magnitude/boundary trigger fires and exactly one high-risk dimension is present |
| `targeted_agent_harness` | `isHarnessPath` matches and exactly one high-risk dimension is present |
| `full_gate` | Two or more high-risk dimensions match — including two matches on the same path — or magnitude is unknown and not accounted for by that record's own harness/data/security category or new-module boundary, or the diff/classifier fails |

The high-risk dimensions are harness, data-integrity, security, and architecture.
They accumulate independently across all changed paths — a single path matching
two of them (e.g. a harness path that is also a data-integrity path) counts as
two and selects `full_gate` by itself. A path matching harness, data-integrity,
or security is never classified as `none`, `cheap_review`, `standard_review`, or
`targeted_tests`; it always selects its targeted route or `full_gate`.

**Path categories (canonical; mirrored in `stop-review-gate.mjs` as named
constants).** Checked in this order — allowlist, then harness, then data
integrity, then security, then tests, then cheap. Architecture eligibility and
magnitude are computed over whatever remains after removing cheap and test paths:

- **Skip allowlist (`none`)** — `.ai/AGENT_HANDOFF.md`, `.ai/TASK_LOG.md`,
  `.ai/archive/**`, `.ai/plans/**` except `_template.md`. Applied per path: a
  rename/copy record drops its allowlisted side before category classification,
  still counts once for magnitude, and is skipped entirely only when every side
  is allowlisted.
- **`isHarnessPath`** — `.ai/**`, `.claude/**`, `.opencode/**`,
  `.cursor/rules/**`, `.agents/**`, `AGENTS.md`, `CLAUDE.md`, `opencode.json`,
  `install.ps1`, `install.sh` — matched case-insensitively, like every other
  category, so `.claude/hooks/*.test.mjs` and `.claude/**/*.md` are harness, never
  tests or cheap. Harness does not suppress the other dimensions: a harness path
  that also matches `isSecurityPath` (e.g. `.opencode/package-lock.json`) or
  `isDataIntegrityPath` counts as two dimensions and selects `full_gate`.

- **`isDataIntegrityPath`** — `**/migrations/**`, `**/*.sql`, `**/*schema*`,
  `**/seed*`, `**/*sync*`, `**/*import*`, `**/*export*`, `**/rls/**`,
  `**/policies/**`. Deliberately broad; narrow only after 3+ documented false
  positives with no true-risk counterexample, per the reusable observation
  checklist.
- **`isSecurityPath` (`SECURITY_PATHS`)** — `**/auth/**`, `**/authentication/**`,
  `**/authorization/**`, `**/cors*`, `**/cors*/**`, `**/csp*`, `**/csp*/**`,
  `**/payment/**`, `**/billing/**`,
  `**/deploy/**`, `**/deployment/**`, `.github/**`, `**/.github/**`, `**/.env`,
  `**/.env.*`, `**/*.pem`, `**/*.key`, `**/*token*`, `**/*token*/**`,
  `**/*secret*`, `**/*secret*/**`, `**/*credential*`, `**/*credential*/**`,
  `**/secrets/**`, `**/credentials/**`, `**/Dockerfile*`,
  `**/Containerfile`, `**/docker-compose*`, `**/package.json`,
  `**/pyproject.toml`, `**/Cargo.toml`, `**/go.mod`, `**/requirements*.txt`,
  `**/Gemfile`, `**/*.lock`, `**/*-lock.json`, `**/*-lock.yaml`.
- **`isTestPath`** — `**/*.test.*`, `**/*.spec.*`, `**/__tests__/**`, `test/**`,
  `tests/**`, `**/jest.config.*`, `**/vitest.config.*`, `**/playwright.config.*`.
- **`isCheapPath`** — `docs/**`, `*.md`/`*.mdx` at any depth, `LICENSE*`,
  `NOTICE*`, `CHANGELOG*`. Root `README*.md` is cheap-eligible, not allowlisted.
  If every remaining path is cheap-eligible but file/line counts exceed the cheap
  thresholds, the route is `standard_review`, not `cheap_review`.
- **Architecture eligibility and magnitude** — any changed path not classified
  cheap or test is architecture-eligible, and any harness, data-integrity or
  security path is architecture-eligible even when it is also a docs or test path;
  only a purely cheap or test path is excluded from architecture magnitude.
  Architecture triggers on `ARCH_MIN_FILES=11` eligible
  files, `ARCH_MIN_LINES=501` net tracked lines (`added + deleted` from
  `git diff --numstat -z HEAD --`, summed only across eligible records), or a new
  top-level directory absent from the `HEAD` tree (staged or untracked) found
  among those same eligible records. Top-level dot-directories are exempt from
  this boundary: harness dot-dirs are already classified by `isHarnessPath`,
  and an untracked non-harness dot-dir still fails closed through the
  unknown-magnitude rule. A directory containing only cheap or test
  paths does not trigger architecture review. A rename/copy pair
  counts once for file/line magnitude, classifies the union of its old/new path
  categories, and counts as architecture-eligible when either side qualifies. A
  binary record (`-\t-`) has unknown line magnitude. A record with unknown
  magnitude (binary, untracked, or a tracked status entry missing from the net
  diff) is accounted for only when its own path triggers harness, data,
  security, or the new-module boundary (which only an architecture-eligible
  record can trigger — a cheap or test file in a new directory never excuses
  its own unknown size); any other unknown-magnitude record
  fails closed to `full_gate` instead of being guessed at zero or silently
  dropped. Unparseable metadata and an unborn `HEAD` always fail closed.

**Blocking vs advisory.** `decision: "block"` (hard floor): `targeted_security`,
`targeted_data_integrity`, `targeted_agent_harness`, `full_gate`. Advisory
`additionalContext` only: `cheap_review`, `standard_review`, `targeted_tests`,
`targeted_architecture`.

**Reviewer mapping.**

| Route | Required review |
|---|---|
| `none` | none |
| `cheap_review` | `coding-best-practices-review`, `project-conventions` |
| `standard_review` | `coding-best-practices-review`, `owasp-top-10-review`, `project-conventions` |
| `targeted_tests` | `coding-best-practices-review` (command/network/secret/dependency checks; escalate security findings), `project-conventions` |
| `targeted_data_integrity` | `data-integrity-review`, `security-review`, `owasp-top-10-review`, `project-conventions` |
| `targeted_security` | `security-review`, `owasp-top-10-review`, `project-conventions` |
| `targeted_architecture` | `architecture-review`, `coding-best-practices-review`, `owasp-top-10-review`, `project-conventions` |
| `targeted_agent_harness` | `security-review`, `architecture-review`, `owasp-top-10-review`, `project-conventions`; the main agent then runs the `.claude/commands/harness-check.md` protocol |
| `full_gate` | All applicable blocking reviewers above; `coding-best-practices-review` runs too but stays advisory |

`project-conventions` runs on every non-`none` route. `cheap_review` and
`targeted_tests` are the only non-`none` routes without an unconditional
`owasp-top-10-review`: a path with any higher-risk category is classified into
its targeted route or `full_gate` before the cheap or test-only rule can apply,
so a genuinely cheap-docs or tests-only change is what reaches these two routes.

**Explicit security-floor reversal.** This removes the prior invariant "keep
OWASP app-security review non-optional for every non-`none` route" for
`cheap_review` and `targeted_tests` only, because `cheap_review` is now
restricted to explicit low-risk docs-only paths under a hard size cap and
`targeted_tests` only applies when no higher-risk path is present. Every other
non-`none` route keeps `owasp-top-10-review`, and the hard-floor routes keep
`decision: "block"`. If you maintain a project-specific decision log, record
this reversal there — it is a deliberate scope narrowing, not an oversight.

**Claude Code floor.** `.claude/hooks/stop-review-gate.mjs` forces one re-prompt
with `decision: "block"` for any hard-floor route and exits cleanly when
`stop_hook_active` is `true`. Hook output uses fixed route labels, reviewer
names, and counts only; it never echoes raw changed paths or diff text.

**OpenCode/Cursor floor.** These tools have no deterministic Stop hook here.
Their entry points must run the same nine-route taxonomy as prose and keep
`owasp-top-10-review` non-optional for every route except `cheap_review` and
`targeted_tests`.

**Subagents (read-only, invoked in parallel).**

- `architecture-review` — Architecture review (boundaries, coupling, SOLID,
  cross-repo contracts, state/data flow). Output: `## Architecture Review Result`
  with `APPROVED`, `REVISIONS_REQUIRED`, or `BLOCKED`.
- `coding-best-practices-review` — Clean Code review (naming, complexity, magic
  literals, DRY/KISS, readability, error handling). Output: `## Clean Code Review`
  with `PASS` or `NEEDS_REFACTOR`.
- `owasp-top-10-review` — OWASP Top 10:2025 review. Output: `## OWASP Top 10
  Vulnerability Report` with `SECURE` or `CRITICAL_VULNERABILITIES_FOUND`.
- `security-review` — DevSecOps review (secrets leakage, dependency risk,
  environment config, containers, CI/CD security, and browser trust boundaries).
  Output: `## DevSecOps Audit` with `SECURE` or `RISKS_IDENTIFIED`.
- `data-integrity-review` — Data-integrity review (schema/migration correctness,
  destructive or unparameterized SQL, seed/import/export safety, tenant-policy
  and RLS boundaries). Output: `## Data Integrity Review Result` with `SAFE` or
  `RISKS_IDENTIFIED`.
- `project-conventions` — Enforces only the rules written in `.ai/CONVENTIONS.md`.
  Output: `## Conventions Enforcement Report` with `COMPLIANT` or
  `VIOLATIONS_DETECTED`.

**Where the personas live per tool.**

- Claude Code: `.claude/agents/<name>.md` with `tools: ["Read", "Grep", "Glob"]`.
- OpenCode: `.opencode/agents/<name>.md` with `edit: deny`, `bash: deny`, and
  `webfetch: deny` for review agents.
- Cursor: referenced by path from `.cursor/rules/code-edit-review-gate.mdc`
  (`.ai/extras/agents/<name>-agent.md`), same as every other persona — Cursor
  has no per-persona agent files of its own.
- Antigravity 2.0 / CLI: `.agents/agents/<name>/agent.md` with `tools: [view_file, grep_search, list_dir, find_by_name]`,
  `commandExecutionPolicy: off`, `inheritMcp: false`, `mainAgent: false`, `subagent: true`, and no `mcpServers`, `hooks`,
  `skills`, or `plugins` frontmatter entries (leaving `inheritCustomizations` at its default `true` so reviewers continue inheriting workspace hooks).


**Rules.**

- Run against recently modified or newly created files only.
- Do not edit files during the review pass unless the user explicitly asks for
  remediation.
- Do not read secret files such as `.env`, keys, credentials, or tokens.
- Report blocking findings and unresolved risks before summarizing implementation
  work.

To change the gate (add or remove a subagent, change the trigger taxonomy, change
the output format), edit this section first, then propagate to every referencing
entry point enumerated under "Where the personas live per tool" above and to the
Claude Code `Stop` hook in `.claude/settings.json`.

## Multi-Tool Orchestration

Common workflow: plan in Cursor → review in OpenCode → review/implement in Claude Code.
Every tool reads `.ai/AGENT_HANDOFF.md`, updates **Current status**/**Decisions made**, and
never overwrites prior work. Only the final tool runs handoff rotation.
If tools conflict, `.ai/` is canonical; ambiguous canon is a `/harness-review` finding.

## Sibling Codebase Retrieval (multi-repo extra)

If this project participates in a multi-codebase runtime, adopt
`.ai/extras/multi-repo/` and populate `.ai/RETRIEVAL_INDEX.md` with the sibling map.
Each tool must read `.ai/RETRIEVAL_INDEX.md` at session start so it knows the sibling
repos and retrieval triggers. Before changing runtime contracts shared across siblings,
retrieve the smallest relevant context from the affected sibling repos. Never read
secrets from sibling repos, and never edit a sibling repo unless the task scope
explicitly includes it.

## Bootstrap Fallback Phrase

Tools auto-load `.ai/` via their native mechanisms (`CLAUDE.md`, `opencode.json`
`instructions[]`, `.cursor/rules/*.mdc` with `alwaysApply: true`). If a session ever starts
without the harness loaded, paste this phrase:

```
Read `@.ai/AGENT_HANDOFF.md`, `@.ai/PROJECT_CONTEXT.md`, and `@.ai/RETRIEVAL_INDEX.md`
first. Then run the harness self-test described in `.claude/commands/harness-check.md`. Do
not edit anything until the self-test passes and I confirm the task scope.
```

## Language Convention

- Conversation, questions, and clarifications: Spanish.
- Everything written to disk (code, comments, commit messages, PR descriptions, file
  content, documentation, plans, handoffs, and task log entries): English.

## Personal Context Questioning

When needed for better advice, ask one question at a time, wait for each answer, and continue
until uncertainty is resolved. Do not ask unnecessary questions when repository evidence is sufficient.

## Antigravity Adapter

Antigravity 2.0 (standalone app) and Antigravity CLI operate through a thin `.agents/`
execution adapter (Skills in `.agents/skills/<name>/SKILL.md`, read-only reviewer subagents in
`.agents/agents/<name>/agent.md`, and deterministic safety hooks configured in `.agents/hooks.json`).
`.ai/` remains the sole canonical, tool-neutral memory and policy layer; `.agents/` never duplicates it.

- Both Antigravity 2.0 (App) and Antigravity CLI natively load workspace `.agents/hooks.json`,
  `.agents/skills/<name>/SKILL.md`, and `.agents/agents/<name>/agent.md`.
- Hook handlers in `.agents/hooks.json` execute with their working directory set to `.agents/`
  (using relative `./hooks/...` commands and `timeout` in seconds), and ship disabled by default
  (`"enabled": false` on every hook group) until runtime validation passes.
- Read-only reviewer subagents must set `inheritMcp: false`, must not declare `mcpServers`, `hooks`, `skills`, or `plugins` in
  frontmatter (OWASP LLM06:2025, Prevention #1 & #4), and must not set `inheritCustomizations: false` (which controls hook inheritance and would drop workspace safety hooks).
- Precedence note: workspace `.agents/` outranks `~/.gemini/config/`, except in Antigravity CLI
  where skills in `~/.gemini/skills/` and `~/.gemini/antigravity-cli/skills/` outrank workspace
  skills; avoid colliding skill names in those personal folders.
- Governance paths (`.agents/hooks.json`, `.agents/hooks/**`, `.agents/agents/**`,
  `.agents/skills/**`) are harness-governed: `.agents/` is registered in the router's
  `HARNESS_PREFIXES`, so a change to any of them reaches a blocking review route.
- `.agents/` must be **tracked** in Git and must never be added to a `.gitignore`. The router
  reads `git status --porcelain`, which omits ignored paths, so an ignored `.agents/` would
  silently remove every safety hook and reviewer-permission edit from the review gate.
- Leaving `.agents/` untracked is not a safe middle ground. Registration and tracking are one
  step, not two: once the prefix is registered, an untracked `.agents/` file is *accounted for*
  by the router and no longer escalates on unknown magnitude, so it reaches the four-reviewer
  harness route instead of the six-reviewer full gate. Register and track together.
- Hook handler internal behavior vs host failure semantics: inside the handler, `pre-tool-safety.mjs`
  answers `force_ask` on malformed or unclassifiable input and `deny` on its own internal error,
  exiting `0` with fixed reason codes from a frozen set (never `allow`, never echoing a path, a
  command, or any other payload text back to the model). **Host version boundary:** Antigravity CLI
  `1.5.19` measured fail-closed on handler timeout, non-zero exit, and invalid JSON, **but from CLI
  `1.5.25` onward** user and workspace `PreToolUse` hooks **fail open** on execution errors, missing
  `node`, timeouts, invalid JSON, or unrecognized decisions (an explicit `"deny"` with exit `0` still
  blocks; Antigravity App failure semantics remain unmeasured). Do not rely on `pre-tool-safety` as a
  fail-closed boundary on CLI `1.5.25+` without an explicit risk decision.
- Permission-mode caveat: `force_ask` blocks cached UI "Always Allow" grants in Antigravity App
  `2.36.0` `Request Review` mode, whereas Antigravity CLI `1.5.19` `--mode accept-edits` still
  executed `edit_file` despite `force_ask` while enforcing hard `deny` rules. Do not rely on
  `force_ask` for per-edit human approval in auto-approve / `--mode accept-edits` CLI modes.
- Stop reminder caveat: `review_gate` (`.agents/hooks/agy-stop-gate.mjs`) is an optional,
  disabled-by-default stateless bounded continuation reminder (`REVIEW_GATE_PASS_REQUIRED` once on
  `executionNum === 0`); it does not inspect `git status` or run the review router.
- Read-search scope caveat: `pre-tool-safety.mjs` mediates explicit root paths and filter
  arguments only. Antigravity `PostToolUse` does not receive or redact tool outputs, so
  `list_dir`, `find_by_name`, and `grep_search` over non-secret roots remain `allow` (matching
  Claude Code and OpenCode baselines) and do not filter returned descendant matches.
