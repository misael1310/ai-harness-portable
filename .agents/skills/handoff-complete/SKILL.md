---
name: handoff-complete
description: Rotate the current AGENT_HANDOFF.md into TASK_LOG.md and reset to a clean scaffold for the next task. Use when finishing a task.
---

# Handoff Complete

Rotate the current task record into the archive and prepare a clean handoff scaffold.

## Procedure

1. Run the tool-agnostic handoff rotation script:
   ```bash
   node .ai/scripts/rotate-handoff.mjs
   ```

2. After the script reports success:
   - Read the freshly scaffolded `.ai/AGENT_HANDOFF.md`.
   - Fill in the new task title, goal, non-goals, and branch pointers.
   - Confirm scope with the human before starting implementation.

3. If the script reports a monthly archive rollover (`.ai/archive/TASK_LOG-YYYY-MM.md`), notify the human.

Do not edit `.ai/TASK_LOG.md` or archive files by hand. The script is the single source of truth for the handoff lifecycle across all AI tools.
