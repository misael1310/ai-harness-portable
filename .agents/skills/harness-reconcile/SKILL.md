---
name: harness-reconcile
description: Merge the .incoming-<timestamp> scaffolds a harness upgrade left behind, one file at a time, guided by the deterministic detector. Requires human confirmation before every edit.
---

# Harness Reconcile

When an upgrade meets a state file the consumer had diverged, the installer preserves their copy
and writes the incoming scaffold beside it as `<name>.incoming-<timestamp>`. This skill works
through those sidecars.

**The detector decides the work and its order.** Do not scan for sidecars independently, do not
reorder the plan, and do not skip items.

## Procedure

1. Build the plan:

   ```bash
   node .ai/scripts/reconcile-state.mjs --json
   ```

   If `status` is not `"ok"` or `errors` is non-empty, report the incomplete-scan errors and stop for human resolution — do **not** proceed on incomplete evidence.
   Otherwise, if `pending` is `0`, report `Nothing to reconcile` and stop.

2. For each entry in `items`, in the returned order:
   - If `liveUnreadable` is `true`, do not treat it as missing or overwrite — report the unreadable/unsafe live file and pause.
   - If `liveMissing` is `true`, do not merge — read the `sidecar`, report that the live file is gone, and ask whether to restore it from the sidecar.
   - Read the live file and its `sidecar`. (If an earlier sidecar for the same live file already had edits applied in this session, re-read the updated live file or re-run `node .ai/scripts/reconcile-state.mjs --json` before evaluating the next sidecar so already-merged sections or keys are not proposed again.)
   - Report **both** additions (`missingSections` / `missingKeys`) **and** differences in existing content (`changedSections`, `changedKeys`, `preambleChanged`, or `jsonParseError`) — never skip diffing existing sections because `missingSections` or `missingKeys` is non-empty. If all change lists are empty and `identical` is `false`, diff and report local-only differences.
   - Propose additions as concrete inserts leaving existing content untouched, and separately show any diffs in `changedSections`, `changedKeys`, or `preambleChanged`. Never silently overwrite or delete existing content; wait for explicit human confirmation before editing.
   - Ask before deleting the sidecar only after both additions and existing-content differences are reviewed; delete only on an explicit `yes`.

3. Re-run the detector and report the remaining count.

## Constraints

- `.ai/SECURITY_RULES.md` and `.ai/CONVENTIONS.md` hold project policy. Always show the exact
  added text before merging either.
- Never merge in the reverse direction (live → sidecar).
- On interruption, report the remaining items by index and file; the next session resumes from
  the detector output, never from memory.
