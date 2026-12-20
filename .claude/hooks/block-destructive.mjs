#!/usr/bin/env node
/**
 * PreToolUse hook: hard-block destructive, network, install, and commit shell commands.
 *
 * Reads the JSON tool-call payload from stdin (Claude Code hook contract) for both
 * `Bash` and `PowerShell` tools. Parses shell sub-commands instead of matching raw
 * substrings so harmless searches/echoes (e.g. `grep -rn curl docs`) are allowed while
 * flag-order, global-git-option, PowerShell, and compound-command bypasses are blocked.
 * Parsing follows the tool's dialect (POSIX for `Bash`, PowerShell backtick escapes for
 * `PowerShell`). When a segment cannot be classified and its executable is not a known
 * data-only command, the hook scans it for embedded dangerous commands (fail-closed).
 *
 * Exits with code 2 (blocking) on denied commands or malformed non-empty payloads; exits 0
 * when allowed or on empty stdin.
 */

import fs from "node:fs";
import path from "node:path";
import { stdin } from "node:process";
import { fileURLToPath } from "node:url";

// Shell dialects that change quoting and escaping rules. `posix` covers sh/bash/zsh,
// `powershell` treats the backtick as an escape character, `cmd` treats it literally.
export const SHELL_MODES = Object.freeze({ POSIX: "posix", POWERSHELL: "powershell", CMD: "cmd" });

const WRAPPER_PREFIXES = new Set([
  "sudo",
  "doas",
  "env",
  "command",
  "builtin",
  "exec",
  "nohup",
  "setsid",
  "time",
  "nice",
  "ionice",
  "timeout",
  "stdbuf",
  "xargs",
  "&",
]);

// Options that consume the following token, per wrapper. Anything not listed is treated
// as a boolean flag. Unlisted forms still reach the fail-closed scan in
// `_classifySingleCommand`, so this table improves precision, not the safety floor.
const WRAPPER_VALUE_FLAGS = Object.freeze({
  sudo: new Set(["-u", "-g", "-h", "-p", "-C", "-D", "-r", "-t", "-U", "-T", "--user", "--group", "--host", "--prompt", "--chdir", "--role", "--type", "--other-user", "--close-from", "--command-timeout"]),
  doas: new Set(["-u", "-C"]),
  env: new Set(["-u", "-C", "--unset", "--chdir"]),
  xargs: new Set(["-I", "-i", "-n", "-L", "-l", "-P", "-s", "-d", "-E", "-e", "-a", "--max-args", "--max-lines", "--max-procs", "--max-chars", "--delimiter", "--eof", "--arg-file", "--replace", "--process-slot-var"]),
  time: new Set(["-f", "-o", "--format", "--output"]),
  nice: new Set(["-n", "--adjustment"]),
  ionice: new Set(["-c", "-n", "-p", "-P", "-u", "--class", "--classdata"]),
  timeout: new Set(["-s", "-k", "--signal", "--kill-after"]),
  stdbuf: new Set(["-i", "-o", "-e", "--input", "--output", "--error"]),
});

// Wrappers that take one positional operand before the wrapped command.
const WRAPPER_POSITIONAL_OPERANDS = Object.freeze({ timeout: 1 });

// Reserved words that can precede a command inside one segment (`if true; then curl x; fi`).
const SHELL_KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{", "("]);

const SHELL_WRAPPERS = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash"]);
const WIN_SHELL_WRAPPERS = new Set(["cmd", "powershell", "pwsh"]);

// Commands whose arguments are data (search terms, text to print, paths to list), so a
// word such as `curl` among their arguments is not a command. Every other executable is
// scanned for embedded dangerous commands when the parser cannot classify it.
const ARGUMENT_DATA_EXECUTABLES = new Set([
  "echo",
  "printf",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "ag",
  "ack",
  "git",
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "wc",
  "ls",
  "dir",
  "man",
  "which",
  "where",
  "type",
  "test",
  "[",
  "[[",
  "write-output",
  "write-host",
  "select-string",
  "sls",
  "findstr",
  "get-content",
  "gc",
  "get-command",
  "gcm",
  "get-help",
]);

const GIT_GLOBAL_VALUE_FLAGS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
]);

const NETWORK_EXECUTABLES = new Set([
  "curl",
  "wget",
  "invoke-webrequest",
  "invoke-restmethod",
  "iwr",
  "irm",
  "start-bitstransfer",
]);

const NPM_DENY_SUBCMDS = new Set([
  "install",
  "i",
  "ci",
  "exec",
  "uninstall",
  "un",
  "remove",
  "rm",
  "update",
  "up",
  "publish",
]);
const YARN_DENY_SUBCMDS = new Set(["add", "install", "dlx", "remove"]);
const PNPM_DENY_SUBCMDS = new Set(["add", "install", "i", "dlx", "remove", "rm"]);
const BUN_DENY_SUBCMDS = new Set(["add", "install", "i", "remove", "x"]);

async function _readStdin() {
  const chunks = [];
  for await (const chunk of stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function _stripQuotes(token) {
  if (token.length >= 2) {
    const first = token[0];
    const last = token[token.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return token.slice(1, -1);
    }
  }
  return token;
}

function _normalizeExe(token) {
  const unquoted = _stripQuotes(String(token || ""));
  const parts = unquoted.split(/[\\/]/);
  const base = (parts[parts.length - 1] || "").toLowerCase();
  return base.replace(/\.(exe|cmd|bat|ps1)$/i, "");
}

// Split a shell command line into individual pipeline/chained/background segments while
// honoring the dialect's quoting, and extracting nested $(...) / `...` substitutions.
// Returns `unbalanced: true` when a quote or backtick is left open, so callers can
// re-check the command without trusting the quote boundaries.
function _split(command, mode) {
  const segments = [];
  const nested = [];
  let cur = "";
  let inSingle = false;
  let inDouble = false;
  let unbalanced = false;
  const isPowerShell = mode === SHELL_MODES.POWERSHELL;
  const isPosix = mode === SHELL_MODES.POSIX;

  const pushCur = () => {
    if (cur.trim()) segments.push(cur.trim());
    cur = "";
  };

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    const next = command[i + 1] || "";
    const prev = i > 0 ? command[i - 1] : "";

    if (inSingle) {
      cur += ch;
      if (ch === "'") inSingle = false;
      continue;
    }

    // PowerShell: the backtick escapes the next character, inside or outside double quotes.
    if (isPowerShell && ch === "`") {
      cur += ch + next;
      i += 1;
      continue;
    }

    if (!isPowerShell && ch === "\\" && (next === '"' || next === "'" || next === "\\")) {
      cur += ch + next;
      i += 1;
      continue;
    }

    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      cur += ch;
      continue;
    }

    if (ch === "'" && !inDouble) {
      inSingle = true;
      cur += ch;
      continue;
    }

    // Extract $(...) command substitutions outside single quotes.
    if (ch === "$" && next === "(") {
      let depth = 1;
      let j = i + 2;
      let subSingle = false;
      let subDouble = false;
      while (j < command.length && depth > 0) {
        const c = command[j];
        if (subSingle) {
          if (c === "'") subSingle = false;
        } else if (c === "\\" && j + 1 < command.length) {
          j += 1;
        } else if (c === '"') {
          subDouble = !subDouble;
        } else if (c === "'" && !subDouble) {
          subSingle = true;
        } else if (!subDouble) {
          if (c === "(") depth += 1;
          else if (c === ")") depth -= 1;
        }
        j += 1;
      }
      if (depth !== 0) unbalanced = true;
      const inner = command.slice(i + 2, depth === 0 ? j - 1 : j);
      if (inner.trim()) nested.push(inner.trim());
      cur += " ";
      i = j - 1;
      continue;
    }

    // Extract POSIX backtick command substitutions outside single quotes. In cmd the
    // backtick is an ordinary character; PowerShell escapes were handled above.
    if (isPosix && ch === "`") {
      let j = i + 1;
      while (j < command.length && command[j] !== "`") {
        if (command[j] === "\\" && j + 1 < command.length) j += 1;
        j += 1;
      }
      if (j >= command.length) unbalanced = true;
      const inner = command.slice(i + 1, j);
      if (inner.trim()) nested.push(inner.trim());
      cur += " ";
      i = j;
      continue;
    }

    if (!inDouble) {
      if (ch === "\n" || ch === ";") {
        pushCur();
        continue;
      }
      if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
        pushCur();
        i += 1;
        continue;
      }
      if (ch === "|") {
        pushCur();
        continue;
      }
      // A single `&` runs the left side in the background (POSIX), chains commands
      // (cmd), or is the call operator (PowerShell): in every case what follows is a
      // new command. Redirections such as `2>&1`, `>&2` and `&>file` are not separators.
      if (ch === "&" && prev !== ">" && prev !== "<" && next !== ">") {
        pushCur();
        continue;
      }
    }

    cur += ch;
  }
  pushCur();
  if (inSingle || inDouble) unbalanced = true;

  for (const sub of nested) {
    const inner = _split(sub, mode);
    segments.push(...inner.segments);
    if (inner.unbalanced) unbalanced = true;
  }
  return { segments, unbalanced };
}

export function splitSegments(command, mode = SHELL_MODES.POSIX) {
  return _split(command, mode).segments;
}

export function tokenizeSegment(segment, mode = SHELL_MODES.POSIX) {
  const tokens = [];
  let cur = "";
  let inSingle = false;
  let inDouble = false;
  let hasToken = false;
  const isPowerShell = mode === SHELL_MODES.POWERSHELL;

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    const next = segment[i + 1] || "";

    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        cur += ch;
      }
      hasToken = true;
      continue;
    }

    if (isPowerShell && ch === "`") {
      if (next) cur += next;
      i += 1;
      hasToken = true;
      continue;
    }

    if (inDouble) {
      if (!isPowerShell && ch === "\\" && (next === '"' || next === "\\" || next === "$")) {
        cur += next;
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
      } else {
        cur += ch;
      }
      hasToken = true;
      continue;
    }

    if (!isPowerShell && ch === "\\") {
      if (next === '"' || next === "'" || next === "\\" || /\s/.test(next)) {
        cur += next;
        i += 1;
        hasToken = true;
        continue;
      }
      cur += ch;
      hasToken = true;
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      hasToken = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(cur);
        cur = "";
        hasToken = false;
      }
      continue;
    }

    cur += ch;
    hasToken = true;
  }

  if (hasToken) tokens.push(cur);
  return tokens;
}

function _unwrapCommandTokens(inputTokens, mode = SHELL_MODES.POSIX) {
  let tokens = [...inputTokens];
  let idx = 0;
  while (idx < tokens.length) {
    let tok = tokens[idx];

    // Subshell or group opener glued to the command: `(curl x)`, `{curl x;}`.
    if (tok.length > 1 && (tok[0] === "(" || tok[0] === "{")) {
      tok = tok.slice(1);
      tokens[idx] = tok;
    }
    if (SHELL_KEYWORDS.has(tok.toLowerCase())) {
      idx += 1;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
      idx += 1;
      continue;
    }
    const exe = _normalizeExe(tok);
    if (WRAPPER_PREFIXES.has(exe)) {
      idx += 1;
      const valueFlags = WRAPPER_VALUE_FLAGS[exe] || new Set();
      while (idx < tokens.length && tokens[idx].startsWith("-") && tokens[idx] !== "--") {
        const flag = tokens[idx];
        idx += 1;
        // `env -S 'cmd args'` / `env --split-string=...` carries the command in one string.
        if (exe === "env" && (flag === "-S" || flag === "--split-string" || flag.startsWith("--split-string="))) {
          const value = flag.includes("=") ? flag.slice(flag.indexOf("=") + 1) : tokens[idx];
          if (!flag.includes("=")) idx += 1;
          tokens = [...tokens.slice(0, idx), ...tokenizeSegment(value || "", mode), ...tokens.slice(idx)];
          break;
        }
        if (valueFlags.has(flag) && idx < tokens.length) idx += 1;
      }
      if (tokens[idx] === "--") idx += 1;
      for (let n = WRAPPER_POSITIONAL_OPERANDS[exe] || 0; n > 0 && idx < tokens.length; n -= 1) {
        idx += 1;
      }
      continue;
    }
    break;
  }
  return tokens.slice(idx);
}

function _checkGit(args) {
  let i = 0;
  while (i < args.length) {
    const a = args[i];
    if (GIT_GLOBAL_VALUE_FLAGS.has(a)) {
      i += 2;
      continue;
    }
    if (a.startsWith("-")) {
      i += 1;
      continue;
    }
    break;
  }
  if (i >= args.length) return null;
  const subcmd = args[i].toLowerCase();
  const subargs = args.slice(i + 1);

  if (subcmd === "commit") return "git commit";

  if (subcmd === "push") {
    for (const arg of subargs) {
      const low = arg.toLowerCase();
      if (
        low === "--force" ||
        low === "-f" ||
        low === "--force-with-lease" ||
        low.startsWith("--force-with-lease=") ||
        low === "--force-if-includes" ||
        low === "--mirror" ||
        /^-[a-z]*f[a-z]*$/i.test(arg)
      ) {
        return `git push ${arg}`;
      }
    }
    return null;
  }

  if (subcmd === "reset") {
    if (subargs.some((a) => a.toLowerCase() === "--hard")) return "git reset --hard";
    return null;
  }

  if (subcmd === "clean") {
    let dryRun = false;
    let forceHit = null;
    for (let j = 0; j < subargs.length; j += 1) {
      const arg = subargs[j];
      if (arg === "--") break;
      const low = arg.toLowerCase();
      if (low === "-e" || low === "--exclude") {
        j += 1;
        continue;
      }
      if (low.startsWith("--exclude=")) continue;
      if (low === "--dry-run") {
        dryRun = true;
        continue;
      }
      if (low === "--no-dry-run") {
        dryRun = false;
        continue;
      }
      if (low === "--force") {
        forceHit = forceHit || arg;
        continue;
      }
      if (arg.startsWith("-") && !arg.startsWith("--")) {
        // Stop before `e`: any characters after `-e` in a cluster are the exclude pattern.
        const ePos = arg.indexOf("e", 1);
        const flags = ePos >= 0 ? arg.slice(1, ePos) : arg.slice(1);
        if (/^[a-z]+$/i.test(flags)) {
          if (flags.includes("n")) dryRun = true;
          if (/f/i.test(flags)) forceHit = forceHit || arg;
        }
        if (ePos === arg.length - 1) j += 1;
      }
    }
    return forceHit && !dryRun ? `git clean ${forceHit}` : null;
  }

  return null;
}

function _checkRm(exe, args) {
  let hasRecursive = false;
  let hasForce = false;

  for (const arg of args) {
    const low = arg.toLowerCase();
    if (low === "--") break;
    if (low === "--recursive" || low === "-recurse") {
      hasRecursive = true;
    } else if (low === "--force" || low === "-force" || low === "-fo") {
      hasForce = true;
    } else if (exe === "rm" && /^-[a-z]+$/i.test(arg)) {
      if (/[rR]/.test(arg)) hasRecursive = true;
      if (/f/i.test(arg)) hasForce = true;
    } else if ((exe === "remove-item" || exe === "ri") && (low === "-r" || low === "-rec")) {
      hasRecursive = true;
    } else if ((exe === "remove-item" || exe === "ri") && low === "-f") {
      hasForce = true;
    }
  }

  if (hasRecursive && hasForce) return `${exe} recursive+force`;
  return null;
}

function _checkWinDelete(exe, args) {
  const joined = args.map((a) => a.toLowerCase());
  if (exe === "rd" || exe === "rmdir") {
    if (joined.some((a) => /^\/[a-z]*s[a-z]*$/.test(a))) return `${exe} /s`;
    return null;
  }
  if (exe === "del" || exe === "erase") {
    const hasS = joined.some((a) => /^\/[a-z]*s[a-z]*$/.test(a));
    const hasFQ = joined.some((a) => /^\/[a-z]*[fq][a-z]*$/.test(a));
    if (hasS && hasFQ) return `${exe} /s /f|/q`;
  }
  return null;
}

function _firstSubcmd(args) {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--") return null;
    if (!args[i].startsWith("-")) return { sub: args[i].toLowerCase(), rest: args.slice(i + 1) };
  }
  return null;
}

const FIND_EXEC_ACTIONS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
const FIND_VALUE_PREDICATES = new Set([
  "-name",
  "-iname",
  "-lname",
  "-ilname",
  "-path",
  "-ipath",
  "-wholename",
  "-iwholename",
  "-regex",
  "-iregex",
  "-printf",
  "-fprintf",
  "-fprint",
  "-fprint0",
  "-fls",
]);

function _checkFind(args, mode) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i].toLowerCase();
    if (FIND_VALUE_PREDICATES.has(arg)) {
      i += 1;
      continue;
    }
    if (!FIND_EXEC_ACTIONS.has(arg)) continue;
    const cmdTokens = [];
    let j = i + 1;
    while (j < args.length) {
      const tok = args[j];
      if (tok === ";" || tok === "\\;" || (tok === "+" && j > i + 1 && args[j - 1] === "{}")) {
        break;
      }
      cmdTokens.push(tok);
      j += 1;
    }
    if (cmdTokens.length > 0) {
      const reason = _classifySingleCommand(cmdTokens, mode, true);
      if (reason) return reason;
    }
    i = j;
  }
  return null;
}

function _classifySingleCommand(tokens, mode, allowEmbeddedScan = true) {
  const unwrapped = _unwrapCommandTokens(tokens, mode);
  if (unwrapped.length === 0) return null;

  const direct = _classifyUnwrapped(unwrapped, mode);
  if (direct) return direct;

  const exe = _normalizeExe(unwrapped[0]);
  if (exe === "find") return _checkFind(unwrapped.slice(1), mode);
  if (!allowEmbeddedScan || ARGUMENT_DATA_EXECUTABLES.has(exe)) return null;

  // Fail closed on commands the parser cannot place: scan each candidate position
  // at most once without re-entering the embedded scan on suffixes.
  for (let i = 1; i < unwrapped.length; i += 1) {
    const candidate = _normalizeExe(unwrapped[i].replace(/^[({]+/, ""));
    if (!EMBEDDED_TRIGGER_EXECUTABLES.has(candidate)) continue;
    const reason = _classifySingleCommand(unwrapped.slice(i), mode, false);
    if (reason) return reason;
  }
  return null;
}

const EMBEDDED_TRIGGER_EXECUTABLES = new Set([
  ...NETWORK_EXECUTABLES,
  "npx",
  "pnpx",
  "bunx",
  "git",
  "rm",
  "remove-item",
  "ri",
  "rd",
  "rmdir",
  "del",
  "erase",
  "npm",
  "yarn",
  "pnpm",
  "bun",
  "pip",
  "pip3",
  "uv",
  "cargo",
  "docker",
  ...SHELL_WRAPPERS,
  ...WIN_SHELL_WRAPPERS,
]);

const POWERSHELL_COMMAND_FLAG_RE = /^-c(o(m(m(a(n(d)?)?)?)?)?)?$/i;

function _classifyUnwrapped(unwrapped, mode) {
  const exe = _normalizeExe(unwrapped[0]);
  const args = unwrapped.slice(1);

  if (NETWORK_EXECUTABLES.has(exe)) return `network command (${exe})`;
  if (exe === "npx" || exe === "pnpx" || exe === "bunx") return `package exec (${exe})`;

  if (exe === "git") return _checkGit(args);
  if (exe === "rm" || exe === "remove-item" || exe === "ri") return _checkRm(exe, args);
  if (exe === "rd" || exe === "rmdir" || exe === "del" || exe === "erase") {
    return _checkWinDelete(exe, args);
  }

  if (exe === "npm") {
    const first = _firstSubcmd(args);
    if (!first) return null;
    if (NPM_DENY_SUBCMDS.has(first.sub)) return `npm ${first.sub}`;
    if (first.sub === "audit" && first.rest.some((a) => a.toLowerCase() === "fix")) {
      return "npm audit fix";
    }
    return null;
  }
  if (exe === "yarn") {
    const first = _firstSubcmd(args);
    if (first && YARN_DENY_SUBCMDS.has(first.sub)) return `yarn ${first.sub}`;
    return null;
  }
  if (exe === "pnpm") {
    const first = _firstSubcmd(args);
    if (first && PNPM_DENY_SUBCMDS.has(first.sub)) return `pnpm ${first.sub}`;
    return null;
  }
  if (exe === "bun") {
    const first = _firstSubcmd(args);
    if (first && BUN_DENY_SUBCMDS.has(first.sub)) return `bun ${first.sub}`;
    return null;
  }
  if (exe === "pip" || exe === "pip3") {
    const first = _firstSubcmd(args);
    if (first?.sub === "install") return `${exe} install`;
    return null;
  }
  if (exe === "uv") {
    const first = _firstSubcmd(args);
    if (
      first &&
      (first.sub === "pip" || first.sub === "tool") &&
      _firstSubcmd(first.rest)?.sub === "install"
    ) {
      return `uv ${first.sub} install`;
    }
    return null;
  }
  if (exe === "python" || exe === "python3" || exe === "py") {
    const mIdx = args.indexOf("-m");
    if (mIdx >= 0 && args[mIdx + 1]?.toLowerCase() === "pip") {
      if (_firstSubcmd(args.slice(mIdx + 2))?.sub === "install") {
        return `${exe} -m pip install`;
      }
    }
    return null;
  }
  if (exe === "cargo") {
    const first = _firstSubcmd(args);
    if (first?.sub === "install") return "cargo install";
    return null;
  }
  if (exe === "docker") {
    const first = _firstSubcmd(args);
    if (first?.sub === "system" && _firstSubcmd(first.rest)?.sub === "prune") {
      return "docker system prune";
    }
    return null;
  }

  // Recurse into `sh -c "..."`, `bash -c "..."`, `cmd /c "..."`, `powershell -Command "..."`.
  // `-c` may be grouped with other short options (`bash -cx 'cmd'`, `sh -ec 'cmd'`).
  if (SHELL_WRAPPERS.has(exe)) {
    const cIdx = args.findIndex((a) => /^-[a-z]*c[a-z]*$/i.test(a));
    if (cIdx >= 0 && args[cIdx + 1]) {
      return classifyCommand(args[cIdx + 1], SHELL_MODES.POSIX);
    }
  }
  if (exe === "cmd") {
    const idx = args.findIndex((a) => /^\/[ck]$/i.test(a));
    if (idx >= 0 && args[idx + 1]) {
      return classifyCommand(args.slice(idx + 1).join(" "), SHELL_MODES.CMD);
    }
  }
  if (exe === "powershell" || exe === "pwsh") {
    const idx = args.findIndex((a) => POWERSHELL_COMMAND_FLAG_RE.test(a));
    if (idx >= 0 && args[idx + 1]) {
      return classifyCommand(args.slice(idx + 1).join(" "), SHELL_MODES.POWERSHELL);
    }
  }

  return null;
}

function _classifyParsed(command, mode) {
  const { segments, unbalanced } = _split(command, mode);
  for (const segment of segments) {
    const reason = _classifySingleCommand(tokenizeSegment(segment, mode), mode);
    if (reason) return { reason, unbalanced };
  }
  return { reason: null, unbalanced };
}

export function classifyCommand(command, mode = SHELL_MODES.POSIX) {
  if (!command || typeof command !== "string") return null;
  const first = _classifyParsed(command, mode);
  if (first.reason) return first.reason;
  // An unterminated quote or substitution can hide separators. Re-check once without
  // trusting quote boundaries; this can only add blocks, never remove one.
  if (first.unbalanced) {
    return _classifyParsed(command.replace(/["']/g, " "), mode).reason;
  }
  return null;
}

async function main() {
  const raw = await _readStdin();
  if (!raw.trim()) process.exit(0);

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    process.stderr.write(
      "Blocked by .claude/hooks/block-destructive.mjs: malformed hook JSON payload (fail-closed).\n",
    );
    process.exit(2);
  }

  const toolName = payload.tool_name ?? payload.toolName ?? "";
  if (toolName !== "Bash" && toolName !== "PowerShell") process.exit(0);

  const command =
    payload.tool_input?.command ??
    payload.toolInput?.command ??
    payload.tool_input?.CommandLine ??
    payload.toolInput?.CommandLine ??
    "";
  if (!command) process.exit(0);

  const mode = toolName === "PowerShell" ? SHELL_MODES.POWERSHELL : SHELL_MODES.POSIX;
  const hit = classifyCommand(command, mode);
  if (hit) {
    process.stderr.write(
      `Blocked by .claude/hooks/block-destructive.mjs: ${hit}.\n` +
        `Command: ${command}\n` +
        `Reason: destructive, network, install, or commit-related shell ops require explicit human action per .ai/SECURITY_RULES.md.\n`,
    );
    process.exit(2);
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
    process.stderr.write(`block-destructive hook error (fail-closed): ${err.message}\n`);
    process.exit(2);
  });
}
