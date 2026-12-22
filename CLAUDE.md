# Claude Code Instructions

This repository keeps the canonical AI workspace in `.ai/`. This file is intentionally thin —
the hub. Durable project knowledge lives in `.ai/`, not here.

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
| Self-test | `/harness-check` |
| Onboarding | `/harness-onboard` |
| Drift review | `/harness-review` |
| Rotate handoff | `/handoff-complete` |
| Auto-Evolve | `/harness-evolve` |
| Add rule | `"Save this as a rule: <text>"` → wait for confirmation |
| Create plan | Copy `.ai/plans/_template.md`, set `status: draft` |

## Security & Escalation

Follow `@.ai/SECURITY_RULES.md` and OWASP Top 10. Never read secrets. Never commit;
the human handles commits. Ask before installs, network, destructive ops, or edits to
auth, CORS, CSP, CI/CD, or deployment code.

Resolve codebase/tool questions autonomously before asking. Make reversible,
documented assumptions for trivial details; escalate only material requirements,
architecture, security risk, or mandatory approvals.

## Language convention

- Conversation, questions, clarifications: Spanish.
- Everything written to disk (code, comments, commits, PRs, docs, handoffs, logs): English.

## Verification & Self-Correction

After code edits, run the project's configured verification commands recorded in
`@.ai/PROJECT_CONTEXT.md`, safely inferred from the project manifest (such as
`package.json`, `pyproject.toml`, or `Cargo.toml`, when present), or available as
standalone repository test commands (for example, `node --test .claude/hooks/*.test.mjs`
after editing hooks). If any gate fails, diagnose and fix iteratively until it passes.
Skip only if the repo has no matching checks.

## Harness verification protocol (no false positives)

Prefer direct exact-path `Read` as primary existence evidence; never report a file as
missing from pattern search alone. Separate `Present`, `Missing` (confirmed by two
checks), and `Inconclusive`.

## Post-Edit Review Gate

Ordinary source, docs, and test changes need no review subagent: run the project's
checks and finish. Follow `@.ai/HARNESS.md` "Post-Edit Review Gate" only when the user
asks for a review or the change is high-risk: auth, secrets, payment or billing,
CORS or CSP, dependencies, CI/CD, containers, deployment, data or migrations,
harness files, a new top-level directory with more than docs or tests, or a very
large change. The Claude
Code `Stop` hook in `.claude/settings.json` enforces the high-risk routes at turn end.

## Lazy loading rule

**Do NOT preemptively load all referenced files at session start.** Read the two
session-start files above, then load others only when the task requires them.
Files marked "if present" are optional; their absence is normal and not an error or warning.
