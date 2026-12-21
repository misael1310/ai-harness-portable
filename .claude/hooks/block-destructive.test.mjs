#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { SHELL_MODES, classifyCommand, splitSegments, tokenizeSegment } from "./block-destructive.mjs";

const HOOK_PATH = fileURLToPath(new URL("./block-destructive.mjs", import.meta.url));

function runHook(payload) {
  const input = typeof payload === "string" ? payload : JSON.stringify(payload);
  return spawnSync(process.execPath, [HOOK_PATH], { input, encoding: "utf8" });
}

// ---------------------------------------------------------------------------
// False positives that MUST be allowed (exit 0)
// ---------------------------------------------------------------------------

for (const cmd of [
  "grep -rn curl docs",
  "rg wget README.md",
  'git log --grep="curl"',
  'echo "do not run npx or rm -rf"',
  "node --test .claude/hooks/block-destructive.test.mjs",
  "git status",
  "git diff --numstat HEAD",
  "git branch -a",
  "git push --dry-run origin main",
  "rm -f build/temp.o",
  "rm -r empty-dir/",
  "Remove-Item tmp.txt",
  "npm test",
  "npm run lint",
  "python3 -m unittest discover",
  "npm test 2>&1 | tail -5",
  "git status >/dev/null 2>&1 && echo clean",
  "npm run build &>build.log",
  "if git diff --quiet; then echo clean; fi",
  "timeout 60 npm test",
  "env -C src npm run lint",
  "bash -cx 'npm test'",
  "find . -name '*.log' -exec rm -f {} +",
  "git clean -ndf",
  "git clean -fdn",
  "git clean -f --dry-run",
  "git clean --dry-run -fdx",
  "find . -name 'pnpx' -print",
  "find . -fprintf out 'pnpx'",
  "find . -iname 'curl' -o -path '*rm*'",
  'echo "background & curl are just words"',
]) {
  assert.equal(classifyCommand(cmd), null, `expected allowed: ${cmd}`);
  const res = runHook({ tool_name: "Bash", tool_input: { command: cmd } });
  assert.equal(res.status, 0, `expected exit 0 for: ${cmd}, stderr=${res.stderr}`);
}

// ---------------------------------------------------------------------------
// Bypasses and true positives that MUST be blocked (exit 2)
// ---------------------------------------------------------------------------

const MUST_BLOCK_COMMANDS = [
  "rm -fr build/",
  "rm -r -f tmp/",
  "rm -rfv dist/",
  "rm --recursive --force tmp/",
  "rm -rf /tmp/foo",
  "Remove-Item -Recurse -Force tmp",
  "Remove-Item -Force -Recurse tmp",
  "ri -r -fo tmp",
  "rd /s /q dist",
  "del /s /f /q dist",
  "git commit -m 'x'",
  "git -C . commit -m 'test'",
  "git push --force",
  "git push origin main --force",
  "git push -u origin main -f",
  "git push origin main --force-with-lease",
  "git reset --hard",
  "git -C repo reset --hard HEAD~1",
  "git clean -fdx",
  "git clean -df",
  "git clean -xfd",
  "git clean -f -d",
  "git clean --force",
  "git clean -fd -- -n",
  "git clean -fd -- --dry-run",
  "git clean -fd -e -n",
  "git clean -fd -en",
  "git clean -n -fd --no-dry-run",
  "git clean -fd # -n",
  "git clean -n -fd --no-dry",
  "git clean -fd --excl -n",
  "git clean -fd > -n",
  "git clean -fd 2>/dev/null -n",
  "curl https://example.com",
  "wget https://example.com/file.sh",
  "echo hi && curl https://example.com",
  "echo $(curl https://example.com)",
  "echo `wget https://example.com`",
  'sh -c "rm -fr /tmp/x"',
  'powershell -Command "Remove-Item -Force -Recurse tmp"',
  "npm install lodash",
  "npm i",
  "npm ci",
  "npm audit fix",
  "npx cowsay hi",
  "yarn add react",
  "pnpm add vitest",
  "bun add zod",
  "pip install requests",
  "python3 -m pip install requests",
  "uv pip install requests",
  "cargo install ripgrep",
  "docker system prune -f",
  "Invoke-WebRequest https://example.com",
  "iwr https://example.com",
  "irm https://example.com",
  // Regressions reported on PR #4 (blocked on main, allowed by the first parser).
  "true & curl https://example.com",
  "bash -cx 'curl https://example.com'",
  "sh -ec 'rm -rf build'",
  "env -C . curl https://example.com",
  "env -u HOME -C /tmp curl https://example.com",
  "env -S 'curl https://example.com'",
  "if true; then curl https://example.com; fi",
  "while true; do wget https://example.com; done",
  "! curl https://example.com",
  "(curl https://example.com)",
  "{ curl https://example.com; }",
  // Fail-closed scan for commands the parser cannot place.
  "timeout 5 curl https://example.com",
  "nice -n 10 rm -rf build",
  "find . -exec rm -rf {} +",
  "find . -name 'pnpx' -exec rm -rf {} +",
  "find . -execdir curl https://example.com \\;",
  "find . -ok pnpx foo {} \\;",
  "find . -name 'pnpx' -exec sh -c 'rm -rf tmp' \\;",
  "find . -fprintf out -name -exec rm -rf {} +",
  "find . -maxdepth 0 -fprintf /tmp/find-report -name -exec curl https://example.com {} +",
  "node scripts/run.js && stdbuf -o0 curl https://example.com",
  "unknown-wrapper --flag curl https://example.com",
  // Unbalanced quotes must not hide later commands.
  'Write-Output "ok`n"; Remove-Item -Recurse -Force tmp',
  "echo 'unterminated; curl https://example.com",
  'powershell -c "Remove-Item -Recurse -Force tmp"',
  'pwsh -NoProfile -Com "iwr https://example.com"',
];

for (const cmd of MUST_BLOCK_COMMANDS) {
  assert.ok(classifyCommand(cmd), `expected blocked by classifyCommand: ${cmd}`);
  const bashRes = runHook({ tool_name: "Bash", tool_input: { command: cmd } });
  assert.equal(bashRes.status, 2, `expected exit 2 (Bash) for: ${cmd}`);
}

// PowerShell tool mediation (previously bypassed completely)
for (const cmd of [
  "Remove-Item -Recurse -Force tmp",
  "git push --force",
  "Invoke-WebRequest https://example.com",
  "rm -fr build/",
]) {
  const psRes = runHook({ tool_name: "PowerShell", tool_input: { command: cmd } });
  assert.equal(psRes.status, 2, `expected exit 2 (PowerShell) for: ${cmd}`);
}

// PowerShell dialect: the backtick is an escape, so later commands stay visible.
for (const cmd of [
  'Write-Output "ok`n"; Remove-Item -Recurse -Force tmp',
  'Write-Host "line`n" & curl https://example.com',
  "& curl https://example.com",
]) {
  assert.ok(classifyCommand(cmd, SHELL_MODES.POWERSHELL), `expected blocked (PowerShell mode): ${cmd}`);
  const psRes = runHook({ tool_name: "PowerShell", tool_input: { command: cmd } });
  assert.equal(psRes.status, 2, `expected exit 2 (PowerShell) for: ${cmd}`);
}
assert.equal(
  classifyCommand('Write-Output "Tab`there; still text"', SHELL_MODES.POWERSHELL),
  null,
  "PowerShell escaped text must stay allowed",
);

// PowerShell safe command stays allowed
{
  const psSafe = runHook({ tool_name: "PowerShell", tool_input: { command: "Get-ChildItem ." } });
  assert.equal(psSafe.status, 0);
}

// Malformed non-empty JSON fails closed; empty stdin allows; unrelated tools allow
assert.equal(runHook("{bad json").status, 2);
assert.equal(runHook("").status, 0);
assert.equal(runHook({ tool_name: "Read", tool_input: { file_path: "README.md" } }).status, 0);

// Parser helpers sanity
assert.deepEqual(splitSegments('echo "a;b" && grep curl docs'), ['echo "a;b"', "grep curl docs"]);
assert.deepEqual(splitSegments("a & b 2>&1 &>log"), ["a", "b 2>&1 &>log"]);
assert.deepEqual(splitSegments('Write-Output "a`"; b"; c', SHELL_MODES.POWERSHELL), [
  'Write-Output "a`"; b"',
  "c",
]);
assert.deepEqual(tokenizeSegment('git -C "C:\\my repo" commit -m "hi"'), [
  "git",
  "-C",
  "C:\\my repo",
  "commit",
  "-m",
  "hi",
]);

// Embedded-scan candidates must not trigger exponential re-classification.
{
  const t0 = performance.now();
  assert.equal(classifyCommand("foo" + " npm".repeat(22)), null);
  const elapsedSafe = performance.now() - t0;
  assert.ok(elapsedSafe < 500, `expected linear scan (<500ms), took ${Math.round(elapsedSafe)}ms`);

  const t1 = performance.now();
  assert.ok(classifyCommand("foo" + " npm".repeat(22) + " curl https://example.com"));
  const elapsedBlocked = performance.now() - t1;
  assert.ok(elapsedBlocked < 500, `expected linear scan (<500ms), took ${Math.round(elapsedBlocked)}ms`);
}

// Invoking the hook through a symlinked/junctioned directory still runs main().
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bd-link-"));
  try {
    const linkDir = path.join(tmp, "hooks-link");
    fs.symlinkSync(path.dirname(HOOK_PATH), linkDir, process.platform === "win32" ? "junction" : "dir");
    const res = spawnSync(process.execPath, [path.join(linkDir, path.basename(HOOK_PATH))], {
      input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "rm -rf tmp" } }),
      encoding: "utf8",
    });
    assert.equal(res.status, 2, "hook invoked via symlink/junction must still block");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

console.log("block-destructive self-test passed");
