#!/usr/bin/env node
// Runs every installer available on this machine against temporary projects.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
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
  "SECURITY_RULES.md",
  "TASK_LOG.md",
].map((name) => `.ai/${name}`);
const OPTIONAL_LEGACY = [
  "PROJECT_INDEX.md",
  "RETRIEVAL_INDEX.md",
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
const failures = [];
const countFiles = (dir) =>
  fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length;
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
    for (const rel of OPTIONAL_LEGACY) {
      assert.equal(fs.existsSync(path.join(dest, rel)), false, `${exe}: omits ${rel} on clean install`);
    }
    const cleanSession = spawnSync("node", [path.join(dest, ".claude/hooks/session-start-status.mjs")], {
      encoding: "utf8",
    });
    assert.equal(cleanSession.status, 0, `${exe}: clean session-start exits 0`);
    assert.match(cleanSession.stdout, /Canonical files: 9\/9 present/, `${exe}: clean session-start counts 9/9`);
    assert.doesNotMatch(cleanSession.stdout, /Missing:/, `${exe}: clean session-start reports nothing missing`);
    assert.doesNotMatch(
      cleanSession.stdout,
      /RETRIEVAL_INDEX\.md/,
      `${exe}: clean session-start omits RETRIEVAL_INDEX.md`,
    );

    for (const rel of [...MEMORY, ...KIT]) edit(rel);
    for (const rel of OPTIONAL_LEGACY) {
      fs.writeFileSync(path.join(dest, rel), `legacy content for ${rel}\n`);
    }
    fs.rmSync(path.join(dest, ".ai/TASK_LOG.md"));

    assert.equal(run([]).status, 1, `${exe}: refuses without force`);
    assert.equal(run(["force"], "no\n").status, 1, `${exe}: refuses without confirmation`);
    assert.equal(read("CLAUDE.md"), EDIT, `${exe}: a refused update changes nothing`);

    const update = run(["force", "yes"]);
    assert.equal(update.status, 0, `${exe} update: ${update.stderr}`);
    for (const rel of MEMORY.filter((m) => m !== ".ai/TASK_LOG.md")) {
      assert.equal(read(rel), EDIT, `${exe}: keeps ${rel}`);
    }
    for (const rel of OPTIONAL_LEGACY) {
      assert.equal(read(rel), `legacy content for ${rel}\n`, `${exe}: preserves existing ${rel}`);
    }
    for (const rel of [...KIT, ".ai/TASK_LOG.md"]) {
      assert.notEqual(read(rel), EDIT, `${exe}: updates or restores ${rel}`);
    }
    const sessionStartSection = (content) => {
      const match = content.match(/## Session start[\s\S]*?(?=\n## |$)/);
      return match ? match[0] : "";
    };
    for (const entry of ["CLAUDE.md", "AGENTS.md", ".cursor/rules/harness-bootstrap.mdc"]) {
      const content = read(entry);
      assert.match(
        sessionStartSection(content),
        /\.ai\/RETRIEVAL_INDEX\.md.*if present/,
        `${exe}: ${entry} loads .ai/RETRIEVAL_INDEX.md at session start if present`,
      );
      for (const rel of OPTIONAL_LEGACY) {
        assert.match(
          content,
          new RegExp(`${rel.replaceAll(".", "\\.")}.*if present`),
          `${exe}: ${entry} conditionally references ${rel}`,
        );
      }
    }
    const opencodeCfg = JSON.parse(read("opencode.json"));
    assert.equal(
      opencodeCfg.instructions.includes(".ai/RETRIEVAL_INDEX.md"),
      true,
      `${exe}: opencode.json includes .ai/RETRIEVAL_INDEX.md in instructions`,
    );
    const updatedSession = spawnSync("node", [path.join(dest, ".claude/hooks/session-start-status.mjs")], {
      encoding: "utf8",
    });
    assert.equal(updatedSession.status, 0, `${exe}: updated session-start exits 0`);
    assert.match(updatedSession.stdout, /Canonical files: 9\/9 present/, `${exe}: updated session-start counts 9/9`);
    assert.doesNotMatch(updatedSession.stdout, /Missing:/, `${exe}: updated session-start reports nothing missing`);
    assert.match(
      updatedSession.stdout,
      /Optional files present:.*\.ai\/RETRIEVAL_INDEX\.md/,
      `${exe}: updated session-start reports optional RETRIEVAL_INDEX.md`,
    );

    // Each check gets its own empty directory and reports its failure independently.
    const failedBefore = failures.length;
    const check = async (name, body) => {
      const dir = path.join(tmp, `${exe}-${name}`).replaceAll("\\", "/");
      fs.mkdirSync(dir);
      try {
        await body(dir);
      } catch (err) {
        failures.push(`${exe} ${name}: ${err.message}`);
      }
    };
    const install = (dir, flags = [], options = {}) =>
      spawnSync(exe, args(dir, flags), { cwd: ROOT, encoding: "utf8", ...options });

    await check("memory-created-during-confirmation", async (dir) => {
      assert.equal(install(dir).status, 0);
      const total = countFiles(dir);
      fs.rmSync(`${dir}/.ai/TASK_LOG.md`);
      fs.writeFileSync(`${dir}/.ai/AGENT_HANDOFF.md`, "finished task 4711\n");
      // The timeout turns an installer that never gets this far into a failure, not a hang.
      const child = spawn(exe, args(dir, ["force"]), { cwd: ROOT, timeout: 60_000 });
      let out = "";
      const closed = new Promise((resolve) => child.on("close", resolve));
      // Planning is over once this is printed, and nothing is written before the confirmation.
      const planned = new Promise((resolve) =>
        child.stdout.on("data", (data) => {
          out += data;
          if (out.includes("Project memory found")) resolve();
        }),
      );
      await Promise.race([planned, closed]);
      const rotate = spawnSync("node", [`${dir}/.ai/scripts/rotate-handoff.mjs`]);
      child.stdin.end("overwrite\n");
      assert.equal(await closed, 0, "update exit code");
      assert.equal(rotate.status, 0, "handoff rotation");
      assert.match(fs.readFileSync(`${dir}/.ai/TASK_LOG.md`, "utf8"), /finished task 4711/);
      assert.match(out, new RegExp(`Installed ${total - MEMORY.length} file`));
      assert.match(out, new RegExp(`Kept ${MEMORY.length} project memory`));
    });

    await check("directory-at-a-file-path", async (dir) => {
      assert.equal(install(dir).status, 0);
      const blocked = [".ai/TASK_LOG.md", ".claude/settings.json", "opencode.json"];
      for (const rel of blocked) {
        fs.rmSync(`${dir}/${rel}`);
        fs.mkdirSync(`${dir}/${rel}`);
      }
      fs.rmSync(`${dir}/.ai/HARNESS.md`);
      const result = install(dir, ["force", "yes"]);
      assert.equal(result.status, 1, "update exit code");
      assert.doesNotMatch(result.stdout, /Installed/);
      assert.ok(!fs.existsSync(`${dir}/.ai/HARNESS.md`), "copies nothing");
      for (const rel of blocked) {
        assert.ok(result.stdout.includes(`- ${rel}`), `reports ${rel}`);
        assert.deepEqual(fs.readdirSync(`${dir}/${rel}`), [], `writes nothing into ${rel}`);
      }
    });

    if (exe === "bash") {
      // Exported functions stand in for commands that fail on a real machine.
      await check("listing-failure", async (dir) => {
        const env = { ...process.env, "BASH_FUNC_find%%": '() { command find "$@"; [[ "$*" != *-print0* ]]; }' };
        assert.notEqual(install(dir, [], { env }).status, 0, "install exit code");
        assert.deepEqual(fs.readdirSync(dir), []);
      });
      await check("interrupted-memory-write", async (dir) => {
        const env = { ...process.env, "BASH_FUNC_cat%%": "() { printf partial; return 1; }" };
        assert.notEqual(install(dir, [], { env }).status, 0, "install exit code");
        const partial = fs
          .readdirSync(`${dir}/.ai`)
          .filter((name) => MEMORY.includes(`.ai/${name}`))
          .filter((name) => fs.readFileSync(`${dir}/.ai/${name}`, "utf8") === "partial");
        assert.deepEqual(partial, [], "leaves no partial memory file to be kept later");
      });
    } else {
      // A PowerShell drive resolves to a provider path that .NET file APIs cannot use.
      await check("powershell-drive-destination", async (dir) => {
        const result = spawnSync(exe, [
          "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
          `New-PSDrive -Name harnesstest -PSProvider FileSystem -Root '${dir.replaceAll("'", "''")}' | Out-Null; ` +
            "& ./install.ps1 -Destination harnesstest:\\; exit $LASTEXITCODE",
        ], { cwd: ROOT, encoding: "utf8" });
        assert.ok(fs.existsSync(`${dir}/CLAUDE.md`), "installs through the drive");
        assert.equal(result.status, 0, "install exit code");
      });
    }

    ran += 1;
    console.log(`${failures.length === failedBefore ? "ok" : "FAILED"}: ${exe}`);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
assert.ok(ran > 0, "no installer could run on this machine");
assert.equal(failures.length, 0, failures.join("\n"));
