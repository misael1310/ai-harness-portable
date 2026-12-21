#!/usr/bin/env node
/**
 * PreToolUse hook (matcher: Edit|Write|MultiEdit|NotebookEdit).
 *
 * Defense-in-depth for security-sensitive files. Normalizes Windows backslashes and
 * collapses `.`/`..` traversal segments before matching, so `foo/../.env` cannot evade
 * detection, while avoiding false-positive blocks on ordinary source/style/doc files such
 * as `design-tokens.css` or `tokenizer.ts`.
 */

import fs from "node:fs";
import path from "node:path";
import { stdin } from "node:process";
import { fileURLToPath } from "node:url";

const ALWAYS_DENY_RE = [
  /(^|\/)\.env(\.|$)/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /(^|\/)id_rsa([._]|$)/i,
  /(^|\/)id_ed25519([._]|$)/i,
  /(^|\/)\.(aws|gcp|azure)\//i,
  /(^|\/)\.(npmrc|yarnrc|pnpmrc)$/i,
  /(^|\/)(secrets|credentials)\//i,
  /(^|\/)\.git(\/|$)/i,
  /(^|\/)\.github(\/|$)/i,
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/i,
];

const NON_SECRET_TOKEN_FILES_RE = /^(design|color|theme|style)-?tokens?\./i;
const SECRET_WORD_IN_NAME_RE = /(^|[._-])(token|secret|credential)(s)?([._-]|$)/i;
const SECRET_DATA_EXT_RE =
  /\.(json|ya?ml|toml|ini|cfg|conf|txt|env|properties|xml|dat|secret|token|cred|credentials|key|pem)$/i;

const SENSITIVE_ASK_RE = [
  /(^|\/)\.ai\/SECURITY_RULES\.md$/i,
  /(^|\/)\.claude\/settings\.json$/i,
  /(^|\/)\.claude\/hooks\//i,
];

const SUPPORTED_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

async function _readStdin() {
  const chunks = [];
  for await (const chunk of stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

export function normalizeTargetPath(filePath) {
  if (!filePath || typeof filePath !== "string") return "";
  const slashed = filePath.replace(/\\/g, "/");
  // Preserve leading drive letter (`C:/...`) if present, while collapsing `..` and `.`.
  const normalized = path.posix.normalize(slashed);
  return normalized.replace(/^\.\//, "");
}

function _isSecretNamedDataFile(normalizedPath) {
  const base = path.posix.basename(normalizedPath);
  if (!base || NON_SECRET_TOKEN_FILES_RE.test(base)) return false;
  if (!SECRET_WORD_IN_NAME_RE.test(base)) return false;

  // Dotfiles (`.token`, `.secrets`) or extensionless secret files (`api_secret`) are denied.
  if (base.startsWith(".")) return true;
  if (!path.posix.extname(base)) return true;
  return SECRET_DATA_EXT_RE.test(base);
}

export function classifyPath(filePath) {
  const normalized = normalizeTargetPath(filePath);
  if (!normalized) return { decision: "allow", reason: null };

  for (const re of ALWAYS_DENY_RE) {
    if (re.test(normalized)) {
      return { decision: "deny", reason: `matched /${re.source}/` };
    }
  }

  if (_isSecretNamedDataFile(normalized)) {
    return { decision: "deny", reason: "matched secret/credential/token data file policy" };
  }

  for (const re of SENSITIVE_ASK_RE) {
    if (re.test(normalized)) {
      return { decision: "ask_notice", reason: `matched /${re.source}/` };
    }
  }

  return { decision: "allow", reason: null };
}

function _emitDeny(reasonText) {
  const out = {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reasonText,
    },
  };
  process.stdout.write(JSON.stringify(out));
}

async function main() {
  const raw = await _readStdin();
  if (!raw.trim()) process.exit(0);

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    _emitDeny(
      "Edit/Write blocked by .claude/hooks/protect-sensitive-paths.mjs: malformed hook JSON payload (fail-closed).",
    );
    process.exit(0);
  }

  const toolName = payload.tool_name ?? payload.toolName ?? "";
  if (!SUPPORTED_TOOLS.has(toolName)) process.exit(0);

  const filePath =
    payload.tool_input?.file_path ??
    payload.toolInput?.file_path ??
    payload.tool_input?.notebook_path ??
    payload.toolInput?.notebook_path ??
    payload.tool_input?.path ??
    "";
  if (!filePath) process.exit(0);

  const result = classifyPath(filePath);
  if (result.decision === "deny") {
    _emitDeny(
      `Edit/Write to ${filePath} blocked by .claude/hooks/protect-sensitive-paths.mjs (${result.reason}). See .ai/SECURITY_RULES.md.`,
    );
    process.exit(0);
  }

  if (result.decision === "ask_notice") {
    process.stderr.write(
      `[protect-sensitive-paths] Notice: Edit/Write to ${filePath} is policy-sensitive (${result.reason}). The permissions.ask rule in settings.json will prompt for explicit approval.\n`,
    );
  }

  process.exit(0);
}

function _isDirectRun(metaUrl) {
  if (!process.argv[1]) return false;
  const entry = path.resolve(process.argv[1]);
  const self = fileURLToPath(metaUrl);
  if (entry === self) return true;
  try {
    return fs.realpathSync(entry) === fs.realpathSync(self);
  } catch {
    return false;
  }
}

if (_isDirectRun(import.meta.url)) {
  main().catch((err) => {
    _emitDeny(`protect-sensitive-paths hook error (fail-closed): ${err.message}`);
    process.exit(0);
  });
}
