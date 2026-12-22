# AGENTS.md

This repository uses `.ai/` as the canonical AI workspace shared across coding agents.
Keep this hub concise and under 80 lines.

## Always loaded

- **Language:** Spanish in conversation/questions; English for all disk artifacts. Never commit.
- **Security:** Never read secrets, `.env`, or keys; ask before installs, network, or destructive ops.
- **Verification:** After code edits, run commands recorded in `.ai/PROJECT_CONTEXT.md`, safely inferred from the project manifest, or available standalone repo tests (e.g. `node --test .claude/hooks/*.test.mjs` for hooks). Skip only if none exist.
- **Escalation:** Resolve repo/tool questions autonomously; use reversible documented assumptions for trivial details; pause and ask only for material requirements, architecture, security risk, or mandatory approvals.
- **Tool entry points:** `CLAUDE.md` + `.claude/`, `opencode.json`, `.cursor/rules/*.mdc`.

## Session start — read these first, always

```
@.ai/AGENT_HANDOFF.md
@.ai/PROJECT_CONTEXT.md
```

## Lazy-load on demand — read only when the task touches that area

| When... | Read |
|---|---|
| Writing or reviewing code | `@.ai/CONVENTIONS.md` |
| Auth, tokens, secrets, CORS, CSP, analytics | `@.ai/SECURITY_RULES.md` |
| Handoff, self-test, maintenance, adding rules | `@.ai/HARNESS.md` |
| Architectural decisions | `@.ai/DECISIONS.md` |
| Exploring the codebase | `@.ai/PROJECT_CONTEXT.md` (and `@.ai/PROJECT_INDEX.md` if present) |
| Multi-repo runtime contracts | `@.ai/RETRIEVAL_INDEX.md` (if present; multi-repo extra) |
| Onboarding, drift review, or handoff rotation | `@.ai/TASK_LOG.md` (and `@.ai/TOOLS_AUDIT.md` if present) |

## Commands reference

| Action | How |
|---|---|
| Self-test | Follow `.claude/commands/harness-check.md` |
| Onboarding | Follow `.claude/commands/harness-onboard.md` |
| Drift review | Follow `.claude/commands/harness-review.md` |
| Rotate handoff | `node .ai/scripts/rotate-handoff.mjs` |
| Auto-Evolve | Follow `.claude/commands/harness-evolve.md` |
| Add rule | `"Save this as a rule: <text>"` → wait for confirmation |
| Create plan | Copy `.ai/plans/_template.md`, set `status: draft` |

## Lazy loading & file checks

Do NOT preemptively load all referenced files at session start. Read the two
session-start files above, then load others only when the task requires them.
Files marked "if present" are optional; their absence is normal and not an error or warning.
For file-existence checks, prefer direct exact-path reads over search/glob alone.

## Post-Edit Review Gate

Ordinary source, docs, and test changes need no review subagent: run the project's
checks and finish. Follow `.ai/HARNESS.md` "Post-Edit Review Gate" only when the user
asks for a review or the change is high-risk: auth, secrets, payment or billing,
CORS or CSP, dependencies, CI/CD, containers, deployment, data or migrations,
harness files, a new top-level directory with more than docs or tests, or a very
large change.

## Optional CodeGraph MCP

Use `codegraph_*` tools only if `.codegraph/` already exists and the MCP server is running; otherwise use native search and do not ask to initialize it.
