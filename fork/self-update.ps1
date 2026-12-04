# Fork-only: self-healing detached updater for Orca on Windows.
# Safe to trigger from an AI agent or terminal running INSIDE Orca:
#   pwsh -NoProfile -File I:\Repos\orca\fork\self-update.ps1
# Flags:
#   -Build           Run fork\update.ps1 -SkipPull -NoInstall first while Orca is still open.
#   -DelaySeconds N  Grace period before closing Orca so the caller finishes cleanly (default: 3).
#   -HealthSeconds N Seconds to verify the newly launched Orca stays alive before accepting (default: 12).
#   -KeepBackups N   Number of recent self-update backups to retain (default: 5).
#   -Worker          Internal flag used by the detached worker process.
#   -TaskName        Internal scheduled task name to clean up when the worker exits.
param(
  [switch]$Build,
  [int]$DelaySeconds = 3,
  [int]$HealthSeconds = 12,
  [int]$KeepBackups = 5,
  [switch]$Worker,
  [string]$TaskName = ''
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

function Test-LockActive {
  if (-not (Test-Path -LiteralPath $lockPath)) { return $false }
  $rawPid = (Get-Content -LiteralPath $lockPath -Raw -ErrorAction SilentlyContinue)
  $parsedPid = 0
  if ($rawPid -and [int]::TryParse($rawPid.Trim(), [ref]$parsedPid) -and $parsedPid -gt 0) {
    if (Get-Process -Id $parsedPid -ErrorAction SilentlyContinue) {
      return $true
    }
  }
  Write-Log "Removing stale self-update lock (PID=$rawPid)."
  Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
  return $false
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
    Start-Process -FilePath $orcaExe -WorkingDirectory $installDir | Out-Null
  } else {
    Write-Log 'Orca was already launched by the installer.'
  }

  $appearDeadline = (Get-Date).AddSeconds(10)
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
# Uses a one-shot interactive Scheduled Task so the worker runs in the user's real desktop
# session (can close/reopen Orca visibly) AND completely outside Orca's ConPTY Job Object.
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
  $taskId = 'OrcaSelfUpdate-' + (Get-Date -Format 'yyyyMMddHHmmss')
  $argString = "-NoProfile -WindowStyle Hidden -File `"$scriptPath`" -Worker -TaskName `"$taskId`" -DelaySeconds $DelaySeconds -HealthSeconds $HealthSeconds -KeepBackups $KeepBackups"

  $action = New-ScheduledTaskAction -Execute $pwshExe -Argument $argString -WorkingDirectory $repo
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
  Register-ScheduledTask -TaskName $taskId -Action $action -Principal $principal -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskName $taskId

  Write-Host "Detached interactive self-updater started (Task=$taskId)."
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

if (Test-LockActive) {
  Write-Log "Another active self-update lock exists at $lockPath; aborting."
  exit 1
}

try {
  Set-Content -Path $lockPath -Value $PID -Encoding ASCII
  Write-Log "=== Self-update worker started (PID=$PID, session=$((Get-Process -Id $PID).SessionId)) ==="
  if (-not $installer) { throw 'Installer not found under dist\' }
  Write-Log "Installer: $($installer.FullName) ($($installer.Length) bytes)"

  if ($DelaySeconds -gt 0) {
    Write-Log "Waiting ${DelaySeconds}s grace period before closing Orca..."
    Start-Sleep -Seconds $DelaySeconds
  }

  Stop-OrcaGracefully

  if (Test-Path -LiteralPath $profileDir) {
    Write-Log "Backing up profile to $profileBackup..."
    Invoke-Robocopy -Source $profileDir -Dest $profileBackup
  }
  if (Test-Path -LiteralPath $installDir) {
    Write-Log "Backing up previous app binary to $appBackup..."
    Invoke-Robocopy -Source $installDir -Dest $appBackup
  }

  Write-Log "Running silent installer: $($installer.FullName) /S --force-run"
  $proc = Start-Process -FilePath $installer.FullName -ArgumentList '/S', '--force-run' -PassThru
  if (-not $proc.WaitForExit(120000)) {
    try { $proc.Kill() } catch {}
    throw 'Installer timed out after 120s.'
  }
  if ($proc.ExitCode -ne 0) {
    throw "Installer exited with code $($proc.ExitCode)."
  }
  Write-Log 'Installer completed with exit code 0.'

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
      Start-Process -FilePath $orcaExe -WorkingDirectory $installDir | Out-Null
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
  if ($TaskName) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  }
}
