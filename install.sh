#!/usr/bin/env bash
# Install the portable AI harness into a target project directory.
#
# Default: refuse to overwrite. If any target path already exists, list every
# collision and exit non-zero.
#
# Flags:
#   --force         overwrite existing harness files at the destination; project
#                   memory (top-level .ai/*.md except HARNESS.md) is always kept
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
  printf '[harness-install] Install via Homebrew (`brew install bash`) and run with the new bash, or use the PowerShell installer.\n' >&2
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
      sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'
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
[[ $FORCE   -eq 1 ]] && warn "Mode: --force (existing harness files will be overwritten; project memory is kept)"

ENTRIES=(
  ".ai"
  ".claude"
  ".cursor"
  ".opencode"
  "AGENTS.md"
  "CLAUDE.md"
  "opencode.json"
)

# Project memory: every top-level .ai/*.md except HARNESS.md, which belongs to the
# kit, plus the review counters. An existing copy is never overwritten.
is_project_memory() {
  case "$1" in
    .ai/HARNESS.md | .ai/*/*) return 1 ;;
    .ai/*.md | .ai/.harness-state.json) return 0 ;;
    *) return 1 ;;
  esac
}

# Phase 1 — list the files to install and detect collisions.
files=()
for entry in "${ENTRIES[@]}"; do
  src="$SOURCE_DIR/$entry"
  if [[ -d "$src" ]]; then
    # set -e cannot see find failing inside <( ), so the marker is sent only on success.
    listed=0
    while IFS= read -r -d '' f; do
      if [[ "$f" == listed ]]; then listed=1; else files+=("$entry/${f#"$src"/}"); fi
    done < <(find "$src" -type f -print0 && printf 'listed\0')
    [[ $listed -eq 1 ]] || { err "Could not list $src"; exit 1; }
  elif [[ -e "$src" ]]; then
    files+=("$entry")
  fi
done

to_copy=()
collisions=()
kept=()
blocked=()
for rel in "${files[@]}"; do
  if [[ -d "$TARGET_DIR/$rel" ]]; then
    blocked+=("$rel")
    continue
  fi
  if [[ -e "$TARGET_DIR/$rel" || -L "$TARGET_DIR/$rel" ]]; then
    if is_project_memory "$rel"; then
      kept+=("$rel")
      continue
    fi
    collisions+=("$rel")
  fi
  to_copy+=("$rel")
done

if [[ ${#blocked[@]} -gt 0 ]]; then
  err "Found a directory where a file belongs (${#blocked[@]}). Nothing was written; move or remove it and run again:"
  printf '  - %s\n' "${blocked[@]}"
  exit 1
fi
if [[ ${#kept[@]} -gt 0 ]]; then
  log "Project memory found (${#kept[@]} file(s), never overwritten):"
  printf '  - %s\n' "${kept[@]}"
fi
if [[ ${#collisions[@]} -gt 0 ]]; then
  warn "Collisions detected (${#collisions[@]} file(s) already exist at destination):"
  printf '  - %s\n' "${collisions[@]}"
fi
if [[ $((${#collisions[@]} + ${#kept[@]})) -gt 0 && $FORCE -ne 1 ]]; then
  err "Refusing to install over an existing harness. Re-run with --force to update it (project memory is kept), or move/remove the files above."
  exit 1
fi
if [[ ${#collisions[@]} -gt 0 && $YES -ne 1 ]]; then
  read -r -p "Type 'overwrite' to confirm overwriting the ${#collisions[@]} colliding file(s) above: " reply
  if [[ "$reply" != "overwrite" ]]; then
    err "Aborted by user."
    exit 1
  fi
fi

if [[ $DRY_RUN -eq 1 ]]; then
  log "Dry run complete. No files written."
  exit 0
fi

# Phase 2 — copy.
installed=0
for rel in "${to_copy[@]}"; do
  dst="$TARGET_DIR/$rel"
  [[ -d "${dst%/*}" ]] || mkdir -p "${dst%/*}"
  if is_project_memory "$rel"; then
    # noclobber creates the file exclusively, so memory written since planning survives.
    status=0
    (set -C; { exec 3>"$dst"; } 2>/dev/null || exit 1; cat "$SOURCE_DIR/$rel" >&3 || exit 2) || status=$?
    if [[ $status -eq 1 && -f "$dst" ]]; then
      log "Kept $rel, created while the installer was running."
      kept+=("$rel")
      continue
    fi
    if [[ $status -ne 0 ]]; then
      # Status 2: this run created the file, so do not leave it to be kept as memory.
      if [[ $status -eq 2 ]]; then rm -f -- "$dst"; fi
      err "Could not write $rel"
      exit 1
    fi
  else
    cp -a "$SOURCE_DIR/$rel" "$dst"
  fi
  installed=$((installed + 1))
done

log "Installed $installed file(s)."
if [[ ${#kept[@]} -gt 0 ]]; then
  log "Kept ${#kept[@]} project memory file(s). Compare .ai/CONVENTIONS.md and .ai/SECURITY_RULES.md with the kit to pick up new default rules."
fi
log "Next: review .gitignore.harness-suggested in this staging dir and append to your project's .gitignore if desired."
log "Then run /harness-onboard (Claude Code) or paste .claude/commands/harness-onboard.md into OpenCode/Cursor."
exit 0
