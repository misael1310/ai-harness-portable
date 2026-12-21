#!/usr/bin/env node
// Runs every installer available on this machine against temporary projects.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const MEMORY = [
  ".harness-state.json",
  "AGENT_HANDOFF.md",
  "CONVENTIONS.md",
  "DECISIONS.md",
  "PROJECT_CONTEXT.md",
  "PROJECT_INDEX.md",
  "RETRIEVAL_INDEX.md",
  "SECURITY_RULES.md",
  "TASK_LOG.md",
  "TOOLS_AUDIT.md",
].map((name) => `.ai/${name}`);
const KIT = [".ai/HARNESS.md", ".ai/plans/_template.md", ".ai/extras/README.md", "CLAUDE.md"];
const EDIT = "edited in the project\n";

const ps = (exe) => ({
  exe,
  args: (dest, flags) => [
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "install.ps1", "-Destination", dest,
    ...flags.map((f) => ({ force: "-Force", yes: "-Yes", dry: "-DryRun" })[f]),
  ],
});
const installers = [
  {
    exe: "bash",
    args: (dest, flags) => [
      "install.sh", "--destination", dest,
      ...flags.map((f) => ({ force: "--force", yes: "--yes", dry: "--dry-run" })[f]),
    ],
  },
  ps("pwsh"),
  ps("powershell"),
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "harness install [test] "));
let ran = 0;
try {
  for (const { exe, args } of installers) {
    const dest = path.join(tmp, exe).replaceAll("\\", "/");
    fs.mkdirSync(dest);
    const run = (flags, input = "") =>
      spawnSync(exe, args(dest, flags), { cwd: ROOT, encoding: "utf8", input });
    const read = (rel) => fs.readFileSync(path.join(dest, rel), "utf8");
    const edit = (rel) => fs.writeFileSync(path.join(dest, rel), EDIT);

    const dry = run(["dry"]);
    if (dry.error?.code === "ENOENT" || /not a directory: .*harness install/.test(dry.stderr)) {
      console.log(`skipped: ${exe} is missing or cannot open this path`);
      continue;
    }
    assert.equal(dry.status, 0, `${exe} dry run: ${dry.stderr}`);
    assert.deepEqual(fs.readdirSync(dest), [], `${exe}: a dry run writes nothing`);

    assert.equal(run([]).status, 0, `${exe}: clean install`);
    for (const rel of [...MEMORY, ...KIT]) {
      assert.equal(read(rel), fs.readFileSync(path.join(ROOT, rel), "utf8"), `${exe}: installs ${rel}`);
    }

    for (const rel of [...MEMORY, ...KIT]) edit(rel);
    fs.rmSync(path.join(dest, ".ai/TASK_LOG.md"));

    assert.equal(run([]).status, 1, `${exe}: refuses without force`);
    assert.equal(run(["force"], "no\n").status, 1, `${exe}: refuses without confirmation`);
    assert.equal(read("CLAUDE.md"), EDIT, `${exe}: a refused update changes nothing`);

    const update = run(["force", "yes"]);
    assert.equal(update.status, 0, `${exe} update: ${update.stderr}`);
    for (const rel of MEMORY.filter((m) => m !== ".ai/TASK_LOG.md")) {
      assert.equal(read(rel), EDIT, `${exe}: keeps ${rel}`);
    }
    for (const rel of [...KIT, ".ai/TASK_LOG.md"]) {
      assert.notEqual(read(rel), EDIT, `${exe}: updates or restores ${rel}`);
    }
    ran += 1;
    console.log(`ok: ${exe}`);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
assert.ok(ran > 0, "no installer could run on this machine");
