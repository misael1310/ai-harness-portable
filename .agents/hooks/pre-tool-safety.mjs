#!/usr/bin/env node
/**
 * PreToolUse hook for Antigravity 2.0.
 *
 * Ships disabled by default in `.agents/hooks.json`. When enabled it is the primary local
 * deterministic control over what the agent may do, so it mediates the **complete** documented
 * tool set rather than a sample of it: every documented tool name has an explicit disposition,
 * and anything unrecognized falls through to `force_ask`. There is no implicit `allow` — the
 * `allow` class is explicit and closed.
 *
 * Design rules this file must keep (all of them are load-bearing):
 *
 * - **Never fail open.** Empty stdin, unparseable JSON, and unclassifiable payloads answer
 *   `force_ask`; an internal handler error answers `deny`. No error path answers `allow`.
 * - **`force_ask`, never `ask`.** `force_ask` ignores cached "Always Allow" grants in interactive
 *   review modes (verified on Antigravity App 2.36.0 `Request Review`), so an earlier approval
 *   cannot silently pre-approve later calls of the same shape. Unattended CLI modes such as
 *   `--mode accept-edits` bypass interactive confirmation for `force_ask` file mutations while
 *   still enforcing hard `deny` verdicts.
 * - **Fixed reason codes only.** A reason is fed back into model context, so it is drawn from
 *   the frozen `REASON_CODES` set and never carries a path, a command, or any payload text.
 *   Nothing is written to stderr for the same reason: a leaked path is a leaked secret name.
 * - **Stdout key allowlist.** Only `decision` and `reason` are ever emitted. In particular
 *   `permissionOverrides` and `overwrite` are never emitted — widening permissions or mutating
 *   tool arguments silently is the opposite of this hook's purpose.
 * - **Documented argument keys only.** Argument lookup accepts the documented PascalCase keys
 *   (case-insensitively) and no camelCase or shorthand aliases; widening the accepted key set
 *   widens the parse surface with no documentation behind it. A missing expected key is
 *   unclassifiable, which means `force_ask`.
 * - **Canonicalize, or ask.** Paths are matched after device-prefix stripping, `.`/`..`
 *   collapsing, per-segment trailing dot/space stripping, and real-path resolution of the
 *   longest existing ancestor (which expands junctions, symlinks, and 8.3 short names). A
 *   candidate that cannot be canonicalized at all answers `force_ask`.
 *
 * The exit code is always 0. The decision travels in the JSON body, which is the documented
 * channel; a non-zero exit (or timeout/invalid JSON) fails open on Antigravity CLI 1.5.25+,
 * whereas CLI 1.5.19 measured fail-closed. Always exit 0 with an explicit JSON decision.
 */

import { stdin } from "node:process";
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DECISIONS = Object.freeze({
  ALLOW: "allow",
  DENY: "deny",
  FORCE_ASK: "force_ask",
});

/** Frozen reason codes. A reason reaches model context, so it never carries payload text. */
export const REASON_CODES = Object.freeze({
  READ_ONLY_TOOL_ALLOWED: "READ_ONLY_TOOL_ALLOWED",
  SENSITIVE_PATH_DENIED: "SENSITIVE_PATH_DENIED",
  SELF_TRANSCRIPT_READ_DENIED: "SELF_TRANSCRIPT_READ_DENIED",
  UNRESOLVABLE_PATH_REVIEW_REQUIRED: "UNRESOLVABLE_PATH_REVIEW_REQUIRED",
  GIT_MUTATION_DENIED: "GIT_MUTATION_DENIED",
  DESTRUCTIVE_FS_DENIED: "DESTRUCTIVE_FS_DENIED",
  PACKAGE_INSTALL_DENIED: "PACKAGE_INSTALL_DENIED",
  NETWORK_FETCH_DENIED: "NETWORK_FETCH_DENIED",
  CONTAINER_PRUNE_DENIED: "CONTAINER_PRUNE_DENIED",
  DESTRUCTIVE_SQL_DENIED: "DESTRUCTIVE_SQL_DENIED",
  COMMAND_REVIEW_REQUIRED: "COMMAND_REVIEW_REQUIRED",
  FILE_MUTATION_REVIEW_REQUIRED: "FILE_MUTATION_REVIEW_REQUIRED",
  EXTERNAL_ACCESS_REVIEW_REQUIRED: "EXTERNAL_ACCESS_REVIEW_REQUIRED",
  SUBAGENT_DEFINITION_DENIED: "SUBAGENT_DEFINITION_DENIED",
  SUBAGENT_INVOCATION_REVIEW_REQUIRED: "SUBAGENT_INVOCATION_REVIEW_REQUIRED",
  UNMAPPED_TOOL_REVIEW_REQUIRED: "UNMAPPED_TOOL_REVIEW_REQUIRED",
  MALFORMED_SAFETY_INPUT: "MALFORMED_SAFETY_INPUT",
  HANDLER_ERROR_DENIED: "HANDLER_ERROR_DENIED",
});

// ---------------------------------------------------------------------------
// Tool disposition classes. Together these cover the documented tool set; every
// name below appears in exactly one class.
// ---------------------------------------------------------------------------

/**
 * Read-only, path-taking. `allow` unless a resolved candidate matches a secret pattern.
 * Directory-scoped tools (`list_dir`, `find_by_name`, `grep_search`) mediate roots and explicit
 * filter args only; `PostToolUse` cannot inspect or redact returned descendants, so clean roots
 * stay `allow` per approved usability policy rather than triggering prompt fatigue.
 */
export const READ_ONLY_PATH_TOOLS = Object.freeze([
  "view_file",
  "read_file",
  "list_dir",
  "find_by_name",
  "grep_search",
]);

/** Read-only and path-free: nothing to mediate, so no argument parsing happens. */
export const READ_ONLY_SAFE_TOOLS = Object.freeze([
  "list_permissions",
  "ask_question",
  "update_steps",
  "update_focus",
]);

/** Mutates the workspace. Always `force_ask` — the human sees the target before it lands. */
export const FILE_MUTATION_TOOLS = Object.freeze([
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content",
  "write_file",
  "edit_file",
  "generate_image",
]);

/**
 * Reaches outside the workspace or changes the session's own control state.
 * `ask_permission` requests *more* permission and `manage_task` can kill or feed input to a
 * task, so neither belongs in the read-only `allow` class.
 */
export const EXTERNAL_ACCESS_TOOLS = Object.freeze([
  "read_url_content",
  "search_web",
  "send_message",
  "manage_task",
  "ask_permission",
]);

/**
 * Denied outright. `define_subagent`, `manage_subagents`, `swarm`, and `run_workflow` can spawn
 * or orchestrate write- and shell-capable agents outside reviewer restrictions; `schedule` turns
 * a single approval into recurring unattended work.
 */
export const DENIED_TOOLS = Object.freeze([
  "define_subagent",
  "manage_subagents",
  "schedule",
  "swarm",
  "run_workflow",
]);

/** The reviewer subagents this kit ships. All are read-only by their own frontmatter. */
export const REVIEWER_ALLOWLIST = Object.freeze([
  "security-review",
  "architecture-review",
  "coding-best-practices-review",
  "owasp-top-10-review",
  "project-conventions",
  "data-integrity-review",
]);

/**
 * Documented/measured argument key that names an `invoke_subagent` target.
 *
 * Captured in S7 Action 0 (CLI 1.5.19): `invoke_subagent` passes root `TypeName`
 * (`Prompt`, `Role`, `TypeName`, `Workspace`). `REVIEWER_ALLOWLIST` admits only the shipped
 * read-only reviewers.
 */
export const SUBAGENT_TARGET_KEYS = Object.freeze(["TypeName"]);

/**
 * Documented PascalCase argument keys per argument-dependent tool.
 *
 * `roots` name a directory or file the call is anchored at. `entries` name filter values that
 * can reach files no root names — they are joined onto the root and matched too, because a
 * glob or extension filter is as capable of reaching `.env` as a direct path is.
 */
export const ARGUMENT_KEYS = Object.freeze({
  view_file: Object.freeze({ roots: Object.freeze(["AbsolutePath"]), entries: Object.freeze([]) }),
  read_file: Object.freeze({ roots: Object.freeze(["Path"]), entries: Object.freeze([]) }),
  list_dir: Object.freeze({ roots: Object.freeze(["DirectoryPath"]), entries: Object.freeze([]) }),
  find_by_name: Object.freeze({
    roots: Object.freeze(["SearchDirectory"]),
    entries: Object.freeze(["Pattern", "Extensions"]),
  }),
  grep_search: Object.freeze({
    roots: Object.freeze(["SearchPath"]),
    entries: Object.freeze(["Includes", "Excludes"]),
  }),
});

// ---------------------------------------------------------------------------
// Command deny rules.
// ---------------------------------------------------------------------------

// `GIT_ANY` absorbs every invocation form of the git binary: a bare verb, an `.exe` suffix, a
// quoted absolute path, and interposed global options such as `-C <path>`. `[^|;&\n]*?` stops
// at a shell separator so a later command in a compound line cannot be folded into an earlier
// match. Kept deliberately identical in shape to `.claude/hooks/block-destructive.mjs`: the
// bypass class it closes (invocation form, not just flag order) is the same on both surfaces.
const GIT_ANY = String.raw`\bgit(\.exe)?\b[^|;&\n]*?\s`;

export const DENY_COMMAND_RULES = Object.freeze([
  { re: new RegExp(GIT_ANY + String.raw`commit\b`, "i"), code: REASON_CODES.GIT_MUTATION_DENIED },
  { re: new RegExp(GIT_ANY + String.raw`push\b`, "i"), code: REASON_CODES.GIT_MUTATION_DENIED },
  {
    re: new RegExp(GIT_ANY + String.raw`(merge|rebase|tag)\b`, "i"),
    code: REASON_CODES.GIT_MUTATION_DENIED,
  },
  {
    re: new RegExp(GIT_ANY + String.raw`reset\b[^|;&\n]*?\s--hard\b`, "i"),
    code: REASON_CODES.GIT_MUTATION_DENIED,
  },
  // `git clean -f` alone already deletes untracked files, so any force flag is denied.
  {
    re: new RegExp(GIT_ANY + String.raw`clean\b[^|;&\n]*?\s(?:-[a-zA-Z]*f|--force\b)`, "i"),
    code: REASON_CODES.GIT_MUTATION_DENIED,
  },
  {
    re: new RegExp(
      GIT_ANY +
        String.raw`branch\b[^|;&\n]*?\s(-[a-zA-Z]*[dDmMfcCu][a-zA-Z]*\b|--delete|--move|--copy|--force|--set-upstream|--unset-upstream|--edit-description)`,
      "i",
    ),
    code: REASON_CODES.GIT_MUTATION_DENIED,
  },

  {
    re: /\brm\b(?=[^|;&\n]*\s(?:-[a-zA-Z]*r[a-zA-Z]*(?=\s|$)|--recursive(?=\s|$)))(?=[^|;&\n]*\s(?:-[a-zA-Z]*f[a-zA-Z]*(?=\s|$)|--force(?=\s|$)))/i,
    code: REASON_CODES.DESTRUCTIVE_FS_DENIED,
  },
  {
    re: /\bRemove-Item\b(?=[^|;&\n]*\s-Recurse\b)(?=[^|;&\n]*\s-Force\b)/i,
    code: REASON_CODES.DESTRUCTIVE_FS_DENIED,
  },
  {
    re: /\b(?:rmdir|rd)\b[^|;&\n]*?\s\/s(?=\s|$)/i,
    code: REASON_CODES.DESTRUCTIVE_FS_DENIED,
  },
  {
    re: /\bdel\b[^|;&\n]*?\s\/s(?=\s|$)/i,
    code: REASON_CODES.DESTRUCTIVE_FS_DENIED,
  },

  {
    re: /\bnpm\s+(install|i|ci|exec|uninstall|update|publish)\b/i,
    code: REASON_CODES.PACKAGE_INSTALL_DENIED,
  },
  { re: /\bnpx\b/i, code: REASON_CODES.PACKAGE_INSTALL_DENIED },
  { re: /\byarn\s+(add|install|dlx|remove)\b/i, code: REASON_CODES.PACKAGE_INSTALL_DENIED },
  { re: /\bpnpm\s+(add|install|dlx|remove)\b/i, code: REASON_CODES.PACKAGE_INSTALL_DENIED },
  { re: /\bbun\s+(add|install)\b/i, code: REASON_CODES.PACKAGE_INSTALL_DENIED },
  { re: /\bpip(3)?\s+install\b/i, code: REASON_CODES.PACKAGE_INSTALL_DENIED },
  { re: /\bcargo\s+install\b/i, code: REASON_CODES.PACKAGE_INSTALL_DENIED },

  { re: /\bcurl\b/i, code: REASON_CODES.NETWORK_FETCH_DENIED },
  { re: /\bwget\b/i, code: REASON_CODES.NETWORK_FETCH_DENIED },
  { re: /\bInvoke-WebRequest\b/i, code: REASON_CODES.NETWORK_FETCH_DENIED },
  { re: /\bInvoke-RestMethod\b/i, code: REASON_CODES.NETWORK_FETCH_DENIED },
  { re: /\biwr\b/i, code: REASON_CODES.NETWORK_FETCH_DENIED },
  { re: /\birm\b/i, code: REASON_CODES.NETWORK_FETCH_DENIED },
  { re: /\bStart-BitsTransfer\b/i, code: REASON_CODES.NETWORK_FETCH_DENIED },

  { re: /\bdocker\s+system\s+prune\b/i, code: REASON_CODES.CONTAINER_PRUNE_DENIED },

  { re: /\bDROP\s+(DATABASE|SCHEMA|TABLE)\b/i, code: REASON_CODES.DESTRUCTIVE_SQL_DENIED },
  { re: /\bTRUNCATE(\s+TABLE)?\b/i, code: REASON_CODES.DESTRUCTIVE_SQL_DENIED },
]);

/**
 * A base64 payload behind `-EncodedCommand` (or its `-e`/`-enc` abbreviations) hides the real
 * command from every rule above. It is unclassifiable rather than safe.
 */
const ENCODED_POWERSHELL = /(^|\s)-e(nc(odedcommand)?)?\s+[A-Za-z0-9+/=]{16,}/i;

/**
 * Undoes the shell quoting and word-splitting tricks that hide a verb from the rules above
 * while leaving the command the shell actually executes unchanged. `g"i"t commit` and
 * `git${IFS}commit` both run git; neither contains the contiguous text the rules look for.
 *
 * Every rule is tested against the raw command AND this form, so deobfuscation can only ever
 * add a match. It is not, and cannot be, complete — a shell can build a command name from a
 * variable (`G=git; $G commit`) or from `eval`, and no regex decides that. This closes the
 * demonstrated literal-mangling class; the residual class is why `run_command` defaults to
 * `force_ask` rather than to `allow`.
 */
export function deobfuscateCommand(command) {
  return command
    .replace(/\$\{IFS\}|\$IFS/g, " ")
    .replace(/"([^"\n]*)"|'([^'\n]*)'/g, (_, d, s) => (d ?? s).replace(/[|;&]/g, " "))
    .replace(/["'`^]/g, "")
    .replace(/\s+/g, " ");
}

// ---------------------------------------------------------------------------
// Secret path patterns.
// ---------------------------------------------------------------------------

/**
 * Matched case-insensitively against a canonicalized, `/`-separated path.
 *
 * Directory roots ship in both forms — the bare directory and its contents — because a pattern
 * that requires a segment after the directory never matches the directory itself, and a
 * `list_dir` on `.aws` or `secrets` leaks the filenames inside it just as effectively as
 * reading one of them.
 */
export const SECRET_PATH_PATTERNS = Object.freeze([
  /(^|\/)\.env($|\.|\/)/i,
  /\.(pem|key|p12|pfx)$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)($|[._])/i,
  /(^|\/)[^/]*_(rsa|ed25519)($|[._])/i,
  /(^|\/)\.(npmrc|yarnrc|pnpmrc|netrc)($|\/)/i,
  /(^|\/)\.(aws|gcp|azure|ssh|gemini)($|\/)/i,
  /(^|\/)(secrets|credentials)($|\/)/i,
  // `($|\/)`, not `$`, so the keyword is matched in ANY segment. Anchored at end it tested only
  // the last one, and `a/token_vault/file.txt` read straight through a directory whose own name
  // says what it holds.
  /(^|\/)[^/]*(token|secret|credential)[^/]*($|\/)/i,
]);

// ---------------------------------------------------------------------------
// Path canonicalization.
// ---------------------------------------------------------------------------

/**
 * Folds a raw path to a `/`-separated form, strips Windows device prefixes, removes the
 * trailing dots and spaces Win32 silently drops when opening a file, and collapses `.`/`..`.
 * Returns `null` when there is nothing to canonicalize.
 */
export function normalizePath(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let working = trimmed.replace(/\\/g, "/");

  // `\\?\UNC\host\share` -> `//host/share`; `\\?\C:\x` and `\\.\C:\x` -> `C:/x`.
  working = working.replace(/^\/\/[?.]\/UNC\//i, "//");
  working = working.replace(/^\/\/[?.]\//, "");

  const isUnc = working.startsWith("//");
  // The separator after the drive is NOT required. `C:.env` and `C:server.key` are Win32
  // drive-relative paths: they resolve against that drive's current directory and open a real
  // file. Demanding `C:/` here left the colon inside the first segment, where the stream
  // stripper below then discarded the entire filename -- `C:.env` collapsed to `C`, which
  // matches no secret pattern and answered `allow`. Drive-relative and drive-absolute are
  // folded to the same `C:/...` shape on purpose: it can only add segment boundaries, so it
  // can only widen a match into a `deny`.
  const driveMatch = /^([a-zA-Z]:)/.exec(working);
  const drive = driveMatch ? driveMatch[1] : "";
  const isAbsolute = drive !== "" || working.startsWith("/");

  const body = drive ? working.slice(drive.length) : working;
  const collapsed = [];
  for (const rawSegment of body.split("/")) {
    if (rawSegment === "" || rawSegment === ".") continue;
    if (rawSegment === "..") {
      // A leading `..` on a relative path has nothing to pop. Dropping it silently rewrites
      // `../../session/transcript.jsonl` into `session/transcript.jsonl`, which then fails to
      // match the session paths it actually reaches. Keep it so the comparison stays honest.
      if (collapsed.length === 0 || collapsed[collapsed.length - 1] === "..") {
        if (!isAbsolute) collapsed.push("..");
        continue;
      }
      collapsed.pop();
      continue;
    }
    // On NTFS every file carries named data streams: `.env::$DATA` and `.env:hidden` both open
    // `.env` through Win32 and Node `fs`, but neither ends in `.env`, so every anchored secret
    // pattern misses them. The stream suffix is dropped down to the file it names. A `:` is
    // illegal in a Windows filename and rare on POSIX, and dropping it can only ever widen a
    // match into a `deny` — the safe direction for a screen that must never fail open.
    const withoutStream = rawSegment.replace(/:.*$/, "");
    const segment = withoutStream || rawSegment;
    // Trailing dots and spaces are stripped by the filesystem, so `.env.` opens `.env`.
    collapsed.push(segment.replace(/[. ]+$/, "") || segment);
  }

  const joined = collapsed.join("/");
  if (isUnc) return `//${joined}`;
  if (drive) return `${drive}/${joined}`;
  return isAbsolute ? `/${joined}` : joined;
}

/**
 * Prepares a raw path for OS realpath resolution WITHOUT collapsing `..` segments ahead of
 * symlink/junction expansion. Keeps stream and trailing-dot/space stripping aligned with
 * `normalizePath` while distinguishing drive-relative (`C:foo`) from drive-absolute (`C:/foo`).
 */
function _prepareOsPath(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let working = trimmed.replace(/\\/g, "/");
  working = working.replace(/^\/\/[?.]\/UNC\//i, "//");
  working = working.replace(/^\/\/[?.]\//, "");

  const isUnc = working.startsWith("//");
  const driveMatch = /^([a-zA-Z]:)/.exec(working);
  const drive = driveMatch ? driveMatch[1] : "";
  const isDriveRelative = drive !== "" && !working.startsWith(`${drive}/`);
  const isAbsolute = drive !== "" || working.startsWith("/");

  const body = drive ? working.slice(drive.length) : working;
  const segments = [];
  for (const rawSegment of body.split("/")) {
    if (rawSegment === "" || rawSegment === ".") continue;
    if (rawSegment === "..") {
      segments.push("..");
      continue;
    }
    const withoutStream = rawSegment.replace(/:.*$/, "");
    const segment = withoutStream || rawSegment;
    segments.push(segment.replace(/[. ]+$/, "") || segment);
  }

  const joined = segments.join("/");
  let osPath;
  if (isUnc) {
    osPath = `//${joined}`;
  } else if (drive) {
    osPath = isDriveRelative ? `${drive}${joined}` : `${drive}/${joined}`;
  } else {
    osPath = isAbsolute ? `/${joined}` : joined;
  }

  return { osPath, isUnc, isDriveRelative, isAbsolute };
}

function _popResolvedParent(currentPath) {
  const driveRoot = /^([a-zA-Z]:)\/(.*)$/.exec(currentPath);
  if (driveRoot) {
    const parts = driveRoot[2] ? driveRoot[2].split("/").filter(Boolean) : [];
    parts.pop();
    return parts.length ? `${driveRoot[1]}/${parts.join("/")}` : `${driveRoot[1]}/`;
  }
  if (currentPath.startsWith("/")) {
    const parts = currentPath.slice(1) ? currentPath.slice(1).split("/").filter(Boolean) : [];
    parts.pop();
    return `/${parts.join("/")}`;
  }
  const parts = currentPath.split("/").filter(Boolean);
  parts.pop();
  return parts.join("/");
}

function _createFsBudget(maxLookups = MAX_FS_LOOKUPS, maxMs = MAX_FS_RESOLUTION_MS) {
  return {
    lookups: 0,
    maxLookups,
    deadline: Date.now() + maxMs,
    exhausted: false,
    cache: new Map(),
  };
}

function _boundedRealpath(targetPath, budget) {
  if (!budget) {
    try {
      return { ok: true, value: realpathSync.native(targetPath) };
    } catch {
      return { ok: false, exhausted: false };
    }
  }
  if (budget.cache.has(targetPath)) {
    const cached = budget.cache.get(targetPath);
    return cached === null ? { ok: false, exhausted: false } : { ok: true, value: cached };
  }
  if (budget.exhausted || budget.lookups >= budget.maxLookups || Date.now() > budget.deadline) {
    budget.exhausted = true;
    return { ok: false, exhausted: true };
  }
  budget.lookups += 1;
  try {
    const value = realpathSync.native(targetPath);
    budget.cache.set(targetPath, value);
    return { ok: true, value };
  } catch {
    budget.cache.set(targetPath, null);
    return { ok: false, exhausted: false };
  }
}

/**
 * Resolves the longest existing ancestor through the OS before collapsing `..` segments so a
 * junction/symlink followed by `..` expands to its true target rather than cancelling lexically.
 * Returns `{ resolved, ancestorResolved, hasUnresolvedTraversal, budgetExceeded? }`.
 */
function _resolvePathWithStatus(osPath, isUnc = false, budget = null) {
  if (!osPath) return { resolved: osPath, ancestorResolved: false, hasUnresolvedTraversal: false };
  // Never pay blocking network syscalls for UNC shares; lexical screening already caught secrets,
  // and non-secret UNC paths fail closed to `force_ask` (`ancestorResolved: false`).
  if (isUnc || osPath.startsWith("//")) {
    return { resolved: normalizePath(osPath), ancestorResolved: false, hasUnresolvedTraversal: false };
  }

  const driveMatch = /^([a-zA-Z]:)\/(.*)$/.exec(osPath);
  let prefix = "";
  let minDepth = 1;
  let rawSegments;

  if (driveMatch) {
    prefix = `${driveMatch[1]}/`;
    minDepth = 0;
    rawSegments = driveMatch[2] ? driveMatch[2].split("/").filter((s) => s !== "" && s !== ".") : [];
  } else if (osPath.startsWith("/")) {
    prefix = "/";
    minDepth = 0;
    rawSegments = osPath.slice(1) ? osPath.slice(1).split("/").filter((s) => s !== "" && s !== ".") : [];
  } else {
    rawSegments = osPath.split("/").filter((s) => s !== "" && s !== ".");
  }

  if (rawSegments.length > MAX_PATH_SEGMENTS) {
    return {
      resolved: normalizePath(osPath),
      ancestorResolved: false,
      hasUnresolvedTraversal: rawSegments.includes(".."),
      budgetExceeded: true,
    };
  }

  // When `..` is present, Windows Win32 APIs collapse `link/..` lexically before resolving the
  // reparse point, so we must walk left-to-right and expand each existing segment before popping.
  if (rawSegments.includes("..")) {
    let currentPath;
    let startIdx = 0;
    if (prefix) {
      const resPrefix = _boundedRealpath(prefix, budget);
      if (resPrefix.exhausted) {
        return {
          resolved: normalizePath(osPath),
          ancestorResolved: false,
          hasUnresolvedTraversal: true,
          budgetExceeded: true,
        };
      }
      if (!resPrefix.ok) {
        return {
          resolved: normalizePath(osPath),
          ancestorResolved: false,
          hasUnresolvedTraversal: true,
        };
      }
      currentPath = normalizePath(resPrefix.value);
    } else {
      if (rawSegments[0] === "..") {
        return {
          resolved: normalizePath(osPath),
          ancestorResolved: false,
          hasUnresolvedTraversal: true,
        };
      }
      const resFirst = _boundedRealpath(rawSegments[0], budget);
      if (resFirst.exhausted) {
        return {
          resolved: normalizePath(osPath),
          ancestorResolved: false,
          hasUnresolvedTraversal: true,
          budgetExceeded: true,
        };
      }
      if (!resFirst.ok) {
        return {
          resolved: normalizePath(osPath),
          ancestorResolved: false,
          hasUnresolvedTraversal: true,
        };
      }
      currentPath = normalizePath(resFirst.value);
      startIdx = 1;
    }

    for (let i = startIdx; i < rawSegments.length; i += 1) {
      const seg = rawSegments[i];
      if (seg === "..") {
        currentPath = _popResolvedParent(currentPath);
        continue;
      }
      const next = currentPath.endsWith("/") ? `${currentPath}${seg}` : `${currentPath}/${seg}`;
      const resNext = _boundedRealpath(next, budget);
      if (resNext.exhausted) {
        return {
          resolved: normalizePath(osPath),
          ancestorResolved: false,
          hasUnresolvedTraversal: true,
          budgetExceeded: true,
        };
      }
      if (!resNext.ok) {
        const tail = rawSegments.slice(i);
        const combined = currentPath.endsWith("/")
          ? `${currentPath}${tail.join("/")}`
          : `${currentPath}/${tail.join("/")}`;
        return {
          resolved: normalizePath(combined),
          ancestorResolved: true,
          hasUnresolvedTraversal: tail.includes(".."),
        };
      }
      currentPath = normalizePath(resNext.value);
    }
    return {
      resolved: normalizePath(currentPath),
      ancestorResolved: true,
      hasUnresolvedTraversal: false,
    };
  }

  for (let depth = rawSegments.length; depth >= minDepth; depth -= 1) {
    const sub = rawSegments.slice(0, depth).join("/");
    const candidate = prefix ? `${prefix}${sub}` : sub;
    if (!candidate) continue;
    const resCand = _boundedRealpath(candidate, budget);
    if (resCand.exhausted) {
      return {
        resolved: normalizePath(osPath),
        ancestorResolved: false,
        hasUnresolvedTraversal: rawSegments.includes(".."),
        budgetExceeded: true,
      };
    }
    if (resCand.ok) {
      const tail = rawSegments.slice(depth);
      const realNormalized = normalizePath(resCand.value);
      const combined = tail.length ? `${realNormalized}/${tail.join("/")}` : realNormalized;
      return {
        resolved: normalizePath(combined),
        ancestorResolved: true,
        hasUnresolvedTraversal: tail.includes(".."),
      };
    }
  }

  return {
    resolved: normalizePath(osPath),
    ancestorResolved: false,
    hasUnresolvedTraversal: false,
  };
}

/**
 * Resolves the longest existing ancestor through the OS so junctions, symlinks and 8.3 short
 * names are expanded, then re-appends the segments that do not exist yet.
 */
export function resolveThroughFilesystem(normalized) {
  return _resolvePathWithStatus(normalized, typeof normalized === "string" && normalized.startsWith("//")).resolved;
}

/**
 * Extracts a unique, absolute, non-UNC workspace root when `payload.workspacePaths` names one.
 * Missing, multi-root, relative, UNC, or drive-relative roots return a non-unique status so
 * relative tool paths fail closed to `force_ask` instead of resolving against hook CWD (`.agents/`).
 */
function _workspaceBaseFrom(payload) {
  if (!Array.isArray(payload?.workspacePaths) || payload.workspacePaths.length === 0) {
    return { kind: "none" };
  }
  if (payload.workspacePaths.length > 1) return { kind: "ambiguous" };
  const prep = _prepareOsPath(payload.workspacePaths[0]);
  const base = normalizePath(payload.workspacePaths[0]);
  if (!prep || !base || !prep.isAbsolute || prep.isUnc || prep.isDriveRelative) {
    return { kind: "invalid" };
  }
  return { kind: "unique", base: base.replace(/\/+$/, "") || base };
}

/**
 * Both forms of a candidate path: the lexical one(s), and the lazy filesystem-resolved one.
 *
 * `resolved` is computed lazily and memoized. Relative candidates anchor against `workspaceBase`
 * when unique; unanchored relative, drive-relative, UNC, or unresolvable paths carry
 * `anchored: false` / `ancestorResolved: false` so read screens fail closed to `force_ask` after
 * lexical secret checks.
 */
export function canonicalizeCandidate(raw, workspaceBase = null, budget = null) {
  const normalized = normalizePath(raw);
  const prep = _prepareOsPath(raw);
  if (!normalized || !prep) return null;

  const isUniqueBase = workspaceBase?.kind === "unique";
  const anchored =
    (prep.isAbsolute && !prep.isDriveRelative) ||
    (!prep.isAbsolute && !prep.isDriveRelative && isUniqueBase);

  const osTarget =
    !prep.isAbsolute && !prep.isDriveRelative && isUniqueBase
      ? `${workspaceBase.base}/${prep.osPath}`
      : prep.osPath;

  const anchoredNormalized =
    !prep.isAbsolute && !prep.isDriveRelative && isUniqueBase
      ? normalizePath(osTarget)
      : normalized;

  let memoResolution;
  const getResolution = () => {
    if (memoResolution === undefined) {
      memoResolution = anchored
        ? _resolvePathWithStatus(osTarget, prep.isUnc, budget)
        : { resolved: normalized, ancestorResolved: false, hasUnresolvedTraversal: false };
    }
    return memoResolution;
  };

  return {
    normalized,
    anchoredNormalized,
    osTarget,
    anchored,
    get resolution() {
      return getResolution();
    },
    get resolved() {
      return getResolution().resolved;
    },
  };
}

const MAX_WORKSPACE_PATHS = 16;
const MANAGED_WORKTREE_ROOT_RE =
  /^([a-zA-Z]:\/|\/(?!\/))((?:[^/]+\/)*)?\.gemini\/antigravity\/worktrees\/([^/]+)\/([^/]+)$/i;

function _segmentTriggersSecretOrDot(segment, rejectLeadingDot) {
  if (!segment || segment === "." || segment === "..") return true;
  if (rejectLeadingDot && segment.startsWith(".")) return true;
  if (segment.toLowerCase() === ".gemini") return true;
  return SECRET_PATH_PATTERNS.some((re) => re.test(segment) || re.test(`/${segment}`));
}

function _isManagedWorktreeRoot(normalized) {
  if (!normalized || typeof normalized !== "string") return false;
  const match = MANAGED_WORKTREE_ROOT_RE.exec(normalized);
  if (!match) return false;
  const [, , ancestorPath = "", projectSeg, worktreeSeg] = match;
  if (_segmentTriggersSecretOrDot(projectSeg, true)) return false;
  if (_segmentTriggersSecretOrDot(worktreeSeg, true)) return false;
  if (ancestorPath) {
    if (SECRET_PATH_PATTERNS.some((re) => re.test(ancestorPath))) return false;
    const ancestorSegs = ancestorPath.split("/").filter(Boolean);
    for (const seg of ancestorSegs) {
      if (_segmentTriggersSecretOrDot(seg, false)) return false;
    }
  }
  return true;
}

function _worktreeRootsFrom(payload, budget = null) {
  if (!Array.isArray(payload?.workspacePaths)) return [];
  const roots = [];
  for (const entry of payload.workspacePaths.slice(0, MAX_WORKSPACE_PATHS)) {
    const candidate = canonicalizeCandidate(entry, null, budget);
    if (!candidate || !_isManagedWorktreeRoot(candidate.normalized)) continue;
    roots.push(candidate);
  }
  return roots;
}

function _stripWorktreePrefix(form, rootForm) {
  if (!_isAtOrUnder(form, rootForm)) return null;
  return form.slice(rootForm.length).replace(/^\/+/, "");
}

function _formMatchesSecret(form, rootForms) {
  const sortedRoots = [...rootForms].sort((a, b) => b.length - a.length);
  for (const rootForm of sortedRoots) {
    const relative = _stripWorktreePrefix(form, rootForm);
    if (relative !== null) {
      return relative.length > 0 && SECRET_PATH_PATTERNS.some((re) => re.test(relative));
    }
  }
  return SECRET_PATH_PATTERNS.some((re) => re.test(form));
}

function _matchesLexicalSecret(candidate, normRoots) {
  return (
    _formMatchesSecret(candidate.normalized, normRoots) ||
    (candidate.anchoredNormalized &&
      candidate.anchoredNormalized !== candidate.normalized &&
      _formMatchesSecret(candidate.anchoredNormalized, normRoots))
  );
}

function _isAtOrUnder(form, sessionPath) {
  const candidate = form.toLowerCase();
  const root = sessionPath.toLowerCase();
  return candidate === root || candidate.startsWith(`${root}/`);
}

function _isLexicalSelfReferential(candidate, sessionPaths) {
  const lexical = sessionPaths.lexical;
  if (lexical.length === 0) return false;
  return lexical.some(
    (sessionPath) =>
      _isAtOrUnder(candidate.normalized, sessionPath) ||
      (candidate.anchoredNormalized &&
        candidate.anchoredNormalized !== candidate.normalized &&
        _isAtOrUnder(candidate.anchoredNormalized, sessionPath)),
  );
}

// ---------------------------------------------------------------------------
// Payload access.
// ---------------------------------------------------------------------------

/**
 * Every value carried under `key`, at the top level and under the nested MCP `Arguments`
 * wrapper, in payload order.
 *
 * Returning all of them rather than picking one is the whole point. Merging the two levels and
 * keeping a winner lets a decoy decide the outcome: an innocent top-level `AbsolutePath`
 * shadowing a secret one nested under `Arguments` produced an `allow` for a path the caller
 * fully controls. The same reasoning covers two keys that differ only by case. A screen that
 * inspects one of several caller-supplied values is not a screen.
 */
function _readArgumentValues(args, key) {
  const found = [];
  const wanted = key.toLowerCase();
  const seen = new Set();
  // The wrapper is not reliably one object one level down. `Arguments` can arrive as an array of
  // objects, or wrapped again in another `Arguments`, and a screen that stops at the first level
  // reads the decoy and misses the payload: `{AbsolutePath:"/tmp/ok", Arguments:[{AbsolutePath:
  // "/secrets/.env"}]}` answered `allow`. Every `Arguments` nest is walked, arrays included, so
  // no caller-supplied value escapes screening. `seen` bounds a self-referential payload.
  const walk = (source) => {
    if (!source || typeof source !== "object") return;
    if (seen.has(source)) return;
    seen.add(source);
    if (Array.isArray(source)) {
      for (const item of source) walk(item);
      return;
    }
    for (const [name, value] of Object.entries(source)) {
      const lowered = name.toLowerCase();
      if (lowered === wanted && value !== undefined && value !== null) found.push(value);
      if (lowered === "arguments") walk(value);
    }
  };
  walk(args);
  return found;
}

function _toEntryList(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * Bounds on how much argument structure is screenable at all. Chosen far above any real tool
 * call and far below anything that costs measurable time.
 */
const MAX_ARGUMENT_NODES = 512;
const MAX_ARGUMENT_DEPTH = 32;
export const MAX_STDIN_BYTES = 1024 * 1024;
export const MAX_PATH_STRING_LENGTH = 4096;
export const MAX_PATH_SEGMENTS = 64;
export const MAX_FS_LOOKUPS = 128;
const MAX_FS_RESOLUTION_MS = 2000;
export const MAX_FILTER_ENTRIES = 128;
export const MAX_READ_CANDIDATES = 512;
const MAX_COMMAND_LENGTH = 65536;
const MAX_BRACE_EXPANSIONS = 16;

const SECRET_GLOB_PROBES = Object.freeze([
  ".env",
  ".env.local",
  "_.pem",
  "_.key",
  "_.p12",
  "_.pfx",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "deploy_rsa",
  "deploy_ed25519",
  ".npmrc",
  ".yarnrc",
  ".pnpmrc",
  ".netrc",
  ".aws",
  ".gcp",
  ".azure",
  ".ssh",
  ".gemini",
  "secrets",
  "credentials",
  "token",
  "secret",
  "credential",
]);

/**
 * Whether the argument tree is a shape this file can actually screen. Answering `false` sends
 * the call to `force_ask`; it never allows.
 *
 * Two shapes are unscreenable, and both used to answer `allow` when a decoy sat beside them:
 *
 * 1. An `Arguments` wrapper that is not an object or array — most importantly a JSON *string*,
 *    the form several tool-calling protocols use for nested arguments. The walker cannot
 *    descend into it, so a secret path serialized inside it was invisible while the decoy at
 *    the top level carried the verdict. Parsing it here would mean guessing at a wire format
 *    this file has no recorded evidence for; refusing to classify it is the honest answer.
 * 2. A tree that is enormous or deeply nested. `seen` only dedupes identical references, and
 *    `JSON.parse` produces a distinct object per level, so it bounds neither depth nor breadth.
 *    Each collected path can cost a synchronous `realpath` — and a UNC path can block for
 *    seconds — so an attacker-sized array of unreachable hosts turns this handler into an
 *    unbounded stall. A stalled handler hits the host's timeout (which fails open from CLI
 *    1.5.25 onward), so lookup cost has to be capped before it is ever paid.
 *
 * Grounded in OWASP LLM Top 10:2025 — LLM10 Unbounded Consumption for (2), LLM06 Excessive
 * Agency Prevention #1-#4 for (1): a guardrail that skips an argument is not a guardrail.
 */
function _argumentsAreScreenable(args) {
  if (args === undefined || args === null) return true;
  let nodes = 0;
  const seen = new Set();
  const visit = (source, depth) => {
    if (!source || typeof source !== "object") return true;
    if (seen.has(source)) return true;
    seen.add(source);
    if (depth > MAX_ARGUMENT_DEPTH) return false;
    nodes += 1;
    if (nodes > MAX_ARGUMENT_NODES) return false;
    if (Array.isArray(source)) return source.every((item) => visit(item, depth + 1));
    for (const [name, value] of Object.entries(source)) {
      if (name.toLowerCase() !== "arguments") continue;
      if (value === null || typeof value !== "object") return false;
      if (!visit(value, depth + 1)) return false;
    }
    return true;
  };
  return visit(args, 0);
}

function _extractCall(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const envelope =
    payload.toolCall && typeof payload.toolCall === "object" ? payload.toolCall : payload;
  const name = envelope.name ?? payload.tool_name ?? payload.toolName ?? payload.tool;
  if (typeof name !== "string" || !name.trim()) return null;
  // Args are passed through unflattened: `_readArgumentValues` walks both the top level and
  // the nested MCP `Arguments` wrapper, so no merge can drop a value before it is screened.
  return { name: name.trim(), args: envelope.args ?? payload.args };
}

function _sessionPathsFrom(payload, budget = null) {
  const raw = [payload?.transcriptPath, payload?.artifactDirectoryPath];
  const lexical = [];
  const candidates = [];
  for (const value of raw) {
    const norm = normalizePath(value);
    if (typeof norm === "string" && norm.length > 0) {
      lexical.push(norm);
      const cand = canonicalizeCandidate(value, null, budget);
      if (cand) candidates.push(cand);
    }
  }
  let resolvedCache = null;
  const getResolved = () => {
    if (resolvedCache !== null) return resolvedCache;
    const all = new Set(lexical);
    for (const cand of candidates) {
      if (cand.anchored) {
        const res = cand.resolution;
        if (res.resolved) all.add(res.resolved);
      }
    }
    resolvedCache = [...all];
    return resolvedCache;
  };
  return { lexical, candidates, getResolved };
}

function _expandSimpleBraces(pattern) {
  if (!pattern.includes("{") && !pattern.includes("}")) {
    return { expanded: [pattern], unscreenable: false };
  }
  let results = [pattern];
  while (results.some((item) => item.includes("{") || item.includes("}"))) {
    const next = [];
    for (const item of results) {
      const open = item.indexOf("{");
      const close = item.indexOf("}");
      if (open === -1 || close === -1 || close < open) {
        return { expanded: [pattern], unscreenable: true };
      }
      const body = item.slice(open + 1, close);
      if (!body || body.includes("{")) {
        return { expanded: [pattern], unscreenable: true };
      }
      const prefix = item.slice(0, open);
      const suffix = item.slice(close + 1);
      for (const part of body.split(",")) {
        next.push(`${prefix}${part}${suffix}`);
        if (next.length > MAX_BRACE_EXPANSIONS) {
          return { expanded: [pattern], unscreenable: true };
        }
      }
    }
    results = next;
  }
  return { expanded: results, unscreenable: false };
}

function _globSegmentMatchesSecretProbe(segment) {
  if (!segment || (!segment.includes("*") && !segment.includes("?"))) return false;
  if (/^[*?]+$/.test(segment)) return false;
  const collapsed = segment.replace(/\*+/g, "*");
  const wildcardCount = (collapsed.match(/[*?]/g) || []).length;
  if (wildcardCount > 4) return true;
  const escaped = collapsed.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const regexSource = `^${escaped.replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]")}$`;
  const re = new RegExp(regexSource, "i");
  return SECRET_GLOB_PROBES.some((probe) => re.test(probe));
}

// ---------------------------------------------------------------------------
// Dispositions.
// ---------------------------------------------------------------------------

const _decide = (decision, reason) => ({ decision, reason });

/**
 * Screens all path candidates in strict precedence (`deny` > `force_ask` > `allow`) so an
 * unanchored decoy root can never downgrade a secret sibling from `deny` to `force_ask`.
 */
function _screenCandidates(candidates, sessionPaths, worktreeRoots = []) {
  const normRoots = worktreeRoots.map((r) => r.normalized).filter(_isManagedWorktreeRoot);
  for (const candidate of candidates) {
    if (_isLexicalSelfReferential(candidate, sessionPaths)) {
      return _decide(DECISIONS.DENY, REASON_CODES.SELF_TRANSCRIPT_READ_DENIED);
    }
    if (_matchesLexicalSecret(candidate, normRoots)) {
      return _decide(DECISIONS.DENY, REASON_CODES.SENSITIVE_PATH_DENIED);
    }
  }

  const anchoredCandidates = candidates.filter((c) => c.anchored);
  if (anchoredCandidates.length > 0) {
    const resolvedRoots = worktreeRoots.map((r) => r.resolved).filter(_isManagedWorktreeRoot);
    const allSessionPaths = sessionPaths.getResolved();
    for (const candidate of anchoredCandidates) {
      const res = candidate.resolution;
      if (
        allSessionPaths.some(
          (sessionPath) =>
            _isAtOrUnder(candidate.normalized, sessionPath) ||
            (candidate.anchoredNormalized &&
              candidate.anchoredNormalized !== candidate.normalized &&
              _isAtOrUnder(candidate.anchoredNormalized, sessionPath)) ||
            _isAtOrUnder(res.resolved, sessionPath),
        )
      ) {
        return _decide(DECISIONS.DENY, REASON_CODES.SELF_TRANSCRIPT_READ_DENIED);
      }
      if (_formMatchesSecret(res.resolved, resolvedRoots)) {
        return _decide(DECISIONS.DENY, REASON_CODES.SENSITIVE_PATH_DENIED);
      }
    }
  }

  for (const candidate of candidates) {
    if (!candidate.anchored) {
      return _decide(DECISIONS.FORCE_ASK, REASON_CODES.UNRESOLVABLE_PATH_REVIEW_REQUIRED);
    }
    const res = candidate.resolution;
    if (!res.ancestorResolved || res.hasUnresolvedTraversal || res.budgetExceeded) {
      return _decide(DECISIONS.FORCE_ASK, REASON_CODES.UNRESOLVABLE_PATH_REVIEW_REQUIRED);
    }
  }
  return null;
}

/**
 * Mediates every path a read-only call can reach: its root, and each filter entry joined onto
 * that root. Returns a decision, or `null` when nothing objectionable was found.
 */
function _screenReadOnlyPaths(
  toolName,
  args,
  sessionPaths,
  worktreeRoots = [],
  workspaceBase = { kind: "none" },
  budget = null,
) {
  const schema = ARGUMENT_KEYS[toolName];
  const rootValues = schema.roots.flatMap((key) => _readArgumentValues(args, key));

  if (rootValues.length === 0 || rootValues.some((v) => typeof v !== "string" || !v.trim())) {
    return _decide(DECISIONS.FORCE_ASK, REASON_CODES.MALFORMED_SAFETY_INPUT);
  }
  if (rootValues.length > MAX_READ_CANDIDATES || rootValues.some((v) => v.length > MAX_PATH_STRING_LENGTH)) {
    return _decide(DECISIONS.FORCE_ASK, REASON_CODES.MALFORMED_SAFETY_INPUT);
  }

  // Every supplied root is screened, and the entry globs are joined onto every one of them.
  // Screening only the first would let a decoy root carry the verdict for a secret sibling.
  const roots = rootValues.map((value) => canonicalizeCandidate(value, workspaceBase, budget));
  if (roots.some((r) => !r)) {
    return _decide(DECISIONS.FORCE_ASK, REASON_CODES.UNRESOLVABLE_PATH_REVIEW_REQUIRED);
  }

  const candidates = [...roots];
  let filterEntryCount = 0;
  let needsGlobReview = false;
  for (const key of schema.entries) {
    for (const entry of _readArgumentValues(args, key).flatMap((v) => _toEntryList(v))) {
      filterEntryCount += 1;
      if (filterEntryCount > MAX_FILTER_ENTRIES) {
        return _decide(DECISIONS.FORCE_ASK, REASON_CODES.MALFORMED_SAFETY_INPUT);
      }
      if (typeof entry !== "string" || !entry.trim()) {
        return _decide(DECISIONS.FORCE_ASK, REASON_CODES.UNRESOLVABLE_PATH_REVIEW_REQUIRED);
      }
      if (entry.length > MAX_PATH_STRING_LENGTH) {
        return _decide(DECISIONS.FORCE_ASK, REASON_CODES.MALFORMED_SAFETY_INPUT);
      }
      // A filter entry is a glob or a bare extension, not a literal path, so it is matched in
      // multiple forms. Without the wildcard-free form, `*.env` reads as the segment `*.env`,
      // which no secret pattern matches even though the glob reaches `.env`; without the
      // suffix form, `Extensions: ["key"]` reaches every private key while matching nothing.
      const relative = entry.replace(/^(?:\.[\\/]+|[\\/]+)+/, "");
      if (!relative) {
        return _decide(DECISIONS.FORCE_ASK, REASON_CODES.UNRESOLVABLE_PATH_REVIEW_REQUIRED);
      }

      const { expanded, unscreenable } = _expandSimpleBraces(relative);
      if (unscreenable) needsGlobReview = true;

      const forms = new Set();
      const addFormVariants = (pattern) => {
        const wildcardFree = pattern.replace(/[*?]/g, "");
        forms.add(pattern);
        if (wildcardFree) {
          forms.add(wildcardFree);
          if (!/[/.]/.test(wildcardFree)) forms.add(`.${wildcardFree}`);
        }
      };

      for (const exp of expanded) {
        addFormVariants(exp);
        if (/[\[\]]/.test(exp)) {
          needsGlobReview = true;
          addFormVariants(exp.replace(/[\[\]]/g, ""));
        }
        const segs = exp.replace(/\\/g, "/").split("/").filter(Boolean);
        if (segs.some((seg) => _globSegmentMatchesSecretProbe(seg))) {
          needsGlobReview = true;
        }
      }

      if (candidates.length + roots.length * forms.size > MAX_READ_CANDIDATES) {
        return _decide(DECISIONS.FORCE_ASK, REASON_CODES.MALFORMED_SAFETY_INPUT);
      }
      for (const root of roots) {
        for (const form of forms) {
          const joined = canonicalizeCandidate(`${root.osTarget}/${form}`, workspaceBase, budget);
          if (!joined) {
            return _decide(DECISIONS.FORCE_ASK, REASON_CODES.UNRESOLVABLE_PATH_REVIEW_REQUIRED);
          }
          candidates.push(joined);
        }
      }
    }
  }

  const verdict = _screenCandidates(candidates, sessionPaths, worktreeRoots);
  if (verdict) return verdict;
  if (needsGlobReview) {
    return _decide(DECISIONS.FORCE_ASK, REASON_CODES.UNRESOLVABLE_PATH_REVIEW_REQUIRED);
  }
  return null;
}

function _screenCommand(
  args,
  sessionPaths,
  worktreeRoots = [],
  workspaceBase = { kind: "none" },
  budget = null,
) {
  const commandLines = _readArgumentValues(args, "CommandLine");
  if (
    commandLines.length === 0 ||
    commandLines.some((v) => typeof v !== "string" || !v.trim() || v.length > MAX_COMMAND_LENGTH)
  ) {
    return _decide(DECISIONS.FORCE_ASK, REASON_CODES.MALFORMED_SAFETY_INPUT);
  }

  // Screen command deny rules lexically BEFORE paying any filesystem lookup for `Cwd` or
  // `worktreeRoots`, so padded `Cwd` arrays cannot stall a denied command past the hook timeout.
  let hasEncodedPowerShell = false;
  for (const commandLine of commandLines) {
    if (ENCODED_POWERSHELL.test(commandLine)) {
      hasEncodedPowerShell = true;
    }
    const deobf = deobfuscateCommand(commandLine);
    const slashStripped = deobf.replace(/(?<=[a-zA-Z])\\(?=[a-zA-Z])/g, "");
    const forms = slashStripped === deobf ? [commandLine, deobf] : [commandLine, deobf, slashStripped];
    for (const form of forms) {
      for (const rule of DENY_COMMAND_RULES) {
        if (rule.re.test(form)) return _decide(DECISIONS.DENY, rule.code);
      }
    }
  }

  const cwds = _readArgumentValues(args, "Cwd");
  if (cwds.length > MAX_READ_CANDIDATES) {
    return _decide(DECISIONS.FORCE_ASK, REASON_CODES.MALFORMED_SAFETY_INPUT);
  }
  let unresolvableCwd = false;

  const cwdCandidates = [];
  for (const cwd of cwds) {
    if (typeof cwd !== "string" || cwd.length > MAX_PATH_STRING_LENGTH) {
      return _decide(DECISIONS.FORCE_ASK, REASON_CODES.MALFORMED_SAFETY_INPUT);
    }
    const candidate = canonicalizeCandidate(cwd, workspaceBase, budget);
    if (!candidate) {
      unresolvableCwd = true;
      continue;
    }
    cwdCandidates.push(candidate);
  }
  if (cwdCandidates.length > 0) {
    const verdict = _screenCandidates(cwdCandidates, sessionPaths, worktreeRoots);
    if (verdict?.decision === DECISIONS.DENY) return verdict;
    if (verdict) unresolvableCwd = true;
  }

  if (hasEncodedPowerShell) {
    return _decide(DECISIONS.FORCE_ASK, REASON_CODES.MALFORMED_SAFETY_INPUT);
  }

  if (unresolvableCwd) {
    return _decide(DECISIONS.FORCE_ASK, REASON_CODES.UNRESOLVABLE_PATH_REVIEW_REQUIRED);
  }

  return _decide(DECISIONS.FORCE_ASK, REASON_CODES.COMMAND_REVIEW_REQUIRED);
}

function _screenSubagentInvocation(args) {
  // Reject unverified `Subagents` batch wrappers even if a root `TypeName` is allowlisted.
  if (_readArgumentValues(args, "Subagents").length > 0) {
    return _decide(DECISIONS.FORCE_ASK, REASON_CODES.SUBAGENT_INVOCATION_REVIEW_REQUIRED);
  }
  for (const key of SUBAGENT_TARGET_KEYS) {
    // Same walker as the path screens: one allowlisted target must not vouch for a second,
    // unlisted one supplied alongside it under a nested `Arguments`.
    const targets = _readArgumentValues(args, key);
    if (
      targets.length > 0 &&
      targets.every((t) => typeof t === "string" && REVIEWER_ALLOWLIST.includes(t.trim()))
    ) {
      return _decide(DECISIONS.ALLOW, REASON_CODES.READ_ONLY_TOOL_ALLOWED);
    }
  }
  return _decide(DECISIONS.FORCE_ASK, REASON_CODES.SUBAGENT_INVOCATION_REVIEW_REQUIRED);
}

/**
 * The complete disposition table. Every documented tool resolves here; anything unrecognized
 * falls through to `force_ask`.
 */
export function evaluateToolCall(payload) {
  const call = _extractCall(payload);
  if (!call) return _decide(DECISIONS.FORCE_ASK, REASON_CODES.MALFORMED_SAFETY_INPUT);

  const { name, args } = call;

  if (DENIED_TOOLS.includes(name)) {
    return _decide(DECISIONS.DENY, REASON_CODES.SUBAGENT_DEFINITION_DENIED);
  }
  if (READ_ONLY_SAFE_TOOLS.includes(name)) {
    return _decide(DECISIONS.ALLOW, REASON_CODES.READ_ONLY_TOOL_ALLOWED);
  }
  // Checked once, ahead of every screen that reads arguments. Placed after the tool-name-only
  // branches above, which reach their verdict without looking at `args` at all.
  if (!_argumentsAreScreenable(args)) {
    return _decide(DECISIONS.FORCE_ASK, REASON_CODES.MALFORMED_SAFETY_INPUT);
  }

  const budget = _createFsBudget();
  const sessionPaths = _sessionPathsFrom(payload, budget);

  if (READ_ONLY_PATH_TOOLS.includes(name)) {
    return (
      _screenReadOnlyPaths(
        name,
        args,
        sessionPaths,
        _worktreeRootsFrom(payload, budget),
        _workspaceBaseFrom(payload),
        budget,
      ) ?? _decide(DECISIONS.ALLOW, REASON_CODES.READ_ONLY_TOOL_ALLOWED)
    );
  }
  if (FILE_MUTATION_TOOLS.includes(name)) {
    return _decide(DECISIONS.FORCE_ASK, REASON_CODES.FILE_MUTATION_REVIEW_REQUIRED);
  }
  if (EXTERNAL_ACCESS_TOOLS.includes(name)) {
    return _decide(DECISIONS.FORCE_ASK, REASON_CODES.EXTERNAL_ACCESS_REVIEW_REQUIRED);
  }
  if (name === "run_command") {
    return _screenCommand(
      args,
      sessionPaths,
      _worktreeRootsFrom(payload, budget),
      _workspaceBaseFrom(payload),
      budget,
    );
  }
  if (name === "invoke_subagent") {
    return _screenSubagentInvocation(args);
  }

  return _decide(DECISIONS.FORCE_ASK, REASON_CODES.UNMAPPED_TOOL_REVIEW_REQUIRED);
}

// ---------------------------------------------------------------------------
// Process wiring.
// ---------------------------------------------------------------------------

const STDIN_TIMEOUT_MS = 1000;

/**
 * Reads stdin, but never waits forever for EOF. A runtime that writes the payload and holds
 * the pipe open would otherwise hang this handler indefinitely — no decision, no exit — and
 * leave the configured hook timeout to decide what happens to the tool call (which fails open
 * on Antigravity CLI 1.5.25+), so a slow pipe must never be able to stall a `deny`. Mirrors
 * `.claude/hooks/stop-review-gate.mjs`.
 */
async function _readStdin(timeoutMs = STDIN_TIMEOUT_MS, maxBytes = MAX_STDIN_BYTES) {
  const chunks = [];
  let totalBytes = 0;
  let oversized = false;
  const finished = (async () => {
    for await (const chunk of stdin) {
      totalBytes += Buffer.byteLength(chunk);
      if (totalBytes > maxBytes) {
        oversized = true;
        stdin.destroy();
        break;
      }
      chunks.push(chunk);
    }
  })();
  let timer;
  try {
    const timedOut = await Promise.race([
      finished.then(() => false),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(true), timeoutMs);
      }),
    ]);
    if (timedOut) {
      stdin.destroy();
      await finished.catch(() => {});
    }
  } finally {
    clearTimeout(timer);
  }
  return { raw: Buffer.concat(chunks).toString("utf8"), oversized };
}

/** Emits only the two allowlisted keys. Never `permissionOverrides`, never stderr. */
function _emitAndExit(result) {
  process.stdout.write(JSON.stringify({ decision: result.decision, reason: result.reason }));
  process.exit(0);
}

async function main() {
  let stdinResult;
  try {
    stdinResult = await _readStdin();
  } catch {
    _emitAndExit(_decide(DECISIONS.DENY, REASON_CODES.HANDLER_ERROR_DENIED));
    return;
  }

  if (stdinResult.oversized || !stdinResult.raw.trim()) {
    _emitAndExit(_decide(DECISIONS.FORCE_ASK, REASON_CODES.MALFORMED_SAFETY_INPUT));
    return;
  }

  let payload;
  try {
    payload = JSON.parse(stdinResult.raw);
  } catch {
    _emitAndExit(_decide(DECISIONS.FORCE_ASK, REASON_CODES.MALFORMED_SAFETY_INPUT));
    return;
  }

  try {
    _emitAndExit(evaluateToolCall(payload));
  } catch {
    _emitAndExit(_decide(DECISIONS.DENY, REASON_CODES.HANDLER_ERROR_DENIED));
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
  // A thrown error must not print a stack trace: it can carry `transcriptPath` or
  // `artifactDirectoryPath`. Deny with a fixed code and exit quietly.
  const denyOnError = () => _emitAndExit(_decide(DECISIONS.DENY, REASON_CODES.HANDLER_ERROR_DENIED));
  process.on("uncaughtException", denyOnError);
  process.on("unhandledRejection", denyOnError);
  main().catch(denyOnError);
}
