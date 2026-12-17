---
name: harness-plan-archive
description: Archive a completed plan to .ai/plans/archive/ after verifying status: done. Run before handoff rotation.
---

# Harness Plan Archive

Archive a completed plan file into the historical archive directory.

## Procedure

1. Verify that the target plan at `.ai/plans/<plan-file>.md` exists and its frontmatter `status` is `done`. If not `done`, warn and stop.
2. Execute the archival script:
   ```bash
   node .ai/scripts/archive-plan.mjs .ai/plans/<plan-file>.md
   ```
3. Confirm the file was moved to `.ai/plans/archive/<plan-file>.md`.
4. Remind the human: Run `handoff-complete` next to rotate the handoff (archive-plan runs before handoff rotation per closure ordering rules).

If the script returns an error, report the exact error message and stop.
