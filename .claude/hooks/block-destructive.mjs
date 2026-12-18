#!/usr/bin/env node
/**
 * PreToolUse hook: hard-block destructive, network, install, and commit shell commands.
 *
 * Reads the JSON tool-call payload from stdin (Claude Code hook contract) for both
 * `Bash` and `PowerShell` tools. Parses shell sub-commands instead of matching raw
 * substrings so harmless searches/echoes (e.g. `grep -rn curl docs`) are allowed while
 * flag-order, global-git-option, PowerShell, and compound-command bypasses are blocked.
 *
 * Exits with code 2 (blocking) on denied commands or malformed non-empty payloads; exits 0
 * when allowed or on empty stdin.
 */

import path from "node:path";
import { stdin } from "node:process";
import { fileURLToPath } from "node:url";

const WRAPPER_PREFIXES = new Set(["sudo", "env", "command", "nohup", "time", "xargs", "&"]);
const SHELL_WRAPPERS = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash"]);
const WIN_SHELL_WRAPPERS = new Set(["cmd", "powershell", "pwsh"]);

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

// Split a shell command line into individual pipeline/chained segments while
// honoring single quotes, double quotes, and extracting nested $(...) / `...`.
export function splitSegments(command) {
  const segments = [];
  const nested = [];
  let cur = "";
  let inSingle = false;
  let inDouble = false;

  const pushCur = () => {
    if (cur.trim()) segments.push(cur.trim());
    cur = "";
  };

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    const next = command[i + 1] || "";

    if (inSingle) {
      cur += ch;
      if (ch === "'") inSingle = false;
      continue;
    }

    if (ch === "\\" && (next === '"' || next === "'" || next === "\\")) {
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
      const inner = command.slice(i + 2, depth === 0 ? j - 1 : j);
      if (inner.trim()) nested.push(inner.trim());
      cur += " ";
      i = j - 1;
      continue;
    }

    // Extract backtick command substitutions outside single quotes.
    if (ch === "`") {
      let j = i + 1;
      while (j < command.length && command[j] !== "`") {
        if (command[j] === "\\" && j + 1 < command.length) j += 1;
        j += 1;
      }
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
    }

    cur += ch;
  }
  pushCur();

  for (const sub of nested) {
    segments.push(...splitSegments(sub));
  }
  return segments;
}

export function tokenizeSegment(segment) {
  const tokens = [];
  let cur = "";
  let inSingle = false;
  let inDouble = false;
  let hasToken = false;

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

    if (inDouble) {
      if (ch === "\\" && (next === '"' || next === "\\" || next === "$")) {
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

    if (ch === "\\") {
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

function _unwrapCommandTokens(tokens) {
  let idx = 0;
  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
      idx += 1;
      continue;
    }
    const exe = _normalizeExe(tok);
    if (WRAPPER_PREFIXES.has(exe)) {
      idx += 1;
      // Skip wrapper flags such as `sudo -u root` or `xargs -I{}`.
      while (idx < tokens.length && tokens[idx].startsWith("-")) {
        const flag = tokens[idx];
        idx += 1;
        if ((flag === "-u" || flag === "-g" || flag === "-n" || flag === "-I") && idx < tokens.length) {
          idx += 1;
        }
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
    for (const arg of subargs) {
      const low = arg.toLowerCase();
      if (low === "--force" || /^-[a-z]*f[a-z]*$/i.test(arg)) {
        return `git clean ${arg}`;
      }
    }
    return null;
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

function _classifySingleCommand(tokens) {
  const unwrapped = _unwrapCommandTokens(tokens);
  if (unwrapped.length === 0) return null;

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
  if (SHELL_WRAPPERS.has(exe)) {
    const cIdx = args.findIndex((a) => /^-[a-z]*c$/i.test(a));
    if (cIdx >= 0 && args[cIdx + 1]) {
      return classifyCommand(args[cIdx + 1]);
    }
  }
  if (WIN_SHELL_WRAPPERS.has(exe)) {
    const idx = args.findIndex((a) => /^(\/c|\/k|-c|-command)$/i.test(a));
    if (idx >= 0 && args[idx + 1]) {
      return classifyCommand(args.slice(idx + 1).join(" "));
    }
  }

  return null;
}

export function classifyCommand(command) {
  if (!command || typeof command !== "string") return null;
  for (const segment of splitSegments(command)) {
    const tokens = tokenizeSegment(segment);
    const reason = _classifySingleCommand(tokens);
    if (reason) return reason;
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

  const hit = classifyCommand(command);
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    process.stderr.write(`block-destructive hook error (fail-closed): ${err.message}\n`);
    process.exit(2);
  });
}
