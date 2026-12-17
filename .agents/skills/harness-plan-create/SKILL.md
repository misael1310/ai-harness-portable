---
name: harness-plan-create
description: Create an implementation plan by copying .ai/plans/_template.md, filling sections, and linking the plan in AGENT_HANDOFF.md without implementing.
---

# Harness Plan Create

Scaffold a structured implementation plan following `.ai/CONVENTIONS.md` "Plans Convention".

## Procedure

1. Read `.ai/plans/_template.md` to retrieve the canonical plan structure.
2. Create the new plan file at `.ai/plans/<ticket-id>-<kebab-summary>.md` (all lowercase).
3. Set required frontmatter:
   ```yaml
   ---
   status: draft
   ticket: <ticket-id>
   branch: feature/<ticket-id>-<kebab-summary>
   created: YYYY-MM-DD
   last_updated: YYYY-MM-DD
   ---
   ```
4. Fill each canonical section: Goal, Non-goals, Acceptance criteria, Approach, Risks, Verification, Open questions.
5. Update `.ai/AGENT_HANDOFF.md`:
   - "Current task" → Task title from the plan.
   - "Plan" pointer → `Plan file: .ai/plans/<plan-filename>.md · status: draft`.
   - "Current status" → Check `[x] Plan ready`.
6. **Do not implement.** Report the created plan path and wait for human approval before making code edits.
