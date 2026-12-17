# Portable AI Harness

Project-agnostic version of the multi-tool AI harness used with **Claude Code**,
**OpenCode**, **Cursor**, and **Antigravity 2.0 / CLI**. Copy the contents of this
directory into any project
to bootstrap the same operational memory, security rules, handoff lifecycle,
post-edit review gate, and Context7-aware conventions.

## What's inside

```
.ai-harness-portable/
├── .agents/
│   ├── hooks.json                  # Antigravity 2.0 / CLI hooks config (disabled by default)
│   ├── hooks/                      # pre-tool-safety, optional stateless agy-stop-gate reminder (see .ai/HARNESS.md)
│   ├── skills/                     # 9 portable operational skills (handoff-complete, harness-check, harness-reconcile, etc.)
│   └── agents/                     # 6 read-only reviewer subagents
├── .ai/
│   ├── AGENT_HANDOFF.md            # Clean scaffold (filled per task)
│   ├── PROJECT_CONTEXT.md          # TBD scaffold (populated by /harness-onboard)
│   ├── PROJECT_INDEX.md            # TBD scaffold
│   ├── RETRIEVAL_INDEX.md          # TBD scaffold (multi-repo opt-in)
│   ├── SECURITY_RULES.md           # OWASP-aligned baseline + per-project TBD section
│   ├── CONVENTIONS.md              # Cross-stack core (stack-specific lives in extras/)
│   ├── HARNESS.md                  # Multi-tool stack, handoff, review gate, onboarding
│   ├── DECISIONS.md                # Empty header + template
│   ├── TOOLS_AUDIT.md              # Empty header + template
│   ├── TASK_LOG.md                 # Empty header + template
│   ├── canonical-files.json        # Single source of truth for self-test
│   ├── .harness-state.json         # Rotation counters (reset)
│   ├── docs/                       # Generic workflow + Windows/WSL2 guides
│   ├── extras/                     # Opt-in features (multi-repo, conventions, agents, stack-lightning)
│   ├── plans/                      # Implementation plans (with _template.md)
│   ├── artifacts/                  # Per-ticket artifacts directory
│   └── scripts/
│       ├── rotate-handoff.mjs      # Handoff rotation engine
│       ├── archive-plan.mjs        # Plan archival
│       └── reconcile-state.mjs     # Detects unmerged *.incoming-* upgrade scaffolds
├── .claude/
│   ├── settings.json               # Permissions, hooks, SessionStart status
│   ├── hooks/                      # block-destructive, protect-sensitive-paths, session-start-status, stop-review-gate
│   ├── commands/                   # /harness-check, /harness-onboard, /harness-review, /harness-evolve, /harness-plan-create, /harness-plan-archive, /harness-security-scan, /harness-reconcile, /handoff-complete
│   └── agents/                     # 6 post-edit review personas + refactor
├── .opencode/
│   └── agents/                     # 6 OpenCode mirrors of the review personas
├── .cursor/
│   └── rules/                      # Generic harness rules only (no stack-specific rules)
├── AGENTS.md                       # OpenCode and Antigravity entry point
├── CLAUDE.md                       # Claude Code entry point
├── opencode.json                   # OpenCode config + CodeGraph MCP
├── install.ps1                     # Windows PowerShell installer
├── install.sh                      # POSIX bash installer
├── .gitignore.harness-suggested    # Suggested .gitignore additions
└── README.md                       # This file
```

## Install

### Windows (PowerShell)

```powershell
# Dry-run first to see what would be copied
.\install.ps1 -Destination "C:\repos\my-project" -DryRun

# Real install (refuses if files already exist)
.\install.ps1 -Destination "C:\repos\my-project"

# Force-overwrite existing files (asks for typed 'overwrite' confirmation)
.\install.ps1 -Destination "C:\repos\my-project" -Force

# Force without confirmation prompt (CI / scripted use)
.\install.ps1 -Destination "C:\repos\my-project" -Force -Yes
```

### macOS / Linux (bash)

```bash
# Dry-run first
./install.sh --destination /path/to/my-project --dry-run

# Real install (refuses if files already exist)
./install.sh --destination /path/to/my-project

# Force-overwrite (asks for typed 'overwrite' confirmation)
./install.sh --destination /path/to/my-project --force

# Force without prompt
./install.sh --destination /path/to/my-project --force --yes
```

Both installers:

- Detect every file that would collide with the destination and refuse to copy
  unless `--force` / `-Force` is supplied.
- Print every colliding path before asking for confirmation.
- **Never overwrite a file that holds your own content.** The kit ships the
  memory layer (`.ai/AGENT_HANDOFF.md`, `TASK_LOG.md`, `DECISIONS.md`,
  `PROJECT_CONTEXT.md`, `PROJECT_INDEX.md`, `RETRIEVAL_INDEX.md`,
  `TOOLS_AUDIT.md`, `.harness-state.json`) and the policy files you evolve
  (`.ai/CONVENTIONS.md`, `.ai/SECURITY_RULES.md`) as blank scaffolds. If your copy is
  byte-identical to the scaffold it is replaced (a no-op); if it differs it is
  **preserved**, listed under `Preserved:`, and the incoming scaffold is written
  beside it as `<name>.incoming-<timestamp>` for you to merge by hand. This
  protection is not overridable by `--force` or `--yes` — losing a project's
  decision record to an unattended reinstall is not a recoverable mistake. The trade-off is
  that a genuine kit update to those files no longer applies itself — see "Reconciling an
  upgrade" below, which exists so that debt cannot be forgotten.
- Never ship `node_modules` from any bundle, at any depth.
- Refuse if source and destination resolve to the same path.
- Never modify the destination project's `.gitignore` (see "Suggested gitignore"
  below).

## Post-install

1. **Optional** — Append the suggested `.gitignore` snippet:

   ```bash
   cat .gitignore.harness-suggested >> /path/to/my-project/.gitignore
   ```

   Or copy only the lines you want ignored. Decide per project whether `.ai/`
   should be committed (shared team memory) or kept per-developer.

   `.agents/` is not in the snippet and must stay tracked. It holds the
   Antigravity safety hooks and the reviewer tool restrictions, and the post-edit
   review router classifies from `git status --porcelain`, which never lists
   ignored paths — ignoring `.agents/` would hide every change to those files
   from the gate.

2. **Run onboarding** in your AI tool of choice:

   - Claude Code: `/harness-onboard`
   - Antigravity 2.0 / CLI: `/harness-onboard`
   - OpenCode: paste `.claude/commands/harness-onboard.md` as a plain prompt
   - Cursor: paste `.claude/commands/harness-onboard.md` as a plain prompt

   Onboarding inspects the host project (manifest, framework, scripts) and
   populates the `[TBD]` placeholders in `.ai/PROJECT_CONTEXT.md`,
   `.ai/PROJECT_INDEX.md`, and other canonical files automatically.

3. **Verify** the harness loaded correctly:

   - Claude Code: `/harness-check` — runs the deep self-test
   - Antigravity 2.0 / CLI: `/harness-check` — runs the deep self-test
   - Other tools: paste `.claude/commands/harness-check.md` as a plain prompt

## What "tabula rasa" means here

This portable kit has been stripped of all GameLoop-specific content:

- No project-specific tasks in `AGENT_HANDOFF.md`, decisions in `DECISIONS.md`,
  task log, tool audits, or plans / artifacts.
- No GameLoop sibling-repo map in `RETRIEVAL_INDEX.md` (TBD placeholders ready
  for the new project's siblings).
- No GameLoop sensitive areas in `SECURITY_RULES.md` (generic OWASP baseline +
  TBD placeholders).
- No LightningJS / Smart TV section embedded in `CONVENTIONS.md` (lives in
  `.ai/extras/stack-lightning/` for opt-in copy — convention snippet + SDK
  reference + Registry deep-dive).
- No stack-specific Cursor rules (`lightning-components.mdc`,
  `lightning-screens-and-router.mdc`, `project-architecture.mdc`,
  `typescript-standards.mdc`) — generate per-project via `/harness-onboard`.

Personal defaults preserved:

- Spanish conversation / English on disk language convention.
- CodeGraph MCP integration block in `AGENTS.md` and the global `CLAUDE.md`.
- npm-based verification gate as the common default (configurable per project
  during onboarding).

## Tool entry points after install

Each tool has its own thin entry point that delegates to `.ai/`:

| Tool                    | Entry point                          | Tool dir       |
|-------------------------|--------------------------------------|----------------|
| Claude Code             | `CLAUDE.md`                          | `.claude/`     |
| OpenCode                | `AGENTS.md` + `opencode.json`        | `.opencode/`*  |
| Cursor                  | `.cursor/rules/*.mdc`                | `.cursor/`     |
| Antigravity 2.0 / CLI   | `AGENTS.md`                          | `.agents/`*    |

*`.opencode/agents/` and `.agents/agents/` ship with read-only mirrors of the review
personas so OpenCode and Antigravity can run the post-edit review gate locally.
`.agents/skills/` ships with portable operational skills. Unlike the other tool
directories, `.agents/` is harness-governed and must stay tracked in Git — see
"Post-install" above.


## Optional dependencies

The portable harness pre-wires two optional integrations. Both are safe to leave
configured if the corresponding tool is missing — the wiring simply no-ops — but
you can remove them outright if you do not use them:

### CodeGraph CLI

`opencode.json` declares an `mcp.codegraph` server, `AGENTS.md` documents
`codegraph_*` tool usage, and `.claude/settings.json` allows `codegraph` CLI
commands. These rely on the [`codegraph` CLI](https://github.com/Voids-Within/codegraph)
being installed on `PATH`. To remove:

1. Delete the `mcp` block from `opencode.json`.
2. Delete the `<!-- CODEGRAPH_START -->` … `<!-- CODEGRAPH_END -->` block from
   `AGENTS.md`.
3. Remove `Bash(codegraph*)` entries from `.claude/settings.json` allow list.
4. Delete `.cursor/rules/codegraph.mdc`.

### Node.js 18+

The harness's rotation script (`.ai/scripts/rotate-handoff.mjs`), archive script
(`.ai/scripts/archive-plan.mjs`), reconciliation detector (`.ai/scripts/reconcile-state.mjs`),
Claude Code hooks (`.claude/hooks/*.mjs`), and Antigravity hooks (`.agents/hooks/*.mjs`) are ESM
modules. They require Node 18+ on `PATH`. Without Node:

- The `SessionStart` status hook fails silently (does not block the session).
- Handoff rotation cannot run automatically; users must hand-rotate
  `AGENT_HANDOFF.md` → `TASK_LOG.md`.
- Block-destructive and protect-sensitive-paths PreToolUse hooks fail open
  (commands proceed). **For pure-Node-less projects, port the hooks to your
  shell environment before removing Node.**
- For Antigravity hooks (`.agents/hooks/*.mjs`) when enabled, without Node on `PATH` — or on a
  handler crash, timeout, or invalid JSON — Antigravity CLI `1.5.25+` fails open (the tool call
  proceeds to the default policy), whereas explicit `"deny"` responses with exit `0` still block
  (CLI `1.5.19` measured fail-closed; App failure semantics are unmeasured).
- `install.sh` cannot verify an **existing** `.agents/hooks.json` at the
  destination, so a reinstall over one refuses rather than risk switching off
  active protection silently; it names Node as the cause. A first install into a
  destination with no `.agents/hooks.json` never needs Node. `install.ps1` uses
  PowerShell's built-in JSON parser and has no such step.

If your project does not use Node, run `/harness-onboard` to adjust the
permission allow list (replace `npm run *` entries with your build/lint/test
commands).

## Security notes

- Installers never run network calls, never install dependencies, never modify
  anything outside the destination path you pass.
- The harness itself follows OWASP Top 10 hygiene (see `.ai/SECURITY_RULES.md`).
- Pre-shipped permission allow/deny lists in `.claude/settings.json` and
  `opencode.json` block: secret reads/edits, `.git/` writes, lockfile edits,
  destructive shell commands, installs, network commands, and force pushes.
- Review and adjust the allowlists for your project's actual command set
  during `/harness-onboard`.

## Updating the harness in an installed project

If you improve the portable kit and want to roll the change forward into an
existing project:

```bash
# Diff before applying
./install.sh --destination /path/to/project --dry-run

# Force-overwrite the canonical files. HARNESS.md and the tool adapters are
# replaced outright. Your memory layer (AGENT_HANDOFF.md, DECISIONS.md,
# PROJECT_CONTEXT.md, TASK_LOG.md, ...) and your policy files (CONVENTIONS.md,
# SECURITY_RULES.md) are preserved: each is listed under "Preserved:" and the
# new scaffold lands beside it as <name>.incoming-<timestamp> for you to merge.
./install.sh --destination /path/to/project --force
```

`--force --yes` is safe to run unattended in CI for this reason: it cannot
destroy accumulated project memory. To genuinely reset one of those files,
delete it first — that is explicit and local, which an unattended overwrite is
not.

### Reconciling an upgrade

Preservation protects your content but leaves the kit's improvements sitting in the
sidecars. The harness tracks that debt for you rather than trusting anyone to
remember it:

```bash
# What is outstanding, and what each incoming scaffold actually adds
node .ai/scripts/reconcile-state.mjs
```

The same detector is reported at the start of every Claude Code session and by
`/harness-check` in all four tools, so an unmerged upgrade stays visible until it is
resolved. To work through it, run `/harness-reconcile` (Claude Code and Antigravity;
paste `.claude/commands/harness-reconcile.md` as a plain prompt in Cursor and
OpenCode). It walks the detector's plan in order, proposes each missing section as a
concrete edit, and never edits or deletes a sidecar without your confirmation.

The detector is read-only and never merges by itself. Automatically rewriting
`SECURITY_RULES.md` from a vendor-supplied scaffold is exactly the unreviewed policy
change the preservation rule exists to prevent.

For surgical updates of individual files, copy them by hand. The installer
intentionally has no per-file selector — that would invite drift.
