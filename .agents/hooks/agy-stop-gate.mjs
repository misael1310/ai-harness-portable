#!/usr/bin/env node
/**
 * Optional Stop reminder hook for Antigravity 2.0 / CLI: emits a single bounded continuation
 * reminder (`REVIEW_GATE_PASS_REQUIRED`) on an initial idle stop (`executionNum === 0`).
 *
 * This handler is stateless — it does NOT inspect `git status` or run the post-edit review
 * router (unlike `.claude/hooks/stop-review-gate.mjs`). Treat it as an optional generic
 * reminder only, shipped disabled by default in `.agents/hooks.json`.
 *
 * Output contract (documented Stop contract):
 *   continue  -> {"decision":"continue","reason":"<fixed code>"}
 *   otherwise -> {}   (the "let the session stop" signal)
 *
 * `{}` is the default-safe branch. Continuation is granted only on the exact documented
 * guard triple, so a missing, changed, or unparseable field can never extend a session.
 * The injected `reason` reaches model context, so it is drawn from a frozen constant set
 * and never carries payload-derived text.
 */

import { realpathSync } from "node:fs";
import path from "node:path";
import { stdin } from "node:process";
import { fileURLToPath } from "node:url";

/** Frozen reason codes. The Stop `reason` is injected back into model context. */
export const REASON_CODES = Object.freeze({
  REVIEW_GATE_PASS_REQUIRED: "REVIEW_GATE_PASS_REQUIRED",
});

/** Measured `terminationReason` representing an ordinary end-of-turn stop (v2.36.0 / CLI 1.5.19). */
export const NORMAL_STOP = "NO_TOOL_CALL";

/** The only decision value this handler ever emits. */
export const CONTINUE_DECISION = "continue";

/** Emitted for every non-continue case. A fresh object per call keeps callers isolated. */
export function allowStop() {
  return {};
}

/**
 * Continue only on the exact measured guard quadruple (`executionNum === 0`,
 * `terminationReason === "NO_TOOL_CALL"`, `fullyIdle === true`, `continuationActive === false`).
 * Anything else allows the stop.
 */
export function evaluateStopEvent(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return allowStop();
  }

  const isFirstExecution = payload.executionNum === 0;
  const isOrdinaryStop = payload.terminationReason === NORMAL_STOP;
  const isIdle = payload.fullyIdle === true;
  const isInitialTurn = payload.continuationActive === false;

  if (isFirstExecution && isOrdinaryStop && isIdle && isInitialTurn) {
    return { decision: CONTINUE_DECISION, reason: REASON_CODES.REVIEW_GATE_PASS_REQUIRED };
  }

  return allowStop();
}

const STDIN_TIMEOUT_MS = 1000;

/**
 * Reads stdin, but never waits forever for EOF. A runtime that writes the payload and holds
 * the pipe open would otherwise hang this handler indefinitely: no output, no exit, and the
 * configured hook timeout left to decide what happens — which is exactly the undocumented
 * failure path this adapter must not depend on. Mirrors `.claude/hooks/stop-review-gate.mjs`.
 */
async function _readStdin(timeoutMs = STDIN_TIMEOUT_MS) {
  const chunks = [];
  const finished = (async () => {
    for await (const chunk of stdin) chunks.push(chunk);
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
  return Buffer.concat(chunks).toString("utf8");
}

function _emitAndExit(result) {
  process.stdout.write(JSON.stringify(result));
  process.exit(0);
}

async function main() {
  let raw;
  try {
    raw = await _readStdin();
  } catch {
    _emitAndExit(allowStop());
    return;
  }

  if (!raw.trim()) {
    _emitAndExit(allowStop());
    return;
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    _emitAndExit(allowStop());
    return;
  }

  _emitAndExit(evaluateStopEvent(payload));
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
  // Never let a thrown error or a rejected promise print payload text — a stack trace can
  // carry `transcriptPath` or `artifactDirectoryPath`. Emit the safe branch and exit.
  process.on("uncaughtException", () => _emitAndExit(allowStop()));
  process.on("unhandledRejection", () => _emitAndExit(allowStop()));
  main().catch(() => _emitAndExit(allowStop()));
}
