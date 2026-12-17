#!/usr/bin/env node
/**
 * Pending-reconciliation detector.
 *
 * When an upgrade meets a state file the consumer has diverged (see STATE_FILES in install.sh /
 * install.ps1), the installer preserves their copy and drops the incoming scaffold beside it as
 * `<name>.incoming-<timestamp>`. That sidecar is easy to forget, and a forgotten sidecar means a
 * project silently running on stale policy. This script makes the debt visible and keeps it
 * visible until it is paid.
 *
 * It is READ-ONLY and deterministic: it never edits, merges or deletes anything, performs no
 * network access, and given the same tree always emits the same plan in the same order. The
 * merge itself is a human judgement call assisted by `/harness-reconcile`; this script decides
 * *what* is outstanding and *in what order*, so that decision is never left to a model.
 *
 * Usage:
 *   node .ai/scripts/reconcile-state.mjs           # human-readable report
 *   node .ai/scripts/reconcile-state.mjs --json    # machine-readable plan
 *   node .ai/scripts/reconcile-state.mjs --quiet   # print nothing when clean and error-free
 *
 * Always exits 0. Callers are status surfaces (SessionStart, /harness-check) that must never
 * block a session on a reporting failure, while still surfacing incomplete scans explicitly.
 */

import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");

/**
 * Canonical allowlist of installer-preserved state files. Must stay in exact parity with
 * `STATE_FILES` in `install.sh` and `$stateFiles` in `install.ps1`.
 */
export const STATE_FILES = Object.freeze([
  ".ai/.harness-state.json",
  ".ai/AGENT_HANDOFF.md",
  ".ai/TASK_LOG.md",
  ".ai/DECISIONS.md",
  ".ai/PROJECT_CONTEXT.md",
  ".ai/PROJECT_INDEX.md",
  ".ai/RETRIEVAL_INDEX.md",
  ".ai/TOOLS_AUDIT.md",
  ".ai/CONVENTIONS.md",
  ".ai/SECURITY_RULES.md",
]);

const ALLOWED_BASE_NAMES = new Set(STATE_FILES.map((p) => p.slice(".ai/".length)));

// Matches the sidecar suffix the installers write: `.incoming-YYYYmmdd-HHMMSS`, plus the `-N`
// the installers append when two runs land in the same second. Anchored at the end so a file
// merely *containing* that text elsewhere in its name is not treated as a sidecar. Keep this
// grammar and the installers' `sidecar_path` / `Get-SidecarPath` in step: a sidecar this regex
// does not recognize is a delivery that is never reported as pending.
const SIDECAR_RE = /^(?<base>.+)\.incoming-(?<stamp>\d{8}-\d{6}(?:-\d+)?)$/;

// Markdown ATX headings, levels 2 and 3. Level 1 is the document title and is not a merge unit.
// Require whitespace before optional closing `#`s so `## C#` and `## C` stay distinct.
const HEADING_RE = /^(#{2,3})\s+(.+?)(?:\s+#+)?\s*$/;

// A fence opens with 3+ backticks or tildes and closes only with the SAME character, at the
// same length or longer, with no trailing non-whitespace text (CommonMark 4.5). A plain
// `inFence = !inFence` toggle or missing trailing-text check desynchronizes on nested blocks
// or info-string lines (e.g. ```` ```ts ````) and misreads headings inside code samples.
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;

function _normalizeBodyLines(lines) {
  return lines.join("\n").replace(/\n+$/, "");
}

/**
 * Parses H2/H3 sections and their normalized bodies, plus the preamble before the first H2/H3.
 * Duplicate section keys preserve the first occurrence.
 */
function _sectionsWithBodies(markdown) {
  const seen = new Set();
  const out = [];
  const preambleLines = [];
  let current = null;
  let fence = null;

  for (const line of markdown.split(/\r?\n/)) {
    const f = FENCE_RE.exec(line);
    if (f) {
      const marker = f[1];
      const rest = f[2];
      if (fence === null) {
        if (marker[0] !== "`" || !rest.includes("`")) {
          fence = marker;
          if (current) current.lines.push(line);
          else preambleLines.push(line);
          continue;
        }
      } else if (marker[0] === fence[0] && marker.length >= fence.length && rest.trim() === "") {
        fence = null;
        if (current) current.lines.push(line);
        else preambleLines.push(line);
        continue;
      } else {
        if (current) current.lines.push(line);
        else preambleLines.push(line);
        continue;
      }
    }
    if (fence === null) {
      const m = HEADING_RE.exec(line);
      if (m) {
        // Internal runs of whitespace are collapsed: `## A  B` and `## A B` render identically.
        const title = m[2].trim().replace(/\s+/g, " ");
        const key = `${m[1].length}:${title.toLowerCase()}`;
        if (!seen.has(key)) {
          seen.add(key);
          current = { level: m[1].length, title, key, lines: [] };
          out.push(current);
          continue;
        }
      }
    }
    if (current) current.lines.push(line);
    else preambleLines.push(line);
  }

  return {
    preamble: _normalizeBodyLines(preambleLines),
    sections: out.map((s) => ({
      level: s.level,
      title: s.title,
      key: s.key,
      body: _normalizeBodyLines(s.lines),
    })),
  };
}

/**
 * Line endings are normalized before the equality test. A consumer on Windows whose editor
 * saved CRLF would otherwise be told a byte-identical file "differs", and the sidecar would be
 * reported as pending forever. The installers' own preserve check stays a byte comparison on
 * purpose (conservative there); here the question is what a human still has to merge.
 */
function _sameContent(a, b) {
  return a.replace(/\r\n/g, "\n") === b.replace(/\r\n/g, "\n");
}

function _parseJsonObject(text) {
  try {
    const value = JSON.parse(text);
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    return value;
  } catch {
    return null;
  }
}

function _canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(_canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${_canonicalJson(value[k])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

function _isInsideRoot(candidatePath, rootPath) {
  const norm = (p) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  const cand = norm(candidatePath);
  const root = norm(rootPath);
  return cand === root || cand.startsWith(`${root}${path.sep}`);
}

/**
 * Validates that `.ai` exists as a real (non-symlink) directory inside `realRepoRoot`.
 * Returns `{ state: "absent" | "ready" | "error", realAiDir?, error? }`.
 */
async function _inspectAiRoot(aiDir, realRepoRoot) {
  let stat;
  try {
    stat = await fs.lstat(aiDir);
  } catch (err) {
    if (err?.code === "ENOENT") return { state: "absent" };
    return {
      state: "error",
      error: { file: ".ai", code: err?.code || "READ_ERROR", message: "Could not inspect .ai directory" },
    };
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    return {
      state: "error",
      error: { file: ".ai", code: "UNSAFE_ROOT", message: ".ai must be a real directory" },
    };
  }
  try {
    const realAiDir = await fs.realpath(aiDir);
    if (!_isInsideRoot(realAiDir, realRepoRoot)) {
      return {
        state: "error",
        error: { file: ".ai", code: "UNSAFE_ROOT", message: ".ai resolves outside repository root" },
      };
    }
    return { state: "ready", realAiDir };
  } catch (err) {
    return {
      state: "error",
      error: { file: ".ai", code: err?.code || "READ_ERROR", message: "Could not resolve .ai directory" },
    };
  }
}

async function _readRegularInsideAi(filePath, relPath, realAiDir) {
  let stat;
  try {
    stat = await fs.lstat(filePath);
  } catch (err) {
    if (err?.code === "ENOENT") return { status: "missing" };
    return {
      status: "unreadable",
      error: { file: relPath, code: err?.code || "READ_ERROR", message: "Could not inspect file" },
    };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return {
      status: "unreadable",
      error: { file: relPath, code: "UNSAFE_FILE", message: "Target is not a regular file" },
    };
  }
  try {
    const realFile = await fs.realpath(filePath);
    if (!_isInsideRoot(realFile, realAiDir)) {
      return {
        status: "unreadable",
        error: { file: relPath, code: "UNSAFE_FILE", message: "Target resolves outside .ai" },
      };
    }
    const content = await fs.readFile(filePath, "utf8");
    return { status: "ok", content };
  } catch (err) {
    return {
      status: "unreadable",
      error: { file: relPath, code: err?.code || "READ_ERROR", message: "Could not read file" },
    };
  }
}

/**
 * The reconciliation plan: one item per allowlisted sidecar under `.ai/`, ordered by relative
 * path so two runs on the same tree always produce the same sequence of steps. Incomplete scans
 * or unreadable targets are reported explicitly in `status` and `errors`.
 */
export async function buildPlan(repoRoot = REPO_ROOT) {
  let realRepoRoot;
  try {
    realRepoRoot = await fs.realpath(repoRoot);
  } catch (err) {
    return {
      status: "incomplete",
      pending: 0,
      items: [],
      errors: [{ file: ".", code: err?.code || "READ_ERROR", message: "Could not resolve repository root" }],
    };
  }

  const aiDir = path.join(repoRoot, ".ai");
  const rootCheck = await _inspectAiRoot(aiDir, realRepoRoot);
  if (rootCheck.state === "absent") return { status: "ok", pending: 0, items: [], errors: [] };
  if (rootCheck.state === "error") {
    return { status: "incomplete", pending: 0, items: [], errors: [rootCheck.error] };
  }

  let entries;
  try {
    entries = await fs.readdir(aiDir, { withFileTypes: true });
  } catch (err) {
    return {
      status: "incomplete",
      pending: 0,
      items: [],
      errors: [{ file: ".ai", code: err?.code || "READ_ERROR", message: "Could not list .ai directory" }],
    };
  }

  const items = [];
  const errors = [];

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, "en"))) {
    const m = SIDECAR_RE.exec(entry.name);
    if (!m || !ALLOWED_BASE_NAMES.has(m.groups.base)) continue;

    const baseRel = `.ai/${m.groups.base}`;
    const sidecarRel = `.ai/${entry.name}`;
    const sidecarFull = path.join(aiDir, entry.name);
    const liveFull = path.join(aiDir, m.groups.base);

    const sidecarRead = await _readRegularInsideAi(sidecarFull, sidecarRel, rootCheck.realAiDir);
    if (sidecarRead.status !== "ok") {
      if (sidecarRead.error) errors.push(sidecarRead.error);
      continue;
    }

    const liveRead = await _readRegularInsideAi(liveFull, baseRel, rootCheck.realAiDir);
    if (liveRead.status === "unreadable") errors.push(liveRead.error);

    const live = liveRead.status === "ok" ? liveRead.content : null;
    const item = {
      file: baseRel,
      sidecar: sidecarRel,
      timestamp: m.groups.stamp,
      liveMissing: liveRead.status === "missing",
      liveUnreadable: liveRead.status === "unreadable",
      identical: live !== null && _sameContent(live, sidecarRead.content),
      missingSections: [],
      changedSections: [],
      preambleChanged: false,
      missingKeys: [],
      changedKeys: [],
      jsonParseError: false,
    };

    if (baseRel.endsWith(".json")) {
      const incObj = _parseJsonObject(sidecarRead.content);
      const liveObj = live !== null ? _parseJsonObject(live) : null;
      if (!incObj || (live !== null && !liveObj)) {
        item.jsonParseError = true;
        errors.push({
          file: live !== null && !liveObj ? baseRel : sidecarRel,
          code: "INVALID_JSON",
          message: "Could not parse JSON state file",
        });
      } else if (live !== null && !item.identical) {
        const liveKeys = new Set(Object.keys(liveObj));
        const incKeys = Object.keys(incObj).sort();
        item.missingKeys = incKeys.filter((k) => !liveKeys.has(k));
        item.changedKeys = incKeys.filter(
          (k) => liveKeys.has(k) && _canonicalJson(liveObj[k]) !== _canonicalJson(incObj[k]),
        );
      }
    } else if (live !== null && !item.identical) {
      const liveParsed = _sectionsWithBodies(live);
      const incParsed = _sectionsWithBodies(sidecarRead.content);
      item.preambleChanged = liveParsed.preamble !== incParsed.preamble;
      const liveByKey = new Map(liveParsed.sections.map((s) => [s.key, s]));
      for (const sec of incParsed.sections) {
        const existing = liveByKey.get(sec.key);
        if (!existing) item.missingSections.push(sec.title);
        else if (existing.body !== sec.body) item.changedSections.push(sec.title);
      }
    }
    items.push(item);
  }

  items.sort((a, b) => a.file.localeCompare(b.file, "en") || a.sidecar.localeCompare(b.sidecar, "en"));
  return {
    status: errors.length > 0 ? "incomplete" : "ok",
    pending: items.length,
    items,
    errors,
  };
}

function render(plan) {
  if (plan.pending === 0 && plan.errors.length === 0) {
    return "Harness state: no pending reconciliations.";
  }
  const lines = [];
  if (plan.errors.length > 0) {
    lines.push(`Harness state: scan incomplete (${plan.errors.length} error(s)):`);
    for (const err of plan.errors) lines.push(`  - ${err.file} [${err.code}]: ${err.message}`);
    if (plan.pending > 0) lines.push("");
  }
  if (plan.pending > 0) {
    lines.push(
      `Harness state: ${plan.pending} pending reconciliation${plan.pending === 1 ? "" : "s"}.`,
      "",
    );
  }
  plan.items.forEach((item, i) => {
    lines.push(`${i + 1}. ${item.file}  (incoming ${item.timestamp})`);
    if (item.liveUnreadable) {
      lines.push("   The live file could not be read safely; resolve the error before reconciling.");
    } else if (item.jsonParseError) {
      lines.push("   Could not parse live or incoming JSON; inspect both files before merging.");
    } else if (item.liveMissing) {
      lines.push(`   The live file is gone. Review ${item.sidecar} and restore it.`);
    } else if (item.identical) {
      lines.push("   Identical to your copy — nothing to merge; the sidecar can be deleted.");
    } else {
      let printedDetail = false;
      if (item.missingKeys.length) {
        lines.push(`   Keys only in the incoming version: ${item.missingKeys.join(", ")}`);
        printedDetail = true;
      }
      if (item.changedKeys.length) {
        lines.push(`   Existing keys with changed values: ${item.changedKeys.join(", ")}`);
        printedDetail = true;
      }
      if (item.missingSections.length) {
        lines.push(`   Sections only in the incoming version: ${item.missingSections.join(", ")}`);
        printedDetail = true;
      }
      if (item.changedSections.length) {
        lines.push(`   Existing sections with changed content: ${item.changedSections.join(", ")}`);
        printedDetail = true;
      }
      if (item.preambleChanged) {
        lines.push("   Document preamble/header changed in the incoming version.");
        printedDetail = true;
      }
      if (!printedDetail) {
        lines.push("   Content differs outside tracked incoming sections (e.g. local-only edits). Diff before deleting.");
      }
    }
    lines.push(`   Compare: ${item.file}  <->  ${item.sidecar}`);
  });
  if (plan.pending > 0) {
    lines.push("", "Run /harness-reconcile to work through these one at a time.");
  }
  return lines.join("\n");
}

async function main() {
  const args = new Set(process.argv.slice(2));
  let plan;
  try {
    plan = await buildPlan();
  } catch {
    plan = {
      status: "incomplete",
      pending: 0,
      items: [],
      errors: [{ file: ".ai", code: "UNEXPECTED_ERROR", message: "Unexpected reconciliation detector failure" }],
    };
  }
  if (args.has("--json")) {
    process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
  } else if (!(args.has("--quiet") && plan.pending === 0 && plan.errors.length === 0)) {
    process.stdout.write(`${render(plan)}\n`);
  }
}

function _isDirectExecution() {
  if (!process.argv[1]) return false;
  const selfPath = fileURLToPath(import.meta.url);
  try {
    const entryReal = realpathSync(process.argv[1]);
    const selfReal = realpathSync(selfPath);
    return process.platform === "win32"
      ? entryReal.toLowerCase() === selfReal.toLowerCase()
      : entryReal === selfReal;
  } catch {
    const entryResolved = path.resolve(process.argv[1]);
    const selfResolved = path.resolve(selfPath);
    return process.platform === "win32"
      ? entryResolved.toLowerCase() === selfResolved.toLowerCase()
      : entryResolved === selfResolved;
  }
}

if (_isDirectExecution()) {
  main().catch(() => process.exit(0));
}
