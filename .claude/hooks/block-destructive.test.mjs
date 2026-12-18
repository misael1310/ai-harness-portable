#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { classifyCommand, splitSegments, tokenizeSegment } from "./block-destructive.mjs";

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
assert.deepEqual(tokenizeSegment('git -C "C:\\my repo" commit -m "hi"'), [
  "git",
  "-C",
  "C:\\my repo",
  "commit",
  "-m",
  "hi",
]);

console.log("block-destructive self-test passed");
