import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateStopEvent, REASON_CODES, NORMAL_STOP } from "./agy-stop-gate.mjs";

const HOOK_PATH = fileURLToPath(new URL("./agy-stop-gate.mjs", import.meta.url));

/** Runs the hook as the runtime does: JSON on stdin, JSON on stdout. */
function _runHook(stdinPayload) {
  const stdout = execFileSync(process.execPath, [HOOK_PATH], {
    input: stdinPayload,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  });
  return stdout;
}

const CONTINUE_PAYLOAD = Object.freeze({
  executionNum: 0,
  terminationReason: NORMAL_STOP,
  fullyIdle: true,
  continuationActive: false,
});

describe("evaluateStopEvent - continue branch", () => {
  it("continues on the exact measured guard quadruple", () => {
    assert.deepEqual(evaluateStopEvent({ ...CONTINUE_PAYLOAD }), {
      decision: "continue",
      reason: REASON_CODES.REVIEW_GATE_PASS_REQUIRED,
    });
  });

  it("continues even when unrelated documented fields are present", () => {
    const res = evaluateStopEvent({
      ...CONTINUE_PAYLOAD,
      error: null,
      transcriptPath: "C:/sessions/transcript.jsonl",
      artifactDirectoryPath: "C:/sessions/artifacts",
    });
    assert.equal(res.decision, "continue");
  });

  it("draws the reason from the frozen constant set", () => {
    const res = evaluateStopEvent({ ...CONTINUE_PAYLOAD });
    assert.ok(Object.values(REASON_CODES).includes(res.reason));
  });
});

describe("evaluateStopEvent - allow-stop branch", () => {
  // Each case changes exactly one field of the guard quadruple. Boundedness depends on
  // executionNum and continuationActive: a second Stop in the same turn must never continue again.
  const foreignStates = {
    "second execution (bounds the loop)": { ...CONTINUE_PAYLOAD, executionNum: 1 },
    "negative executionNum": { ...CONTINUE_PAYLOAD, executionNum: -1 },
    "executionNum as string": { ...CONTINUE_PAYLOAD, executionNum: "0" },
    "missing executionNum": { terminationReason: NORMAL_STOP, fullyIdle: true, continuationActive: false },
    "stale v2.10 model_stop string": { ...CONTINUE_PAYLOAD, terminationReason: "model_stop" },
    "non-model termination": { ...CONTINUE_PAYLOAD, terminationReason: "USER_CANCELED" },
    "missing terminationReason": { executionNum: 0, fullyIdle: true, continuationActive: false },
    "not fully idle (subagent active)": { ...CONTINUE_PAYLOAD, fullyIdle: false },
    "fullyIdle as truthy string": { ...CONTINUE_PAYLOAD, fullyIdle: "true" },
    "missing fullyIdle": { executionNum: 0, terminationReason: NORMAL_STOP, continuationActive: false },
    "continuation already active (bounds loop)": { ...CONTINUE_PAYLOAD, continuationActive: true },
    "continuationActive as string": { ...CONTINUE_PAYLOAD, continuationActive: "false" },
    "missing continuationActive": { executionNum: 0, terminationReason: NORMAL_STOP, fullyIdle: true },
    "empty object": {},
    "unrelated legacy field": { hasPendingBlockingFindings: true },
  };

  for (const [label, payload] of Object.entries(foreignStates)) {
    it(`allows the stop on ${label}`, () => {
      assert.deepEqual(evaluateStopEvent(payload), {});
    });
  }

  it("allows the stop on null, undefined, arrays, and primitives", () => {
    assert.deepEqual(evaluateStopEvent(null), {});
    assert.deepEqual(evaluateStopEvent(undefined), {});
    assert.deepEqual(evaluateStopEvent([]), {});
    assert.deepEqual(evaluateStopEvent("continue"), {});
  });

  it("allows the stop on an array that carries the guard quadruple as properties", () => {
    // Without the explicit Array.isArray guard this payload would satisfy the quadruple and
    // continue, so this fixture is what keeps that guard from being deleted silently.
    assert.deepEqual(evaluateStopEvent(Object.assign([], CONTINUE_PAYLOAD)), {});
  });

  it("does not continue on a prototype-polluting payload shape", () => {
    const polluted = JSON.parse(
      '{"__proto__":{"executionNum":0,"terminationReason":"NO_TOOL_CALL","fullyIdle":true,"continuationActive":false}}',
    );
    assert.deepEqual(evaluateStopEvent(polluted), {});
  });
});

describe("agy-stop-gate.mjs - process contract", () => {
  it("emits exactly {\"decision\":\"continue\",\"reason\":...} on the guard quadruple", () => {
    const stdout = _runHook(JSON.stringify(CONTINUE_PAYLOAD));
    const parsed = JSON.parse(stdout);
    assert.deepEqual(Object.keys(parsed).sort(), ["decision", "reason"]);
    assert.equal(parsed.decision, "continue");
    assert.equal(parsed.reason, REASON_CODES.REVIEW_GATE_PASS_REQUIRED);
  });

  it("emits exactly {} on a foreign state", () => {
    assert.equal(_runHook(JSON.stringify({ executionNum: 2 })).trim(), "{}");
  });

  it("emits {} on empty stdin", () => {
    assert.equal(_runHook("").trim(), "{}");
  });

  it("emits {} on unparseable JSON", () => {
    assert.equal(_runHook('{"executionNum":1,').trim(), "{}");
  });

  it("never emits a key outside the {decision, reason} allowlist", () => {
    for (const input of [JSON.stringify(CONTINUE_PAYLOAD), "{}", "", "not json"]) {
      const parsed = JSON.parse(_runHook(input));
      for (const key of Object.keys(parsed)) {
        assert.ok(["decision", "reason"].includes(key), `unexpected key: ${key}`);
      }
      assert.ok(!("permissionOverrides" in parsed));
    }
  });

  it("never echoes payload text on stdout", () => {
    const secret = "C:/sessions/transcript-SHOULD-NOT-LEAK.jsonl";
    const stdout = _runHook(
      JSON.stringify({ ...CONTINUE_PAYLOAD, transcriptPath: secret, error: secret }),
    );
    assert.ok(!stdout.includes("SHOULD-NOT-LEAK"));
  });

  it("R1-01: runs normally when invoked through a directory junction or symlink", (t) => {
    const linkParent = mkdtempSync(join(tmpdir(), "agy-stop-r101-"));
    t.after(() => rmSync(linkParent, { recursive: true, force: true }));
    const agentsDir = resolve(dirname(HOOK_PATH), "..");
    const linkPath = join(linkParent, "agents-link");
    try {
      symlinkSync(agentsDir, linkPath, "junction");
    } catch {
      return t.skip("junction/symlink creation unavailable");
    }
    const stdout = execFileSync(process.execPath, [join(linkPath, "hooks", "agy-stop-gate.mjs")], {
      input: JSON.stringify(CONTINUE_PAYLOAD),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.decision, "continue");
    assert.equal(parsed.reason, REASON_CODES.REVIEW_GATE_PASS_REQUIRED);
  });
});
