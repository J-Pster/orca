# Fork-only: self-healing detached updater for Orca on Windows.
# Safe to trigger from an AI agent or terminal running INSIDE Orca:
#   pwsh -File I:\Repos\orca\fork\self-update.ps1
# Flags:
#   -Build           Run fork\update.ps1 -SkipPull -NoInstall first while Orca is still open.
#   -DelaySeconds N  Grace period before closing Orca so the caller finishes cleanly (default: 3).
#   -HealthSeconds N Seconds to verify the newly launched Orca stays alive before accepting (default: 12).
#   -KeepBackups N   Number of recent self-update backups to retain (default: 5).
#   -Worker          Internal flag used by the detached worker process.
param(
  [switch]$Build,
  [int]$DelaySeconds = 3,
  [int]$HealthSeconds = 12,
  [int]$KeepBackups = 5,
  [switch]$Worker
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$backupsRoot = Join-Path $env:APPDATA 'orca-backups'
$logPath = Join-Path $backupsRoot 'self-update.log'
$statusPath = Join-Path $backupsRoot 'last-self-update.json'
$lockPath = Join-Path $env:LOCALAPPDATA 'Temp\orca-self-update.lock'
$profileDir = Join-Path $env:APPDATA 'orca'
$installDir = Join-Path $env:LOCALAPPDATA 'Programs\orca'
$orcaExe = Join-Path $installDir 'Orca.exe'

function Write-Log([string]$Message) {
  New-Item -ItemType Directory -Force -Path $backupsRoot | Out-Null
  $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $Message"
  Add-Content -Path $logPath -Value $line -Encoding UTF8
}

function Write-Status([hashtable]$Payload) {
  New-Item -ItemType Directory -Force -Path $backupsRoot | Out-Null
  $Payload | ConvertTo-Json -Depth 5 | Set-Content -Path $statusPath -Encoding UTF8
}

function Find-Installer {
  $distDir = Join-Path $repo 'dist'
  if (-not (Test-Path -LiteralPath $distDir)) { return $null }
  return Get-ChildItem -Recurse -Filter 'orca-windows-setup.exe' $distDir |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
}

function Wait-OrcaStopped([int]$TimeoutSeconds) {
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if (-not (Get-Process -Name 'Orca' -ErrorAction SilentlyContinue)) { return $true }
    Start-Sleep -Milliseconds 400
  }
  return (-not (Get-Process -Name 'Orca' -ErrorAction SilentlyContinue))
}

function Stop-OrcaGracefully {
  $procs = Get-Process -Name 'Orca' -ErrorAction SilentlyContinue
  if (-not $procs) {
    Write-Log 'Orca is already closed.'
    return
  }
  Write-Log "Requesting graceful close on $($procs.Count) Orca process(es)..."
  foreach ($p in $procs) {
    try { [void]$p.CloseMainWindow() } catch {}
  }
  if (Wait-OrcaStopped -TimeoutSeconds 15) {
    Write-Log 'Orca exited gracefully.'
    return
  }
  $remaining = Get-Process -Name 'Orca' -ErrorAction SilentlyContinue
  if ($remaining) {
    Write-Log "Force-stopping $($remaining.Count) remaining Orca process(es)..."
    $remaining | Stop-Process -Force -ErrorAction SilentlyContinue
    if (-not (Wait-OrcaStopped -TimeoutSeconds 10)) {
      throw 'Timed out waiting for Orca processes to exit.'
    }
  }
  # Brief pause so Windows releases file handles on the install and profile folders.
  Start-Sleep -Seconds 2
}

function Invoke-Robocopy([string]$Source, [string]$Dest, [switch]$Mirror) {
  New-Item -ItemType Directory -Force -Path $Dest | Out-Null
  $mode = if ($Mirror) { '/MIR' } else { '/E' }
  robocopy $Source $Dest $mode /NFL /NDL /NJH /NJS /R:3 /W:1 | Out-Null
  if ($LASTEXITCODE -ge 8) {
    throw "robocopy failed ($LASTEXITCODE): $Source -> $Dest"
  }
}

function Test-OrcaHealthy([int]$Seconds) {
  if (-not (Test-Path -LiteralPath $orcaExe)) {
    Write-Log "Health check failed: $orcaExe missing."
    return $false
  }
  if (-not (Get-Process -Name 'Orca' -ErrorAction SilentlyContinue)) {
    Write-Log "Launching $orcaExe..."
    Start-Process -FilePath $orcaExe | Out-Null
  } else {
    Write-Log 'Orca was already launched by the installer.'
  }

  # Wait up to 8s for initial process to appear.
  $appearDeadline = (Get-Date).AddSeconds(8)
  while ((Get-Date) -lt $appearDeadline) {
    if (Get-Process -Name 'Orca' -ErrorAction SilentlyContinue) { break }
    Start-Sleep -Milliseconds 300
  }

  for ($i = 0; $i -lt $Seconds; $i++) {
    Start-Sleep -Seconds 1
    $alive = Get-Process -Name 'Orca' -ErrorAction SilentlyContinue
    if (-not $alive) {
      Write-Log "Health check failed: Orca exited prematurely at second $($i + 1)."
      return $false
    }
  }
  Write-Log "Health check passed: Orca stayed alive for ${Seconds}s."
  return $true
}

function Prune-OldBackups([int]$Keep) {
  if (-not (Test-Path -LiteralPath $backupsRoot)) { return }
  $old = Get-ChildItem -Directory $backupsRoot -Filter 'self-update-*' |
    Sort-Object Name -Descending |
    Select-Object -Skip $Keep
  foreach ($dir in $old) {
    Remove-Item -LiteralPath $dir.FullName -Recurse -Force -ErrorAction SilentlyContinue
  }
}

# --- LAUNCHER MODE ---
# Spawns the worker via WMI (Win32_Process.Create) so it runs under WmiPrvSE.exe,
# completely detached from Orca's ConPTY Job Object and process tree.
if (-not $Worker) {
  if ($Build) {
    Write-Host 'Building installer before detached self-update...'
    & pwsh -NoProfile -File (Join-Path $PSScriptRoot 'update.ps1') -SkipPull -NoInstall
    if ($LASTEXITCODE -ne 0) { throw "Build failed (exit $LASTEXITCODE)." }
  }

  $installer = Find-Installer
  if (-not $installer) {
    throw "Installer not found under $(Join-Path $repo 'dist'). Run with -Build or build first."
  }

  $pwshExe = (Get-Command pwsh -ErrorAction Stop).Source
  $scriptPath = $PSCommandPath
  $cmdLine = "`"$pwshExe`" -NoProfile -WindowStyle Hidden -File `"$scriptPath`" -Worker -DelaySeconds $DelaySeconds -HealthSeconds $HealthSeconds -KeepBackups $KeepBackups"

  $cimResult = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine = $cmdLine
    CurrentDirectory = $repo
  }
  if ($cimResult.ReturnValue -ne 0) {
    throw "Failed to spawn detached updater via WMI (ReturnValue=$($cimResult.ReturnValue))."
  }

  Write-Host "Detached self-updater started (PID=$($cimResult.ProcessId))."
  Write-Host "Orca will close in ${DelaySeconds}s, install $($installer.Name), verify health, and reopen."
  Write-Host "Log:    $logPath"
  Write-Host "Status: $statusPath"
  exit 0
}

# --- WORKER MODE ---
$startedAt = (Get-Date).ToString('o')
$backupDir = Join-Path $backupsRoot ("self-update-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
$profileBackup = Join-Path $backupDir 'profile'
$appBackup = Join-Path $backupDir 'app-prev'
$installer = Find-Installer

if (Test-Path -LiteralPath $lockPath) {
  Write-Log "Another self-update lock exists at $lockPath; aborting."
  exit 1
}

try {
  Set-Content -Path $lockPath -Value $PID -Encoding ASCII
  Write-Log "=== Self-update worker started (PID=$PID) ==="
  if (-not $installer) { throw 'Installer not found under dist\' }
  Write-Log "Installer: $($installer.FullName) ($($installer.Length) bytes)"

  if ($DelaySeconds -gt 0) {
    Write-Log "Waiting ${DelaySeconds}s grace period before closing Orca..."
    Start-Sleep -Seconds $DelaySeconds
  }

  Stop-OrcaGracefully

  # 1. Back up profile and previous installed app for automatic rollback.
  if (Test-Path -LiteralPath $profileDir) {
    Write-Log "Backing up profile to $profileBackup..."
    Invoke-Robocopy -Source $profileDir -Dest $profileBackup
  }
  if (Test-Path -LiteralPath $installDir) {
    Write-Log "Backing up previous app binary to $appBackup..."
    Invoke-Robocopy -Source $installDir -Dest $appBackup
  }

  # 2. Run silent NSIS installer with bounded timeout.
  Write-Log "Running silent installer: $($installer.FullName) /S"
  $proc = Start-Process -FilePath $installer.FullName -ArgumentList '/S' -PassThru
  if (-not $proc.WaitForExit(120000)) {
    try { $proc.Kill() } catch {}
    throw 'Installer timed out after 120s.'
  }
  if ($proc.ExitCode -ne 0) {
    throw "Installer exited with code $($proc.ExitCode)."
  }
  Write-Log 'Installer completed with exit code 0.'

  # 3. Verify the newly installed Orca boots and stays alive.
  if (-not (Test-OrcaHealthy -Seconds $HealthSeconds)) {
    throw "New Orca build failed health check (${HealthSeconds}s)."
  }

  $newVersion = (Get-Item $orcaExe).VersionInfo.ProductVersion
  Prune-OldBackups -Keep $KeepBackups
  Write-Status @{
    status = 'success'
    startedAt = $startedAt
    finishedAt = (Get-Date).ToString('o')
    installerPath = $installer.FullName
    backupDir = $backupDir
    installedVersion = $newVersion
    error = $null
  }
  Write-Log "=== Self-update succeeded (version=$newVersion) ==="
  exit 0
} catch {
  $errMsg = $_.Exception.Message
  Write-Log "ERROR: $errMsg"
  Write-Log 'Starting automatic rollback to previous app and profile...'
  $rollbackError = $null
  try {
    Stop-OrcaGracefully
    if (Test-Path -LiteralPath $appBackup) {
      Write-Log "Restoring app from $appBackup..."
      Invoke-Robocopy -Source $appBackup -Dest $installDir -Mirror
    }
    if (Test-Path -LiteralPath $profileBackup) {
      Write-Log "Restoring profile from $profileBackup..."
      Invoke-Robocopy -Source $profileBackup -Dest $profileDir -Mirror
    }
    if (Test-Path -LiteralPath $orcaExe) {
      Write-Log "Relaunching restored $orcaExe..."
      Start-Process -FilePath $orcaExe | Out-Null
    }
    Write-Log 'Rollback completed and previous Orca relaunched.'
  } catch {
    $rollbackError = $_.Exception.Message
    Write-Log "ROLLBACK ERROR: $rollbackError"
  }

  Write-Status @{
    status = if ($rollbackError) { 'failed' } else { 'rolled-back' }
    startedAt = $startedAt
    finishedAt = (Get-Date).ToString('o')
    installerPath = if ($installer) { $installer.FullName } else { $null }
    backupDir = $backupDir
    installedVersion = $null
    error = $errMsg
    rollbackError = $rollbackError
  }
  exit 1
} finally {
  Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
}
