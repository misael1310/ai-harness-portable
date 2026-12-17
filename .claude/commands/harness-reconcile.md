---
description: Merge the .incoming-<timestamp> scaffolds a harness upgrade left behind, one file at a time, guided by the deterministic detector. Never deletes a sidecar without confirmation.
allowed-tools: Bash(node .ai/scripts/reconcile-state.mjs:*), Read, Edit
---

Reconcile pending harness upgrades.

When an upgrade meets a state file you had diverged, the installer preserved **your** copy and
wrote the incoming scaffold beside it as `<name>.incoming-<timestamp>`. This command works
through those, one at a time.

**The detector decides the work and its order. You do not.** Do not scan for sidecars yourself,
do not reorder the plan, and do not skip an item because it looks unimportant.

1. Build the plan:

   ```
   node .ai/scripts/reconcile-state.mjs --json
   ```

   If `status` is not `"ok"` or `errors` is non-empty, report the incomplete-scan errors and stop for human resolution — do **not** proceed on incomplete evidence.
   Otherwise, if `pending` is `0`, report `Nothing to reconcile` and stop. Do not continue.

2. Work `items` in the exact order returned. For **each** item, in turn:

   a. If `liveUnreadable` is `true`, do **not** treat the file as missing or overwrite it: report the unreadable/unsafe live file and ask the human how to proceed.
   b. If `liveMissing` is `true`, do **not** merge: read the `sidecar`, report that the live file is gone, and ask the human whether to restore it from the sidecar.
   c. Read the live file and its `sidecar`. (If an earlier sidecar for the same live file already had edits applied in this session, re-read the updated live file or re-run `node .ai/scripts/reconcile-state.mjs --json` before evaluating the next sidecar so already-merged sections or keys are not proposed again.)
   d. Report **both** additions (`missingSections` / `missingKeys`) **and** differences in existing content (`changedSections`, `changedKeys`, `preambleChanged`, or `jsonParseError`) — never skip diffing existing sections just because `missingSections` or `missingKeys` is non-empty. If all change lists are empty and `identical` is `false`, diff the two and report local-only differences.
   e. Propose additions as concrete inserts that leave existing content untouched, and separately show any diffs in `changedSections`, `changedKeys`, or `preambleChanged`. **Never silently overwrite or delete existing content** — require explicit confirmation for additions and separate explicit confirmation before amending any existing section/key or retaining the local version as-is.
   f. Apply only the confirmed edits.
   g. Ask whether to delete the sidecar only after both additions and existing-content differences have been reviewed. Delete it only on an explicit `yes`. If they decline, leave it: the detector will keep reporting it, which is the intended behaviour.

3. After the last item, re-run the detector and report the remaining count.

Constraints:

- `.ai/SECURITY_RULES.md` and `.ai/CONVENTIONS.md` carry project policy. Never merge a change to
  either without showing the exact added text first — an unreviewed policy edit is the failure
  this whole mechanism exists to prevent.
- Never merge in the other direction (live → sidecar).
- If the human stops mid-plan, report which items remain by index and file so the next session
  resumes from the detector, not from memory.
