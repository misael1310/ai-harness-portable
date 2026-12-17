<#
.SYNOPSIS
  Install the portable AI harness into a target project directory.

.DESCRIPTION
  Copies the .agents/, .ai/, .claude/, .cursor/, .opencode/, AGENTS.md,
  CLAUDE.md, and opencode.json bundles from this staging directory into a
  destination project.

  Default behavior: refuse to overwrite. If any target path already exists, list
  every collision and exit with a non-zero code.

  -Force: overwrite existing files at the destination (still asks for typed
    confirmation unless -Yes is also passed).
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
[System.Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidUsingWriteHost', '')]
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
$source = (Resolve-Path -LiteralPath $scriptDir).Path

try {
  $target = (Resolve-Path -LiteralPath $Destination -ErrorAction Stop).Path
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
if ($Force)  { Write-Warn "Mode: --Force (existing files will be overwritten)" }

# Top-level entries that ship with the harness. Anything not listed here stays
# inside the staging directory and is never copied (install.ps1, install.sh,
# README.md, .gitignore.harness-suggested).
# Timestamp for this run, used to name any .incoming-<ts> sidecar written below.
$runTs = Get-Date -Format "yyyyMMdd-HHmmss"

function Test-HasIdenticalSidecar {
  param(
    [Parameter(Mandatory)][string]$SourceFile,
    [Parameter(Mandatory)][string]$DestinationFile
  )
  $dir = Split-Path -Parent $DestinationFile
  $leaf = Split-Path -Leaf $DestinationFile
  if (-not (Test-Path -LiteralPath $dir -PathType Container)) { return $false }
  $pattern = '^' + [regex]::Escape($leaf) + '\.incoming-\d{8}-\d{6}(?:-\d+)?$'
  $srcHash = (Get-FileHash -LiteralPath $SourceFile -Algorithm SHA256).Hash
  foreach ($item in Get-ChildItem -LiteralPath $dir -File -Force) {
    if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
    if ($item.Name -notmatch $pattern) { continue }
    $candHash = (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash
    if ($candHash -eq $srcHash) { return $true }
  }
  return $false
}

# Writes a sidecar only when no identical sidecar already exists for DestinationFile, staging
# into a temp file first and publishing atomically via [System.IO.File]::Move so an interrupted
# copy can never leave a truncated `.incoming-*` sidecar behind.
function Save-SidecarIfNeeded {
  param(
    [Parameter(Mandatory)][string]$SourceFile,
    [Parameter(Mandatory)][string]$DestinationFile
  )
  if (Test-HasIdenticalSidecar -SourceFile $SourceFile -DestinationFile $DestinationFile) {
    return
  }
  $dir = Split-Path -Parent $DestinationFile
  $tmp = Join-Path -Path $dir -ChildPath (".tmp-sidecar-" + [System.Guid]::NewGuid().ToString("N"))
  try {
    Copy-Item -LiteralPath $SourceFile -Destination $tmp -Force
    $n = 2
    $candidate = "$DestinationFile.incoming-$runTs"
    while ($true) {
      try {
        [System.IO.File]::Move($tmp, $candidate)
        return
      } catch [System.IO.IOException] {
        if (-not ([System.IO.File]::Exists($candidate) -or [System.IO.Directory]::Exists($candidate))) {
          throw
        }
        $candidate = "$DestinationFile.incoming-$runTs-$n"
        $n += 1
        if ($n -gt 1000) {
          Write-Err "Could not reserve a sidecar name for $DestinationFile after 1000 attempts."
          exit 1
        }
      }
    }
  } finally {
    if (Test-Path -LiteralPath $tmp) {
      Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
    }
  }
}

# Files that accumulate the CONSUMER'S OWN content once the harness is in use. The kit ships
# each one as a pristine scaffold, so a naive reinstall replaces a project's entire durable
# memory layer with an empty template. This was verified, not assumed: an ADR written into
# DECISIONS.md was destroyed by `--force --yes` with no prompt and no backup.
#
# The rule below is applied in every phase and is deliberately NOT overridable by -Force or
# -Yes, for the same reason the hooks.json guard is not: destroying a project's decision record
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
#
# Paths are stored with forward slashes and compared after normalizing the candidate, so the
# same list is authoritative on both installers.
$stateFiles = @(
  ".ai/.harness-state.json",
  ".ai/AGENT_HANDOFF.md",
  ".ai/TASK_LOG.md",
  ".ai/DECISIONS.md",
  ".ai/PROJECT_CONTEXT.md",
  ".ai/PROJECT_INDEX.md",
  ".ai/RETRIEVAL_INDEX.md",
  ".ai/TOOLS_AUDIT.md",
  ".ai/CONVENTIONS.md",
  ".ai/SECURITY_RULES.md"
)

function Test-IsStateFile {
  param([Parameter(Mandatory)][string]$RelativePath)
  return $stateFiles -contains ($RelativePath -replace '\\', '/')
}

# True only when the destination file must be left alone: it is a state file, it already exists,
# and its bytes differ from the scaffold this kit ships. SHA-256 over the raw bytes, so a file
# that differs only by line ending counts as diverged -- the conservative direction, and byte-for
# -byte identical to what `cmp -s` decides in install.sh.
function Test-ShouldPreserve {
  param(
    [Parameter(Mandatory)][string]$SourceFile,
    [Parameter(Mandatory)][string]$DestinationFile,
    [Parameter(Mandatory)][string]$RelativePath
  )
  if (-not (Test-IsStateFile -RelativePath $RelativePath)) { return $false }
  if (-not (Test-Path -LiteralPath $DestinationFile -PathType Leaf)) { return $false }
  $srcHash = (Get-FileHash -LiteralPath $SourceFile -Algorithm SHA256).Hash
  $dstHash = (Get-FileHash -LiteralPath $DestinationFile -Algorithm SHA256).Hash
  return ($srcHash -ne $dstHash)
}

# Directories that are never shipped to a consumer, at any depth inside an entry.
#
# 'node_modules' is a build artifact, not harness source. Vendoring it would push tens of
# megabytes of unscanned third-party code -- including platform-specific compiled binaries that
# are wrong on any other OS -- into every consumer project, where it stays invisible to their
# own dependency scanning because it never enters their lockfile. See OWASP LLM Top 10:2025,
# LLM03 Supply Chain, "Traditional Third-party Package Vulnerabilities" (mapped to A06:2021)
# and Prevention #2/#5/#9. Being listed in a .gitignore does NOT protect against this: the
# installer copies from the filesystem and never consults git.
$excludedDir = "node_modules"

# Enumerates the shippable files under a directory, skipping excluded trees. Every phase below
# -- collisions, payload listing, copy, count -- goes through this one function, so no phase can
# disagree with another about what ships.
#
# The segment test is done on the path split, not with a substring or -like match: a directory
# legitimately named e.g. 'my-node_modules-notes' must NOT be dropped, and only a full path
# segment equal to the excluded name counts.
function Get-PayloadFile {
  param([Parameter(Mandatory)][string]$Root)
  $queue = New-Object System.Collections.Generic.Queue[string]
  $queue.Enqueue($Root)
  while ($queue.Count -gt 0) {
    $current = $queue.Dequeue()
    foreach ($item in Get-ChildItem -LiteralPath $current -Force) {
      if ($item.PSIsContainer) {
        if ($item.Name -ne $excludedDir) {
          $queue.Enqueue($item.FullName)
        }
      } else {
        $item
      }
    }
  }
}

$entries = @(
  ".agents",
  ".ai",
  ".claude",
  ".cursor",
  ".opencode",
  "AGENTS.md",
  "CLAUDE.md",
  "opencode.json"
)

function Test-DestinationPathSafe {
  param(
    [Parameter(Mandatory)][string]$Root,
    [Parameter(Mandatory)][string]$RelativePath
  )
  $segments = $RelativePath.Split([char[]]@('\', '/'), [System.StringSplitOptions]::RemoveEmptyEntries)
  $cur = $Root
  for ($i = 0; $i -lt $segments.Count; $i += 1) {
    $seg = $segments[$i]
    if ($seg -eq '.' -or $seg -eq '..') {
      Write-Err "Refusing unsafe relative destination segment in '$RelativePath'."
      exit 1
    }
    $cur = Join-Path -Path $cur -ChildPath $seg
    if (-not (Test-Path -LiteralPath $cur)) {
      break
    }
    $item = Get-Item -LiteralPath $cur -Force -ErrorAction Stop
    if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
      Write-Err "Refusing to write through reparse point or link in destination: $cur"
      exit 1
    }
    $isLeaf = ($i -eq ($segments.Count - 1))
    if (-not $isLeaf -and -not $item.PSIsContainer) {
      Write-Err "Destination parent path is not a directory: $cur"
      exit 1
    }
    if ($isLeaf -and $item.PSIsContainer) {
      Write-Err "Destination file path is an existing directory: $cur"
      exit 1
    }
  }
}

# Phase 1 -- collision detection, destination-containment preflight, and preserved-state census.
#
# Both lists are built here, in one pass, so the dry run can promise exactly what the copy phase
# will do. A preserved file is reported separately from a collision: it exists at the
# destination, but unlike a collision it will NOT be overwritten whatever flags are passed.
$collisions = New-Object System.Collections.Generic.List[string]
$preserved = New-Object System.Collections.Generic.List[string]
foreach ($entry in $entries) {
  $sourcePath = Join-Path -Path $source -ChildPath $entry
  $targetPath = Join-Path -Path $target -ChildPath $entry
  if (-not (Test-Path -LiteralPath $sourcePath)) { continue }

  if (Test-Path -LiteralPath $sourcePath -PathType Container) {
    Get-PayloadFile -Root $sourcePath | ForEach-Object {
      $rel = $_.FullName.Substring($sourcePath.Length).TrimStart('\','/')
      $destFile = Join-Path -Path $targetPath -ChildPath $rel
      $entryRel = (Join-Path $entry $rel)
      Test-DestinationPathSafe -Root $target -RelativePath $entryRel
      if (Test-ShouldPreserve -SourceFile $_.FullName -DestinationFile $destFile -RelativePath $entryRel) {
        $preserved.Add($entryRel)
      } elseif (Test-Path -LiteralPath $destFile) {
        $collisions.Add($entryRel)
      }
    }
  } else {
    Test-DestinationPathSafe -Root $target -RelativePath $entry
    if (Test-ShouldPreserve -SourceFile $sourcePath -DestinationFile $targetPath -RelativePath $entry) {
      $preserved.Add($entry)
    } elseif (Test-Path -LiteralPath $targetPath) {
      $collisions.Add($entry)
    }
  }
}

# Payload enumeration. Without this a dry run against a clean destination prints nothing at
# all, because only collisions were ever listed -- so there was no way to see what would be
# copied. Printed for every entry, not just the new ones.
Write-Info "Payload:"
foreach ($entry in $entries) {
  $sourcePath = Join-Path -Path $source -ChildPath $entry
  if (-not (Test-Path -LiteralPath $sourcePath)) {
    Write-Host "  - $entry (missing from staging directory, skipped)"
  } elseif (Test-Path -LiteralPath $sourcePath -PathType Container) {
    $count = @(Get-PayloadFile -Root $sourcePath).Count
    Write-Host "  - $entry ($count file(s))"
  } else {
    Write-Host "  - $entry (1 file)"
  }
}

if ($preserved.Count -gt 0) {
  Write-Info "Preserved ($($preserved.Count) file(s) hold your content and will NOT be overwritten):"
  foreach ($p in $preserved) { Write-Host "  - $p" }
  Write-Info "The incoming scaffold for each is written beside it as <name>.incoming-$runTs to merge by hand."
}

function Test-IsJsonObject {
  param($Value)
  if ($null -eq $Value) { return $false }
  $base = $Value.PSObject.BaseObject
  return ($base -is [System.Management.Automation.PSCustomObject]) -or
         ($base -is [System.Collections.IDictionary])
}

function Get-HooksGroupState {
  param([Parameter(Mandatory)][string]$Path)
  try {
    $raw = Get-Content -LiteralPath $Path -Raw -ErrorAction Stop
  } catch {
    return 'unknown-unreadable'
  }
  # Reject non-object JSON roots before ConvertFrom-Json so PowerShell 7 cannot unwrap a
  # 1-element JSON array like `[{"enabled":false}]` into a bare object.
  $trimmed = $raw.TrimStart([char]0xFEFF).Trim()
  if (-not $trimmed.StartsWith('{')) { return 'unknown-shape' }
  try {
    $parsed = $raw | ConvertFrom-Json -ErrorAction Stop
  } catch {
    return 'unknown-shape'
  }
  if ($null -eq $parsed -or -not (Test-IsJsonObject -Value $parsed)) { return 'unknown-shape' }

  foreach ($group in $parsed.PSObject.Properties.Value) {
    if (-not (Test-IsJsonObject -Value $group)) { return 'enabled' }
    $enabledProp = $group.PSObject.Properties |
      Where-Object { [string]::Equals($_.Name, 'enabled', [System.StringComparison]::Ordinal) } |
      Select-Object -First 1
    $isExplicitlyOff = ($null -ne $enabledProp) -and
                       ($enabledProp.Value -is [bool]) -and (-not $enabledProp.Value)
    if (-not $isExplicitlyOff) { return 'enabled' }
  }
  return 'disabled'
}

# Active-protection guard. Evaluated before the collision exit so -DryRun without -Force still
# reports active hooks at the destination.
$destHooks = Join-Path -Path $target -ChildPath ".agents/hooks.json"
$destHooksState = 'disabled'
if (Test-Path -LiteralPath $destHooks) {
  if (Test-Path -LiteralPath $destHooks -PathType Leaf) {
    $destHooksState = Get-HooksGroupState -Path $destHooks
  } else {
    $destHooksState = 'unknown-unreadable'
  }
}

$stateReason = switch ($destHooksState) {
  'enabled'            { "it has at least one active hook group" }
  'unknown-unreadable' { "it could not be read as a regular file" }
  'unknown-shape'      { "it is not valid JSON, or its top level is not an object" }
  default              { "its contents could not be verified" }
}

if ($DryRun -and $destHooksState -ne 'disabled') {
  Write-Warn "Note: the destination .agents/hooks.json is not verifiably disabled - $stateReason."
  Write-Warn "A real run would stop and require an interactive confirmation before overwriting it."
}

if ($collisions.Count -gt 0) {
  Write-Warn "Collisions detected ($($collisions.Count) file(s) already exist at destination):"
  foreach ($c in $collisions) { Write-Host "  - $c" }
  if (-not $Force) {
    Write-Err "Refusing to overwrite. Re-run with -Force to overwrite, or move/remove the colliding files."
    exit 1
  }
  if (-not $Yes -and -not $DryRun) {
    $reply = Read-Host "Type 'overwrite' to confirm overwriting the $($collisions.Count) file(s) above"
    if ($reply -ne 'overwrite') {
      Write-Err "Aborted by user."
      exit 1
    }
  }
}

if ((-not $DryRun) -and $destHooksState -ne 'disabled') {
  Write-Warn "Refusing to treat the destination .agents/hooks.json as safe to overwrite: $stateReason."
  Write-Warn "Overwriting it could replace active protection with the shipped disabled defaults."
  if ([Console]::IsInputRedirected) {
    Write-Err "Refusing to downgrade active protection without an interactive confirmation."
    exit 1
  }
  $reply = Read-Host "Type 'overwrite-active-protection' to confirm"
  if ($reply -ne 'overwrite-active-protection') {
    Write-Err "Aborted: active protection left in place."
    exit 1
  }
}

if ($DryRun) {
  Write-Info "Dry run complete. No files written."
  exit 0
}

# Phase 2 -- copy.
$copied = 0
$actualPreserved = 0
foreach ($entry in $entries) {
  $sourcePath = Join-Path -Path $source -ChildPath $entry
  $targetPath = Join-Path -Path $target -ChildPath $entry
  if (-not (Test-Path -LiteralPath $sourcePath)) { continue }

  if (Test-Path -LiteralPath $sourcePath -PathType Container) {
    # Copied file by file rather than with a recursive Copy-Item, because a bulk recursive copy
    # cannot skip an excluded tree. Routing through Get-PayloadFile guarantees the copy ships
    # exactly what the payload listing above promised. Empty directories are not recreated,
    # which no shipped entry relies on.
    $prefix = $sourcePath.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    foreach ($file in Get-PayloadFile -Root $sourcePath) {
      $rel = $file.FullName.Substring($prefix.Length)
      $destFile = Join-Path -Path $targetPath -ChildPath $rel
      $destDir = Split-Path -Parent $destFile
      if (-not (Test-Path -LiteralPath $destDir)) {
        New-Item -ItemType Directory -Path $destDir -Force | Out-Null
      }
      if (Test-ShouldPreserve -SourceFile $file.FullName -DestinationFile $destFile -RelativePath (Join-Path $entry $rel)) {
        Save-SidecarIfNeeded -SourceFile $file.FullName -DestinationFile $destFile
        $actualPreserved += 1
        continue
      }
      Copy-Item -LiteralPath $file.FullName -Destination $destFile -Force
      $copied += 1
    }
  } else {
    # No current $stateFiles entry is a top-level file, so this guard never fires today. It is
    # here so that adding one later cannot silently bypass the preservation rule.
    if (Test-ShouldPreserve -SourceFile $sourcePath -DestinationFile $targetPath -RelativePath $entry) {
      Save-SidecarIfNeeded -SourceFile $sourcePath -DestinationFile $targetPath
      $actualPreserved += 1
    } else {
      Copy-Item -LiteralPath $sourcePath -Destination $targetPath -Force
      $copied += 1
    }
  }
}

Write-Info "Installed $copied file(s)."
if ($actualPreserved -gt 0) {
  Write-Info "Preserved $actualPreserved file(s) holding your content; their incoming scaffolds are beside them as *.incoming-$runTs (skipped if an identical sidecar already existed)."
  Write-Info "Action required: run 'node .ai/scripts/reconcile-state.mjs' in the destination to list what"
  Write-Info "                 the incoming scaffolds add, then /harness-reconcile to merge them."
}
Write-Info "Next: review .gitignore.harness-suggested in this staging dir and append to your project's .gitignore if desired."
Write-Info "Then run /harness-onboard (Claude Code) or paste .claude/commands/harness-onboard.md into OpenCode/Cursor."
exit 0
