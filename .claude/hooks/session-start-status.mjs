#!/usr/bin/env node
/**
 * SessionStart hook (matcher: startup|resume).
 *
 * Read-only status report printed at the beginning of every Claude Code session. Confirms the
 * canonical AI workspace files are present, prints the current task title from
 * `AGENT_HANDOFF.md`, and surfaces harness-state telemetry (rotation count and days since
 * last harness review).
 *
 * Output goes to stdout. The hook never blocks the session; it only informs.
 */

import fs from "node:fs/promises";
import path from "node:path";
import url, { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const AI_DIR = path.join(REPO_ROOT, ".ai");
const CANONICAL_MANIFEST = path.join(AI_DIR, "canonical-files.json");
const RECONCILE_SCRIPT = path.join(AI_DIR, "scripts", "reconcile-state.mjs");

// If `.ai/extras/multi-repo/` is adopted, add "RETRIEVAL_INDEX.md" to the manifest.
let CANONICAL_FILES = null;

async function _loadCanonicalFiles() {
  try {
    const raw = await fs.readFile(CANONICAL_MANIFEST, "utf8");
    const manifest = JSON.parse(raw);
    return manifest.canonical_files ?? [];
  } catch {
    // Fallback if manifest is missing — keep the hook resilient.
    return [
      "PROJECT_CONTEXT.md",
      "SECURITY_RULES.md",
      "AGENT_HANDOFF.md",
      "CONVENTIONS.md",
      "HARNESS.md",
      "DECISIONS.md",
      "PROJECT_INDEX.md",
      "TOOLS_AUDIT.md",
      "TASK_LOG.md",
      "scripts/rotate-handoff.mjs",
      "scripts/archive-plan.mjs",
    ];
  }
}

/**
 * Pending upgrade reconciliations, from the same detector /harness-reconcile uses, so the two
 * surfaces can never disagree about how much is outstanding. Returns null when the script is
 * absent (older installs) or unreadable — the status report degrades, it never fails.
 */
async function _pendingReconciliations() {
  try {
    const { buildPlan, STATE_FILES } = await import(url.pathToFileURL(RECONCILE_SCRIPT).href);
    const plan = await buildPlan();
    const allowlist = Array.isArray(STATE_FILES) ? new Set(STATE_FILES) : null;
    if (allowlist && Array.isArray(plan?.items)) {
      plan.items = plan.items.filter((i) => allowlist.has(i.file));
      plan.pending = plan.items.length;
    }
    return plan;
  } catch {
    return null;
  }
}

const REVIEW_REMINDER_EVERY_N_DAYS = 90;
const REVIEW_REMINDER_EVERY_N_ROTATIONS = 10;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

async function _exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function _readJsonIfExists(filePath) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function _currentTaskTitle() {
  const handoff = path.join(AI_DIR, "AGENT_HANDOFF.md");
  try {
    const raw = await fs.readFile(handoff, "utf8");
    const match = raw.match(/Task title:\s*(.+)/);
    return match?.[1]?.trim() || "(no current task)";
  } catch {
    return "(AGENT_HANDOFF.md missing)";
  }
}

async function main() {
  const lines = ["[harness] SessionStart status:"];

  const canonicalFiles = await _loadCanonicalFiles();
  const missing = [];
  for (const rel of canonicalFiles) {
    const ok = await _exists(path.join(AI_DIR, rel));
    if (!ok) missing.push(`.ai/${rel}`);
  }
  lines.push(`  Canonical files: ${canonicalFiles.length - missing.length}/${canonicalFiles.length} present`);
  if (missing.length) lines.push(`  Missing: ${missing.join(", ")}`);

  const task = await _currentTaskTitle();
  lines.push(`  Current task: ${task}`);

  const state = await _readJsonIfExists(path.join(AI_DIR, ".harness-state.json"));
  if (!state) {
    lines.push(`  Harness state: no .harness-state.json yet — run /harness-onboard.`);
  } else {
    const rotations = state.rotation_count_since_last_review ?? 0;
    let daysLine = "no review recorded";
    if (state.last_review_iso) {
      const days = Math.floor((Date.now() - new Date(state.last_review_iso).getTime()) / MS_PER_DAY);
      daysLine = `${days} days since last review`;
    }
    lines.push(`  Harness state: ${rotations} rotations since last review · ${daysLine}`);

    const reasons = [];
    if (rotations >= REVIEW_REMINDER_EVERY_N_ROTATIONS) reasons.push("rotation threshold");
    if (state.last_review_iso) {
      const days = Math.floor((Date.now() - new Date(state.last_review_iso).getTime()) / MS_PER_DAY);
      if (days >= REVIEW_REMINDER_EVERY_N_DAYS) reasons.push("calendar threshold");
    } else {
      reasons.push("no review recorded");
    }
    if (reasons.length) {
      lines.push(`  Reminder: harness review due (${reasons.join(", ")}). Run /harness-review.`);
    }
  }

  const reconcile = await _pendingReconciliations();
  if (reconcile === null) {
    lines.push("  Pending reconciliation: status unavailable. Run node .ai/scripts/reconcile-state.mjs.");
  } else {
    if (reconcile.pending > 0) {
      const uniqueFiles = [...new Set(reconcile.items.map((i) => i.file))];
      const names = uniqueFiles.join(", ");
      const summary =
        reconcile.pending === uniqueFiles.length
          ? `${uniqueFiles.length} file(s) kept your content during an upgrade (${names}).`
          : `${reconcile.pending} pending sidecar(s) across ${uniqueFiles.length} file(s) (${names}).`;
      lines.push(`  Pending reconciliation: ${summary} Run /harness-reconcile.`);
    }
    if (reconcile.status !== "ok" || (reconcile.errors && reconcile.errors.length > 0)) {
      lines.push(
        `  Pending reconciliation warning: scan incomplete (${reconcile.errors?.length ?? 1} error(s)). Run node .ai/scripts/reconcile-state.mjs.`
      );
    }
  }

  lines.push(`  Tip: run /harness-check for a deeper read-only verification.`);
  process.stdout.write(lines.join("\n") + "\n");
  process.exit(0);
}

main().catch((err) => {
  process.stderr.write(`session-start-status hook error: ${err.message}\n`);
  process.exit(0);
});
