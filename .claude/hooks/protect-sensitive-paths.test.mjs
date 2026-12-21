#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { classifyPath, normalizeTargetPath } from "./protect-sensitive-paths.mjs";

const HOOK_PATH = fileURLToPath(new URL("./protect-sensitive-paths.mjs", import.meta.url));

function runHook(payload) {
  const input = typeof payload === "string" ? payload : JSON.stringify(payload);
  const res = spawnSync(process.execPath, [HOOK_PATH], { input, encoding: "utf8" });
  assert.equal(res.status, 0, `expected hook exit 0, got ${res.status}: ${res.stderr}`);
  let decision = "allow";
  if (res.stdout.trim()) {
    decision = JSON.parse(res.stdout)?.hookSpecificOutput?.permissionDecision || "allow";
  }
  return { status: res.status, decision, stderr: res.stderr.trim() };
}

// False positives that MUST be allowed
for (const p of [
  "src/styles/design-tokens.css",
  "src/styles/color-tokens.json",
  "src/lexer/tokenizer.ts",
  "src/components/TokenBadge.tsx",
  "docs/secret-management-guide.md",
  "src/auth/login.ts",
]) {
  assert.equal(classifyPath(p).decision, "allow", `expected allowed: ${p}`);
  const res = runHook({ tool_name: "Edit", tool_input: { file_path: p } });
  assert.equal(res.decision, "allow", `expected hook allow for: ${p}`);
}

// True positives (including traversal & dotfiles) that MUST be denied
for (const p of [
  ".env",
  ".env.local",
  "apps/web/.env.production",
  "foo/../.env",
  "src\\..\\secrets\\api.json",
  "cert.pem",
  "private.key",
  "server.p12",
  "id_rsa",
  "keys/id_ed25519",
  ".aws/credentials",
  ".npmrc",
  "secrets/api.json",
  "credentials/gcp.json",
  "auth-token.json",
  "api_secret.txt",
  ".token",
  ".secrets",
  "api_secret",
  ".git/config",
  ".github/workflows/ci.yml",
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
]) {
  assert.equal(classifyPath(p).decision, "deny", `expected deny: ${p}`);
  for (const tool of ["Edit", "Write", "MultiEdit"]) {
    const res = runHook({ tool_name: tool, tool_input: { file_path: p } });
    assert.equal(res.decision, "deny", `expected hook deny (${tool}) for: ${p}`);
  }
}

// Policy-sensitive notice files emit ask_notice on stderr without denying
for (const p of [".ai/SECURITY_RULES.md", ".claude/settings.json", ".claude/hooks/stop-review-gate.mjs"]) {
  assert.equal(classifyPath(p).decision, "ask_notice", `expected ask_notice: ${p}`);
  const res = runHook({ tool_name: "Edit", tool_input: { file_path: p } });
  assert.equal(res.decision, "allow");
  assert.match(res.stderr, /policy-sensitive/);
}

// Path traversal normalization
assert.equal(normalizeTargetPath("foo\\..\\bar\\.env"), "bar/.env");

// Malformed JSON fails closed; empty stdin allows
assert.equal(runHook("{broken").decision, "deny");
assert.equal(runHook("").decision, "allow");

// Invoking the hook through a symlinked/junctioned directory still runs main().
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "psp-link-"));
  try {
    const linkDir = path.join(tmp, "hooks-link");
    fs.symlinkSync(path.dirname(HOOK_PATH), linkDir, process.platform === "win32" ? "junction" : "dir");
    const res = spawnSync(process.execPath, [path.join(linkDir, path.basename(HOOK_PATH))], {
      input: JSON.stringify({ tool_name: "Edit", tool_input: { file_path: ".env" } }),
      encoding: "utf8",
    });
    assert.equal(res.status, 0);
    assert.equal(JSON.parse(res.stdout)?.hookSpecificOutput?.permissionDecision, "deny");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

console.log("protect-sensitive-paths self-test passed");
