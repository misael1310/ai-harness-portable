<#
.SYNOPSIS
  Install the portable AI harness into a target project directory.

.DESCRIPTION
  Copies the .ai/, .claude/, .cursor/, AGENTS.md, CLAUDE.md, and opencode.json
  bundles from this staging directory into a destination project.

  Default behavior: refuse to overwrite. If any target path already exists, list
  every collision and exit with a non-zero code.

  -Force: overwrite existing harness files at the destination (still asks for
    typed confirmation unless -Yes is also passed). Project memory (top-level
    .ai/*.md except HARNESS.md) is always kept.
  -Yes: skip the typed confirmation prompt that -Force triggers.
  -DryRun: report what would be copied / overwritten without writing anything.

.PARAMETER Destination
  Absolute or relative path to the target project root. Defaults to current
  directory.

.EXAMPLE
  .\install.ps1
  .\install.ps1 -Destination "C:\repos\my-project"
  .\install.ps1 -Destination "..\my-project" -DryRun
  .\install.ps1 -Destination "..\my-project" -Force -Yes
#>
[CmdletBinding()]
param(
  [string]$Destination = (Get-Location).Path,
  [switch]$Force,
  [switch]$Yes,
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"

function Write-Info  ($msg) { Write-Host "[harness-install] $msg" -ForegroundColor Cyan }
function Write-Warn  ($msg) { Write-Host "[harness-install] $msg" -ForegroundColor Yellow }
function Write-Err   ($msg) { Write-Host "[harness-install] $msg" -ForegroundColor Red }

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
# ProviderPath is a plain file system path; Path keeps UNC and PSDrive prefixes that .NET rejects.
$source = (Resolve-Path -LiteralPath $scriptDir).ProviderPath

try {
  $target = (Resolve-Path -LiteralPath $Destination -ErrorAction Stop).ProviderPath
} catch {
  Write-Err "Destination does not exist: $Destination"
  exit 2
}

if (-not (Test-Path -LiteralPath $target -PathType Container)) {
  Write-Err "Destination is not a directory: $target"
  exit 2
}

# Guard: refuse to install into the staging directory itself.
if ($source -eq $target) {
  Write-Err "Source and destination resolve to the same path. Pick a different -Destination."
  exit 2
}

Write-Info "Source:      $source"
Write-Info "Destination: $target"
if ($DryRun) { Write-Info "Mode: DRY RUN (no files will be written)" }
if ($Force)  { Write-Warn "Mode: -Force (existing harness files will be overwritten; project memory is kept)" }

# Top-level entries that ship with the harness. Anything not listed here stays
# inside the staging directory and is never copied (install.ps1, install.sh,
# install.test.mjs, README.md, .gitignore.harness-suggested).
$entries = @(
  ".ai",
  ".claude",
  ".cursor",
  ".opencode",
  "AGENTS.md",
  "CLAUDE.md",
  "opencode.json"
)

# Project memory: every top-level .ai/*.md except HARNESS.md, which belongs to the
# kit, plus the review counters. An existing copy is never overwritten.
function Test-ProjectMemory ($rel) {
  return $rel -match '^\.ai/((?!HARNESS\.md$)[^/]+\.md|\.harness-state\.json)$'
}

# Phase 1 — list the files to install and detect collisions.
$toCopy = New-Object System.Collections.Generic.List[string]
$collisions = New-Object System.Collections.Generic.List[string]
$kept = New-Object System.Collections.Generic.List[string]
$blocked = New-Object System.Collections.Generic.List[string]
foreach ($entry in $entries) {
  $sourcePath = Join-Path -Path $source -ChildPath $entry
  if (-not (Test-Path -LiteralPath $sourcePath)) { continue }

  # -Force includes dotfiles, which PowerShell treats as hidden outside Windows.
  Get-ChildItem -LiteralPath $sourcePath -Recurse -File -Force | ForEach-Object {
    $rel = $_.FullName.Substring($source.Length).TrimStart('\','/').Replace('\','/')
    $destFile = Join-Path -Path $target -ChildPath $rel
    if (Test-Path -LiteralPath $destFile -PathType Container) { $blocked.Add($rel); return }
    if (Test-Path -LiteralPath $destFile) {
      if (Test-ProjectMemory $rel) { $kept.Add($rel); return }
      $collisions.Add($rel)
    }
    $toCopy.Add($rel)
  }
}

if ($blocked.Count -gt 0) {
  Write-Err "Found a directory where a file belongs ($($blocked.Count)). Nothing was written; move or remove it and run again:"
  foreach ($b in $blocked) { Write-Host "  - $b" }
  exit 1
}
if ($kept.Count -gt 0) {
  Write-Info "Project memory found ($($kept.Count) file(s), never overwritten):"
  foreach ($k in $kept) { Write-Host "  - $k" }
}
if ($collisions.Count -gt 0) {
  Write-Warn "Collisions detected ($($collisions.Count) file(s) already exist at destination):"
  foreach ($c in $collisions) { Write-Host "  - $c" }
}
if (($collisions.Count + $kept.Count) -gt 0 -and -not $Force) {
  Write-Err "Refusing to install over an existing harness. Re-run with -Force to update it (project memory is kept), or move/remove the files above."
  exit 1
}
if ($collisions.Count -gt 0 -and -not $Yes) {
  $reply = Read-Host "Type 'overwrite' to confirm overwriting the $($collisions.Count) colliding file(s) above"
  if ($reply -ne 'overwrite') {
    Write-Err "Aborted by user."
    exit 1
  }
}

if ($DryRun) {
  Write-Info "Dry run complete. No files written."
  exit 0
}

# Phase 2 — copy.
$installed = 0
foreach ($rel in $toCopy) {
  $sourceFile = Join-Path -Path $source -ChildPath $rel
  $destFile = Join-Path -Path $target -ChildPath $rel
  [void][System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($destFile))
  if (Test-ProjectMemory $rel) {
    # overwrite=$false creates the file exclusively, so memory written since planning survives.
    try { [System.IO.File]::Copy($sourceFile, $destFile, $false) }
    catch [System.IO.IOException] {
      if (-not (Test-Path -LiteralPath $destFile -PathType Leaf)) { throw }
      Write-Info "Kept $rel, created while the installer was running."
      $kept.Add($rel)
      continue
    }
  } else {
    Copy-Item -LiteralPath $sourceFile -Destination $destFile -Force
  }
  $installed++
}

Write-Info "Installed $installed file(s)."
if ($kept.Count -gt 0) {
  Write-Info "Kept $($kept.Count) project memory file(s). Compare .ai/CONVENTIONS.md and .ai/SECURITY_RULES.md with the kit to pick up new default rules."
}
Write-Info "Next: review .gitignore.harness-suggested in this staging dir and append to your project's .gitignore if desired."
Write-Info "Then run /harness-onboard (Claude Code) or paste .claude/commands/harness-onboard.md into OpenCode/Cursor."
exit 0
