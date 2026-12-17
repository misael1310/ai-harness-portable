#!/usr/bin/env bash
# Install the portable AI harness into a target project directory.
#
# Default: refuse to overwrite. If any target path already exists, list every
# collision and exit non-zero.
#
# Flags:
#   --force         overwrite existing files at the destination
#   --yes           skip the typed confirmation prompt that --force triggers
#   --dry-run       report what would be copied / overwritten without writing
#   --destination D target project root (default: current directory)
#
# Usage:
#   ./install.sh
#   ./install.sh --destination /path/to/project
#   ./install.sh --destination ../my-project --dry-run
#   ./install.sh --destination ../my-project --force --yes

set -euo pipefail

# Requires Bash 4+ for [[, process substitution, ${var#"pattern"}, and arrays.
# macOS default bash is 3.2 — install bash 4+ via Homebrew (`brew install bash`)
# and re-run, or invoke explicitly: `/opt/homebrew/bin/bash install.sh ...`.
if [ -z "${BASH_VERSION:-}" ]; then
  printf '[harness-install] ERROR: this script requires bash, not sh/dash/zsh. Re-run with: bash install.sh ...\n' >&2
  exit 2
fi
_bash_major="${BASH_VERSINFO[0]:-0}"
if [ "$_bash_major" -lt 4 ]; then
  printf '[harness-install] ERROR: bash %s detected; bash 4+ required (macOS default is 3.2).\n' "$BASH_VERSION" >&2
  printf '[harness-install] Install via Homebrew (brew install bash) and run with the new bash, or use the PowerShell installer.\n' >&2
  exit 2
fi

DESTINATION="$(pwd)"
FORCE=0
YES=0
DRY_RUN=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --force)        FORCE=1; shift ;;
    --yes)          YES=1; shift ;;
    --dry-run)      DRY_RUN=1; shift ;;
    --destination)  DESTINATION="${2:?--destination needs a value}"; shift 2 ;;
    --destination=*) DESTINATION="${1#*=}"; shift ;;
    -h|--help)
      sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "[harness-install] Unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

log()  { printf '[harness-install] %s\n' "$1"; }
warn() { printf '[harness-install] %s\n' "$1" >&2; }
err()  { printf '[harness-install] ERROR: %s\n' "$1" >&2; }

# Resolve script directory (handle symlinks).
SOURCE_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" &> /dev/null && pwd -P)"

if [[ ! -d "$DESTINATION" ]]; then
  err "Destination does not exist or is not a directory: $DESTINATION"
  exit 2
fi
TARGET_DIR="$(cd -- "$DESTINATION" &> /dev/null && pwd -P)"

if [[ "$SOURCE_DIR" == "$TARGET_DIR" ]]; then
  err "Source and destination resolve to the same path. Pick a different --destination."
  exit 2
fi

log "Source:      $SOURCE_DIR"
log "Destination: $TARGET_DIR"
[[ $DRY_RUN -eq 1 ]] && log "Mode: DRY RUN (no files will be written)"
[[ $FORCE   -eq 1 ]] && warn "Mode: --force (existing files will be overwritten)"

# Timestamp for this run, used to name any .incoming-<ts> sidecar written below.
RUN_TS="$(date +%Y%m%d-%H%M%S)"

# Checks whether an existing sidecar for `$dst_file` already has byte-identical content.
has_identical_sidecar() {
  local src_file="$1" dst_file="$2"
  local dst_dir dst_base candidate suffix
  dst_dir="$(dirname -- "$dst_file")"
  dst_base="$(basename -- "$dst_file")"
  [[ -d "$dst_dir" ]] || return 1
  for candidate in "$dst_dir/$dst_base.incoming-"*; do
    [[ -f "$candidate" && ! -L "$candidate" ]] || continue
    suffix="${candidate#"$dst_dir/$dst_base.incoming-"}"
    [[ "$suffix" =~ ^[0-9]{8}-[0-9]{6}(-[0-9]+)?$ ]] || continue
    if cmp -s "$src_file" "$candidate"; then
      return 0
    fi
  done
  return 1
}

# Writes a sidecar only when no identical sidecar already exists for `$dst_file`, staging into a
# temp file first and publishing atomically via `ln` (or noclobber fallback) so an interrupted
# copy can never leave a truncated `.incoming-*` sidecar behind.
write_sidecar_if_needed() {
  local src_file="$1" dst_file="$2"
  local dst_dir tmp_file candidate n=2
  if has_identical_sidecar "$src_file" "$dst_file"; then
    return 0
  fi
  dst_dir="$(dirname -- "$dst_file")"
  tmp_file="$(mktemp "$dst_dir/.tmp-sidecar.XXXXXX")" || {
    err "Could not create temporary sidecar file in $dst_dir."
    exit 1
  }
  if ! cp -a "$src_file" "$tmp_file"; then
    rm -f "$tmp_file"
    err "Failed to stage sidecar copy for $dst_file."
    exit 1
  fi

  candidate="$dst_file.incoming-$RUN_TS"
  while true; do
    if ln "$tmp_file" "$candidate" 2>/dev/null; then
      rm -f "$tmp_file"
      return 0
    fi
    if [[ ! -e "$candidate" && ! -L "$candidate" ]]; then
      if (set -C; : > "$candidate") 2>/dev/null; then
        if cp -a "$tmp_file" "$candidate"; then
          rm -f "$tmp_file"
          return 0
        fi
        rm -f "$candidate" "$tmp_file"
        err "Failed to write sidecar copy for $dst_file."
        exit 1
      fi
    fi
    candidate="$dst_file.incoming-$RUN_TS-$n"
    n=$((n + 1))
    if [[ $n -gt 1000 ]]; then
      rm -f "$tmp_file"
      err "Could not reserve a sidecar name for $dst_file after 1000 attempts."
      exit 1
    fi
  done
}

# Files that accumulate the CONSUMER'S OWN content once the harness is in use. The kit ships
# each one as a pristine scaffold, so a naive reinstall replaces a project's entire durable
# memory layer with an empty template. This was verified, not assumed: an ADR written into
# DECISIONS.md was destroyed by `--force --yes` with no prompt and no backup.
#
# The rule below is applied in every phase and is deliberately NOT overridable by --force or
# --yes, for the same reason the hooks.json guard is not: destroying a project's decision record
# should never happen unattended. This mirrors that existing guard rather than inventing a
# second, differently-shaped protection.
#
#   destination copy is byte-identical to the shipped scaffold
#     -> the consumer never touched it; replacing it is a no-op, so it is replaced.
#   destination copy differs
#     -> it holds their content. It is PRESERVED untouched. The incoming scaffold is written
#        beside it as <name>.incoming-<timestamp> so a genuine kit update is still available to
#        merge by hand, and the file is named in the "Preserved" report.
#
# CONVENTIONS.md and SECURITY_RULES.md are in this list even though the kit also evolves them.
# /harness-evolve and "Save this as a rule" write consumer policy into both, so an unattended
# reinstall would silently delete accumulated security rules. The cost is that a genuine kit
# policy update no longer lands on its own: it arrives as the .incoming sidecar, and
# .ai/scripts/reconcile-state.mjs reports it until it is merged. A visible stale file beats a
# silent deletion.
STATE_FILES=(
  ".ai/.harness-state.json"
  ".ai/AGENT_HANDOFF.md"
  ".ai/TASK_LOG.md"
  ".ai/DECISIONS.md"
  ".ai/PROJECT_CONTEXT.md"
  ".ai/PROJECT_INDEX.md"
  ".ai/RETRIEVAL_INDEX.md"
  ".ai/TOOLS_AUDIT.md"
  ".ai/CONVENTIONS.md"
  ".ai/SECURITY_RULES.md"
)

is_state_file() {
  local candidate="$1" s
  for s in "${STATE_FILES[@]}"; do
    [[ "$candidate" == "$s" ]] && return 0
  done
  return 1
}

# True only when the destination file must be left alone: it is a state file, it already exists,
# and its bytes differ from the scaffold this kit ships. cmp is a byte comparison, so a file that
# differs only by line ending counts as diverged — the conservative direction.
should_preserve() {
  local src_file="$1" dst_file="$2" rel="$3"
  is_state_file "$rel" || return 1
  [[ -e "$dst_file" ]] || return 1
  cmp -s "$src_file" "$dst_file" && return 1
  return 0
}

# Directories that are never shipped to a consumer, at any depth inside an entry.
#
# `node_modules` is a build artifact, not harness source. Vendoring it would push tens of
# megabytes of unscanned third-party code — including platform-specific compiled binaries that
# are wrong on any other OS — into every consumer project, where it stays invisible to their
# own dependency scanning because it never enters their lockfile. See OWASP LLM Top 10:2025,
# LLM03 Supply Chain, "Traditional Third-party Package Vulnerabilities" (mapped to A06:2021)
# and Prevention #2/#5/#9. Being listed in a .gitignore does NOT protect against this: the
# installer copies from the filesystem and never consults git.
EXCLUDED_DIR="node_modules"

# Enumerates the shippable files under a directory, NUL-separated, skipping excluded trees.
# Every phase below — collisions, payload listing, copy, count — goes through this one
# function, so no phase can disagree with another about what ships.
payload_files() {
  find "$1" -type d -name "$EXCLUDED_DIR" -prune -o -type f -print0
}

# Collects `payload_files` into global `PAYLOAD_LIST` and propagates any `find` exit failure
# instead of letting process substitution swallow traversal errors.
collect_payload_files() {
  local root="$1" item rc="" seen_rc=0
  PAYLOAD_LIST=()
  while IFS= read -r -d '' item; do
    if [[ "$item" == $'\x01RC:'* ]]; then
      rc="${item#$'\x01RC:'}"
      seen_rc=1
      break
    fi
    PAYLOAD_LIST+=("$item")
  done < <(
    find_rc=0
    payload_files "$root" || find_rc=$?
    printf '\x01RC:%d\0' "$find_rc"
  )
  if [[ $seen_rc -ne 1 || "$rc" != "0" ]]; then
    err "Failed to enumerate payload files under: $root"
    exit 1
  fi
}

ENTRIES=(
  ".agents"
  ".ai"
  ".claude"
  ".cursor"
  ".opencode"
  "AGENTS.md"
  "CLAUDE.md"
  "opencode.json"
)

assert_dest_path_safe() {
  local target_root="$1" rel_path="$2"
  local cur="$target_root" rel_so_far=""
  local -a parts
  IFS='/' read -r -a parts <<< "$rel_path"
  local last_idx=$((${#parts[@]} - 1))
  local i seg is_leaf resolved_parent
  for i in "${!parts[@]}"; do
    seg="${parts[$i]}"
    if [[ -z "$seg" || "$seg" == "." || "$seg" == ".." ]]; then
      err "Refusing unsafe relative destination segment in '$rel_path'."
      exit 1
    fi
    cur="$cur/$seg"
    rel_so_far="${rel_so_far:+$rel_so_far/}$seg"
    is_leaf=0
    [[ $i -eq $last_idx ]] && is_leaf=1
    if [[ -L "$cur" ]]; then
      err "Refusing to write through symbolic link in destination: $rel_so_far"
      exit 1
    fi
    if [[ ! -e "$cur" ]]; then
      break
    fi
    if [[ $is_leaf -eq 0 ]]; then
      if [[ ! -d "$cur" ]]; then
        err "Destination parent path is not a directory: $rel_so_far"
        exit 1
      fi
      resolved_parent="$(cd -- "$cur" &> /dev/null && pwd -P)"
      if [[ "$resolved_parent" != "$target_root" && "$resolved_parent" != "$target_root/"* ]]; then
        err "Destination parent resolves outside target root: $rel_so_far"
        exit 1
      fi
    elif [[ ! -f "$cur" ]]; then
      err "Destination file path is not a regular file: $rel_so_far"
      exit 1
    fi
  done
}

# Phase 1 — collision detection, destination-containment preflight, and preserved-state census.
#
# Both lists are built here, in one pass, so the dry run can promise exactly what the copy phase
# will do. A preserved file is reported separately from a collision: it exists at the
# destination, but unlike a collision it will NOT be overwritten whatever flags are passed.
collisions=()
preserved=()
for entry in "${ENTRIES[@]}"; do
  src="$SOURCE_DIR/$entry"
  dst="$TARGET_DIR/$entry"
  [[ ! -e "$src" ]] && continue

  if [[ -d "$src" ]]; then
    collect_payload_files "$src"
    for f in "${PAYLOAD_LIST[@]}"; do
      rel="${f#"$src"/}"
      assert_dest_path_safe "$TARGET_DIR" "$entry/$rel"
      if should_preserve "$f" "$dst/$rel" "$entry/$rel"; then
        preserved+=("$entry/$rel")
      elif [[ -e "$dst/$rel" ]]; then
        collisions+=("$entry/$rel")
      fi
    done
  else
    assert_dest_path_safe "$TARGET_DIR" "$entry"
    if should_preserve "$src" "$dst" "$entry"; then
      preserved+=("$entry")
    elif [[ -e "$dst" ]]; then
      collisions+=("$entry")
    fi
  fi
done

# Payload enumeration. Without this a dry run against a clean destination prints nothing at
# all, because only collisions were ever listed — so there was no way to see what would be
# copied. Printed for every entry, not just the new ones.
log "Payload:"
for entry in "${ENTRIES[@]}"; do
  src="$SOURCE_DIR/$entry"
  if [[ ! -e "$src" ]]; then
    printf '  - %s (missing from staging directory, skipped)\n' "$entry"
  elif [[ -d "$src" ]]; then
    collect_payload_files "$src"
    printf '  - %s (%s file(s))\n' "$entry" "${#PAYLOAD_LIST[@]}"
  else
    printf '  - %s (1 file)\n' "$entry"
  fi
done

if [[ ${#preserved[@]} -gt 0 ]]; then
  log "Preserved (${#preserved[@]} file(s) hold your content and will NOT be overwritten):"
  for p in "${preserved[@]}"; do printf '  - %s\n' "$p"; done
  log "The incoming scaffold for each is written beside it as <name>.incoming-$RUN_TS to merge by hand."
fi

# Reports whether any named hook group in a hooks.json is active.
# Prints exactly one of: enabled | disabled | unknown*.
hooks_group_state() {
  local file="$1" state
  [[ -f "$file" && ! -L "$file" && -r "$file" ]] || { printf 'unknown-unreadable'; return; }
  command -v node >/dev/null 2>&1 || { printf 'unknown-no-parser'; return; }
  state=$(node -e '
    const fs = require("node:fs");
    try {
      const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
      const parsed = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      if (!isPlainObject(parsed)) { process.stdout.write("unknown-shape"); }
      else {
        // A group that is not itself an object cannot be shown to be disabled, so it counts
        // as active. Skipping it instead would report a hand-edited file as safe to replace.
        const active = Object.values(parsed).some(
          (g) => !isPlainObject(g) || !Object.prototype.hasOwnProperty.call(g, "enabled") || g.enabled !== false,
        );
        process.stdout.write(active ? "enabled" : "disabled");
      }
    } catch { process.stdout.write("unknown-shape"); }
  ' "$file" 2>/dev/null)
  printf '%s' "${state:-unknown}"
}

# Active-protection guard. Evaluated before the collision exit so `--dry-run` without `--force`
# still reports active hooks at the destination.
dest_hooks="$TARGET_DIR/.agents/hooks.json"
dest_hooks_state="disabled"
if [[ -e "$dest_hooks" || -L "$dest_hooks" ]]; then
  dest_hooks_state=$(hooks_group_state "$dest_hooks")
fi

# One sentence per state, so a refusal always names its own cause.
case "$dest_hooks_state" in
  enabled)            state_reason="it has at least one active hook group" ;;
  unknown-no-parser)  state_reason="node is not on PATH, so its contents could not be verified; install Node 18+ or inspect the file yourself" ;;
  unknown-unreadable) state_reason="it could not be read as a regular file" ;;
  unknown-shape)      state_reason="it is not valid JSON, or its top level is not an object" ;;
  *)                  state_reason="its contents could not be verified" ;;
esac

if [[ $DRY_RUN -eq 1 && "$dest_hooks_state" != "disabled" ]]; then
  warn "Note: the destination .agents/hooks.json is not verifiably disabled — $state_reason."
  warn "A real run would stop and require an interactive confirmation before overwriting it."
fi

if [[ ${#collisions[@]} -gt 0 ]]; then
  warn "Collisions detected (${#collisions[@]} file(s) already exist at destination):"
  for c in "${collisions[@]}"; do printf '  - %s\n' "$c"; done
  if [[ $FORCE -ne 1 ]]; then
    err "Refusing to overwrite. Re-run with --force to overwrite, or move/remove the colliding files."
    exit 1
  fi
  if [[ $YES -ne 1 && $DRY_RUN -ne 1 ]]; then
    read -r -p "Type 'overwrite' to confirm overwriting the ${#collisions[@]} file(s) above: " reply
    if [[ "$reply" != "overwrite" ]]; then
      err "Aborted by user."
      exit 1
    fi
  fi
fi

if [[ $DRY_RUN -ne 1 && "$dest_hooks_state" != "disabled" ]]; then
  warn "Refusing to treat the destination .agents/hooks.json as safe to overwrite: $state_reason."
  warn "Overwriting it could replace active protection with the shipped disabled defaults."
  if [[ ! -t 0 ]]; then
    err "Refusing to downgrade active protection without an interactive confirmation."
    exit 1
  fi
  read -r -p "Type 'overwrite-active-protection' to confirm: " reply
  if [[ "$reply" != "overwrite-active-protection" ]]; then
    err "Aborted: active protection left in place."
    exit 1
  fi
fi

if [[ $DRY_RUN -eq 1 ]]; then
  log "Dry run complete. No files written."
  exit 0
fi

# Phase 2 — copy.
copied=0
actual_preserved=0
for entry in "${ENTRIES[@]}"; do
  src="$SOURCE_DIR/$entry"
  dst="$TARGET_DIR/$entry"
  [[ ! -e "$src" ]] && continue

  if [[ -d "$src" ]]; then
    mkdir -p "$dst"
    # Copied file by file rather than with `cp -a "$src/."`, because a bulk recursive copy
    # cannot skip an excluded tree. Routing through collect_payload_files guarantees the copy
    # ships exactly what the payload listing above promised.
    collect_payload_files "$src"
    for f in "${PAYLOAD_LIST[@]}"; do
      rel="${f#"$src"/}"
      mkdir -p "$dst/$(dirname "$rel")"
      if should_preserve "$f" "$dst/$rel" "$entry/$rel"; then
        write_sidecar_if_needed "$f" "$dst/$rel"
        actual_preserved=$((actual_preserved + 1))
        continue
      fi
      cp -a "$f" "$dst/$rel"
      copied=$((copied + 1))
    done
  else
    # No current STATE_FILES entry is a top-level file, so this guard never fires today. It is
    # here so that adding one later cannot silently bypass the preservation rule.
    if should_preserve "$src" "$dst" "$entry"; then
      write_sidecar_if_needed "$src" "$dst"
      actual_preserved=$((actual_preserved + 1))
    else
      cp -a "$src" "$dst"
      copied=$((copied + 1))
    fi
  fi
done

log "Installed $copied file(s)."
if [[ $actual_preserved -gt 0 ]]; then
  log "Preserved $actual_preserved file(s) holding your content; their incoming scaffolds are beside them as *.incoming-$RUN_TS (skipped if an identical sidecar already existed)."
  log "Action required: run 'node .ai/scripts/reconcile-state.mjs' in the destination to list what"
  log "                 the incoming scaffolds add, then /harness-reconcile to merge them."
fi
log "Next: review .gitignore.harness-suggested in this staging dir and append to your project's .gitignore if desired."
log "Then run /harness-onboard (Claude Code) or paste .claude/commands/harness-onboard.md into OpenCode/Cursor."
exit 0
