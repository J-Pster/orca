# Fork-only: pull upstream Orca into this fork, rebuild the Windows installer and install it over the
# current Orca (same app id, same profile). Run from any folder: pwsh -File I:\Repos\orca\fork\update.ps1
# Flags: -SkipPull (rebuild the current checkout), -NoInstall (build only), -NoRelease (skip tag/push/GitHub Release).
param([switch]$SkipPull, [switch]$NoInstall, [switch]$NoRelease)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

$node24 = Get-ChildItem -Directory (Join-Path $env:NVM_HOME 'v24.*') | Sort-Object Name -Descending | Select-Object -First 1
if (-not $node24) { throw "Node 24 not found under $env:NVM_HOME. Run: nvm install 24" }
$env:PATH = "$($node24.FullName);$env:PATH"

# The native journal lock is built with cl.exe, which must be on PATH (MSVC developer environment).
if (-not (Get-Command cl.exe -ErrorAction SilentlyContinue)) {
  $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
  $vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
  if (-not $vs) { throw 'Visual Studio C++ build tools not found (vswhere).' }
  $vcvars = Join-Path $vs 'VC\Auxiliary\Build\vcvars64.bat'
  cmd /c "`"$vcvars`" >nul && set" | ForEach-Object {
    if ($_ -match '^([^=]+)=(.*)$') { Set-Item -Path "env:$($Matches[1])" -Value $Matches[2] }
  }
  if (-not (Get-Command cl.exe -ErrorAction SilentlyContinue)) { throw 'cl.exe still not on PATH after vcvars64.bat' }
}

if (-not $SkipPull) {
  # Daily builds come from pster-main (see fork\README.md); feature branches never pull here.
  if ((git branch --show-current) -ne 'pster-main') { throw 'Check out pster-main first: daily builds come from it.' }
  if ((git status --porcelain) -ne $null) { throw 'The checkout has uncommitted changes. Commit or stash them first.' }
  if ((git rev-parse --is-shallow-repository) -eq 'true') { git fetch --unshallow upstream; if ($LASTEXITCODE) { throw 'unshallow failed' } }
  git fetch upstream main --tags; if ($LASTEXITCODE) { throw 'fetch upstream failed' }
  # Local main mirrors upstream/main: the base of every PR branch.
  git branch -f main upstream/main; if ($LASTEXITCODE) { throw 'Could not move main to upstream/main' }
  # Merge, not rebase: pster-main stays fast-forward on origin, so a plain push works.
  git merge --no-edit upstream/main; if ($LASTEXITCODE) { throw 'Merge conflict: resolve it, commit, then run again with -SkipPull.' }
}

pnpm install --frozen-lockfile; if ($LASTEXITCODE) { throw 'pnpm install failed' }
pnpm -C mobile install --frozen-lockfile; if ($LASTEXITCODE) { throw 'mobile install failed' }

# Version: next patch after the newest upstream release tag, marked as a fork build (sorts above it).
# ls-remote works on a shallow clone, which has no local tags.
$tags = git ls-remote --tags --refs upstream 'v*'; if ($LASTEXITCODE) { throw 'Could not list upstream tags' }
$latest = $tags | ForEach-Object { ($_ -split 'refs/tags/')[1] } | Where-Object { $_ -match '^v\d+\.\d+\.\d+$' } |
  Sort-Object { [version]($_.TrimStart('v')) } | Select-Object -Last 1
if (-not $latest) { throw 'No upstream release tag found' }
$v = [version]($latest.TrimStart('v'))
$env:ORCA_LOCAL_BUILD_VERSION = "$($v.Major).$($v.Minor).$($v.Build + 1)-fork.$(Get-Date -Format 'yyyyMMddHHmm')"
Write-Host "Building Orca $env:ORCA_LOCAL_BUILD_VERSION"
pnpm build:win; if ($LASTEXITCODE) { throw 'build:win failed' }

$installer = Get-ChildItem -Recurse -Filter 'orca-windows-setup.exe' (Join-Path $repo 'dist') | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $installer) { throw 'Installer not found under dist\' }

if (-not $NoInstall) {
  while (Get-Process -Name 'Orca' -ErrorAction SilentlyContinue) {
    Read-Host 'Close Orca (all windows), then press Enter'
  }
  $profileDir = Join-Path $env:APPDATA 'orca'
  $backup = Join-Path $env:APPDATA ("orca-backups\" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
  robocopy $profileDir $backup /E /NFL /NDL /NJH /NJS /R:1 /W:1 | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Profile backup failed (robocopy $LASTEXITCODE)" }
  Write-Host "Profile backed up to $backup"

  Start-Process -FilePath $installer.FullName -Wait
  Write-Host "Installed Orca $env:ORCA_LOCAL_BUILD_VERSION."
}

if (-not $NoRelease) {
  if ((git branch --show-current) -ne 'pster-main') { throw 'Check out pster-main to publish a release, or pass -NoRelease.' }
  if ((git status --porcelain) -ne $null) { throw 'The checkout has uncommitted changes. Commit/stash first or pass -NoRelease.' }
  $tag = "v$env:ORCA_LOCAL_BUILD_VERSION"
  git tag -a $tag -m "Orca $env:ORCA_LOCAL_BUILD_VERSION"; if ($LASTEXITCODE) { throw 'git tag failed' }
  git push origin pster-main; if ($LASTEXITCODE) { throw 'git push pster-main failed' }
  if (-not $SkipPull) { git push origin main }
  git push origin $tag; if ($LASTEXITCODE) { throw 'git push tag failed' }
  $originUrl = (git remote get-url origin).Trim()
  $originRepo = ($originUrl -replace '^(https://github\.com/|git@github\.com:)', '' -replace '\.git$', '')
  $assets = @($installer.FullName)
  $latestYml = Join-Path $repo 'dist\latest.yml'
  if (Test-Path $latestYml) { $assets += $latestYml }
  gh release create $tag @assets --repo $originRepo --title "Orca $env:ORCA_LOCAL_BUILD_VERSION" --generate-notes
  if ($LASTEXITCODE) { throw 'gh release create failed' }
  Write-Host "Published $tag to https://github.com/$originRepo/releases/tag/$tag"
} else {
  Write-Host "Built Orca $env:ORCA_LOCAL_BUILD_VERSION (-NoRelease: skipped tag/push/GitHub Release)."
}
