import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildPlan, STATE_FILES } from "./reconcile-state.mjs";

const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Build a throwaway repo root containing `.ai/` with the given relative files. */
async function fixture(files) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "reconcile-"));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content);
  }
  await fs.mkdir(path.join(root, ".ai"), { recursive: true });
  return root;
}

test("STATE_FILES stays in exact parity with install.ps1 and install.sh", async () => {
  const ps1 = await fs.readFile(path.join(KIT_ROOT, "install.ps1"), "utf8");
  const sh = await fs.readFile(path.join(KIT_ROOT, "install.sh"), "utf8");
  const ps1Match = /\$stateFiles\s*=\s*@\(([\s\S]*?)\)/.exec(ps1);
  const shMatch = /STATE_FILES=\(([\s\S]*?)\)/.exec(sh);
  assert.ok(ps1Match && shMatch);
  const extract = (block) => [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(extract(ps1Match[1]), [...STATE_FILES]);
  assert.deepEqual(extract(shMatch[1]), [...STATE_FILES]);
});

test("a tree with no sidecars is clean", async () => {
  const root = await fixture({ ".ai/CONVENTIONS.md": "# C\n## Naming\n" });
  const plan = await buildPlan(root);
  assert.equal(plan.status, "ok");
  assert.equal(plan.pending, 0);
  assert.deepEqual(plan.items, []);
  assert.deepEqual(plan.errors, []);
});

test("reports sections present only in the incoming scaffold", async () => {
  const root = await fixture({
    ".ai/CONVENTIONS.md": "# C\n## Naming\n## Testing\n",
    ".ai/CONVENTIONS.md.incoming-20260829-142300": "# C\n## Naming\n## Hook Authoring\n",
  });
  const plan = await buildPlan(root);
  assert.equal(plan.status, "ok");
  assert.equal(plan.pending, 1);
  assert.equal(plan.items[0].file, ".ai/CONVENTIONS.md");
  assert.equal(plan.items[0].timestamp, "20260829-142300");
  assert.deepEqual(plan.items[0].missingSections, ["Hook Authoring"]);
});

test("heading comparison ignores case and trailing hashes", async () => {
  const root = await fixture({
    ".ai/CONVENTIONS.md": "## naming ##\nBody\n",
    ".ai/CONVENTIONS.md.incoming-20260829-142300": "## Naming\nBody\n",
  });
  const plan = await buildPlan(root);
  assert.deepEqual(plan.items[0].missingSections, []);
  assert.deepEqual(plan.items[0].changedSections, []);
});

test("headings inside fenced code blocks are not merge units", async () => {
  const root = await fixture({
    ".ai/CONVENTIONS.md": "## Real\n",
    ".ai/CONVENTIONS.md.incoming-20260829-142300": "## Real\n```md\n## Fake\n```\n",
  });
  const plan = await buildPlan(root);
  assert.deepEqual(plan.items[0].missingSections, []);
  assert.deepEqual(plan.items[0].changedSections, ["Real"]);
});

test("level 1 titles are not merge units", async () => {
  const root = await fixture({
    ".ai/CONVENTIONS.md": "# Old Title\n## Naming\n",
    ".ai/CONVENTIONS.md.incoming-20260829-142300": "# New Title\n## Naming\n",
  });
  const plan = await buildPlan(root);
  assert.deepEqual(plan.items[0].missingSections, []);
  assert.equal(plan.items[0].preambleChanged, true);
});

test("json sidecars compare both missing keys and changed key values", async () => {
  const root = await fixture({
    ".ai/.harness-state.json": JSON.stringify({ rotations: 4, extra: true }),
    ".ai/.harness-state.json.incoming-20260829-142300": JSON.stringify({ rotations: 0, lastReview: null }),
  });
  const plan = await buildPlan(root);
  assert.equal(plan.status, "ok");
  assert.deepEqual(plan.items[0].missingKeys, ["lastReview"]);
  assert.deepEqual(plan.items[0].changedKeys, ["rotations"]);
  assert.deepEqual(plan.items[0].missingSections, []);
});

test("malformed json surfaces jsonParseError and marks scan incomplete", async () => {
  const root = await fixture({
    ".ai/.harness-state.json": "{ not json",
    ".ai/.harness-state.json.incoming-20260829-142300": "{ also not json",
  });
  const plan = await buildPlan(root);
  assert.equal(plan.status, "incomplete");
  assert.equal(plan.pending, 1);
  assert.equal(plan.items[0].jsonParseError, true);
  assert.deepEqual(plan.items[0].missingKeys, []);
  assert.ok(plan.errors.some((e) => e.code === "INVALID_JSON"));
});

test("an identical sidecar is flagged as safe to delete", async () => {
  const root = await fixture({
    ".ai/DECISIONS.md": "## A\n",
    ".ai/DECISIONS.md.incoming-20260829-142300": "## A\n",
  });
  const plan = await buildPlan(root);
  assert.equal(plan.items[0].identical, true);
});

test("a sidecar whose live file was deleted is flagged, not skipped", async () => {
  const root = await fixture({
    ".ai/DECISIONS.md.incoming-20260829-142300": "## A\n",
  });
  const plan = await buildPlan(root);
  assert.equal(plan.items[0].liveMissing, true);
  assert.equal(plan.items[0].liveUnreadable, false);
});

test("only the anchored .incoming-<timestamp> suffix counts as a sidecar", async () => {
  const root = await fixture({
    ".ai/DECISIONS.md.incoming-20260829-142300.md": "x",
    ".ai/DECISIONS.md.incoming-2026-08-29": "x",
    ".ai/DECISIONS.md.incoming-latest": "x",
  });
  const plan = await buildPlan(root);
  assert.equal(plan.pending, 0);
});

test("non-allowlisted sidecars under .ai/ and subdirectories are ignored (AGY-07)", async () => {
  const root = await fixture({
    ".ai/plans/active.md": "## A\n",
    ".ai/plans/active.md.incoming-20260829-142300": "## A\n## B\n",
    ".ai/arbitrary.md": "## X\n",
    ".ai/arbitrary.md.incoming-20260829-142300": "## X\n## Y\n",
  });
  const plan = await buildPlan(root);
  assert.equal(plan.status, "ok");
  assert.equal(plan.pending, 0);
  assert.deepEqual(plan.items, []);
});

test("plan order is stable and path-sorted regardless of directory order", async () => {
  const root = await fixture({
    ".ai/TOOLS_AUDIT.md": "",
    ".ai/TOOLS_AUDIT.md.incoming-20260829-142300": "## T\n",
    ".ai/AGENT_HANDOFF.md": "",
    ".ai/AGENT_HANDOFF.md.incoming-20260829-142301": "## A\n",
  });
  const first = await buildPlan(root);
  const second = await buildPlan(root);
  assert.deepEqual(first.items.map((i) => i.file), [".ai/AGENT_HANDOFF.md", ".ai/TOOLS_AUDIT.md"]);
  assert.deepEqual(first, second);
});

test("a missing .ai directory is not an error", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "reconcile-empty-"));
  const plan = await buildPlan(root);
  assert.equal(plan.status, "ok");
  assert.equal(plan.pending, 0);
});

test("reported paths always use forward slashes", async () => {
  const root = await fixture({
    ".ai/PROJECT_INDEX.md": "",
    ".ai/PROJECT_INDEX.md.incoming-20260829-142300": "## A\n",
  });
  const plan = await buildPlan(root);
  assert.ok(!plan.items[0].sidecar.includes("\\"));
});

test("a same-second collision suffix is still recognized as a sidecar", async () => {
  const root = await fixture({
    ".ai/DECISIONS.md": "# D\n## Kept\n",
    ".ai/DECISIONS.md.incoming-20260829-142300": "# D\n## Kept\n## First\n",
    ".ai/DECISIONS.md.incoming-20260829-142300-2": "# D\n## Kept\n## Second\n",
  });
  const plan = await buildPlan(root);
  assert.equal(plan.pending, 2);
  assert.deepEqual(
    plan.items.map((i) => i.timestamp).sort(),
    ["20260829-142300", "20260829-142300-2"],
  );
  assert.ok(plan.items.every((i) => i.file === ".ai/DECISIONS.md"));
});

test("headings inside a wider fence are not read as sections", async () => {
  const incoming = [
    "# D",
    "## Real",
    "````markdown",
    "```",
    "## Not A Section",
    "```",
    "````",
    "## Also Real",
    "",
  ].join("\n");
  const root = await fixture({
    ".ai/DECISIONS.md": "# D\n## Real\n",
    ".ai/DECISIONS.md.incoming-20260829-142300": incoming,
  });
  const plan = await buildPlan(root);
  assert.deepEqual(plan.items[0].missingSections, ["Also Real"]);
});

test("a tilde fence does not close a backtick fence", async () => {
  const incoming = "# D\n## Real\n```\n~~~\n## Hidden\n```\n## Shown\n";
  const root = await fixture({
    ".ai/DECISIONS.md": "# D\n## Real\n",
    ".ai/DECISIONS.md.incoming-20260829-142300": incoming,
  });
  const plan = await buildPlan(root);
  assert.deepEqual(plan.items[0].missingSections, ["Shown"]);
});

test("internal whitespace in a heading does not invent a missing section", async () => {
  const root = await fixture({
    ".ai/CONVENTIONS.md": "# C\n## Hook  Authoring\n",
    ".ai/CONVENTIONS.md.incoming-20260829-142300": "# C\n## Hook Authoring\n## New\n",
  });
  const plan = await buildPlan(root);
  assert.deepEqual(plan.items[0].missingSections, ["New"]);
});

test("a copy differing only by line ending counts as identical", async () => {
  const root = await fixture({
    ".ai/DECISIONS.md": "# D\r\n## Kept\r\n",
    ".ai/DECISIONS.md.incoming-20260829-142300": "# D\n## Kept\n",
  });
  const plan = await buildPlan(root);
  assert.equal(plan.items[0].identical, true);
  assert.deepEqual(plan.items[0].missingSections, []);
});

test("mixed addition and rule revision surfaces both missingSections and changedSections (AGY-08)", async () => {
  const root = await fixture({
    ".ai/SECURITY_RULES.md": "# Security\n## Baseline\nOld rule text\n",
    ".ai/SECURITY_RULES.md.incoming-20260829-142300":
      "# Security\n## Baseline\nUpdated rule text\n## New Section\nAdded rule\n",
  });
  const plan = await buildPlan(root);
  assert.equal(plan.status, "ok");
  assert.deepEqual(plan.items[0].missingSections, ["New Section"]);
  assert.deepEqual(plan.items[0].changedSections, ["Baseline"]);
});

test("non-regular live target is marked liveUnreadable rather than liveMissing (AGY-09)", async () => {
  const root = await fixture({
    ".ai/DECISIONS.md.incoming-20260829-142300": "## New\n",
  });
  await fs.mkdir(path.join(root, ".ai", "DECISIONS.md"));
  const plan = await buildPlan(root);
  assert.equal(plan.status, "incomplete");
  assert.equal(plan.pending, 1);
  assert.equal(plan.items[0].liveMissing, false);
  assert.equal(plan.items[0].liveUnreadable, true);
  assert.ok(plan.errors.some((e) => e.file === ".ai/DECISIONS.md" && e.code === "UNSAFE_FILE"));
});

test("CR-19: junctioned .ai root is rejected with incomplete status", async (t) => {
  const root = await fixture({
    "outside/DECISIONS.md.incoming-20260829-142300": "## New\n",
  });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.rm(path.join(root, ".ai"), { recursive: true, force: true });
  try {
    await fs.symlink(path.join(root, "outside"), path.join(root, ".ai"), "junction");
  } catch {
    return t.skip("directory junction/symlink creation unavailable");
  }
  const plan = await buildPlan(root);
  assert.equal(plan.status, "incomplete");
  assert.ok(plan.errors.some((e) => e.code === "UNSAFE_ROOT"));
});

test("symlinked live target is rejected with incomplete status (AGY-07)", async (t) => {
  const root = await fixture({
    "outside.md": "secret",
    ".ai/DECISIONS.md.incoming-20260829-142300": "## New\n",
  });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  try {
    await fs.symlink(path.join(root, "outside.md"), path.join(root, ".ai", "DECISIONS.md"));
  } catch (err) {
    if (err?.code === "EPERM" || err?.code === "EACCES") {
      return t.skip("file symlink creation requires privileges on this host");
    }
    throw err;
  }
  const plan = await buildPlan(root);
  assert.equal(plan.status, "incomplete");
  assert.equal(plan.items[0].liveUnreadable, true);
  assert.ok(plan.errors.some((e) => e.code === "UNSAFE_FILE"));
});

test("R1-01: reconcile-state.mjs runs normally when invoked through a directory junction", (t) => {
  const linkParent = os.tmpdir();
  const linkName = `reconcile-r101-${process.pid}-${Date.now()}`;
  const linkPath = path.join(linkParent, linkName);
  t.after(() => fs.rm(linkPath, { recursive: true, force: true }));
  return fs
    .symlink(path.join(KIT_ROOT, ".ai"), linkPath, "junction")
    .then(() => {
      const stdout = execFileSync(process.execPath, [path.join(linkPath, "scripts", "reconcile-state.mjs"), "--json"], {
        encoding: "utf8",
      });
      const parsed = JSON.parse(stdout);
      assert.equal(parsed.status, "ok");
    })
    .catch((err) => {
      if (err?.code === "EPERM" || err?.code === "EACCES") {
        return t.skip("junction/symlink creation unavailable");
      }
      throw err;
    });
});

test("CR-10: malformed incoming json is flagged even when liveMissing or identical", async (t) => {
  const missingLiveRoot = await fixture({
    ".ai/.harness-state.json.incoming-20260829-142300": "{ not json",
  });
  t.after(() => fs.rm(missingLiveRoot, { recursive: true, force: true }));
  const planMissing = await buildPlan(missingLiveRoot);
  assert.equal(planMissing.status, "incomplete");
  assert.equal(planMissing.items[0].jsonParseError, true);
  assert.ok(planMissing.errors.some((e) => e.code === "INVALID_JSON"));

  const identicalInvalidRoot = await fixture({
    ".ai/.harness-state.json": "{ not json",
    ".ai/.harness-state.json.incoming-20260829-142300": "{ not json",
  });
  t.after(() => fs.rm(identicalInvalidRoot, { recursive: true, force: true }));
  const planIdentical = await buildPlan(identicalInvalidRoot);
  assert.equal(planIdentical.status, "incomplete");
  assert.equal(planIdentical.items[0].jsonParseError, true);
  assert.ok(planIdentical.errors.some((e) => e.code === "INVALID_JSON"));
});

test("CR-11: ## C# and ## C stay distinct while ## C# ## matches ## C#", async (t) => {
  const root = await fixture({
    ".ai/CONVENTIONS.md": "## C\nBody\n",
    ".ai/CONVENTIONS.md.incoming-20260829-142300": "## C\nBody\n## C#\nSharp\n",
  });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const plan = await buildPlan(root);
  assert.deepEqual(plan.items[0].missingSections, ["C#"]);

  const closedRoot = await fixture({
    ".ai/CONVENTIONS.md": "## C#\nSharp\n",
    ".ai/CONVENTIONS.md.incoming-20260829-142300": "## C# ##\nSharp\n",
  });
  t.after(() => fs.rm(closedRoot, { recursive: true, force: true }));
  const closedPlan = await buildPlan(closedRoot);
  assert.deepEqual(closedPlan.items[0].missingSections, []);
});

test("CR-12: fence marker followed by text does not close a code block", async (t) => {
  const incoming = [
    "# D",
    "## Real",
    "````markdown",
    "```ts",
    "## Fake Heading",
    "```",
    "````",
    "## Also Real",
    "",
  ].join("\n");
  const root = await fixture({
    ".ai/DECISIONS.md": "# D\n## Real\n",
    ".ai/DECISIONS.md.incoming-20260829-142300": incoming,
  });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const plan = await buildPlan(root);
  assert.deepEqual(plan.items[0].missingSections, ["Also Real"]);
});
