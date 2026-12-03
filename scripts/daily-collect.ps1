$ErrorActionPreference = 'Stop'
$runStartedAt = Get-Date

$projectDir = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $projectDir 'output\logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$logPath = Join-Path $logDir "$(Get-Date -Format 'yyyy-MM-dd')-daily.log"

function Write-DailyLog([string]$message) {
  $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $message
  $line | Tee-Object -FilePath $logPath -Append
}

Set-Location -LiteralPath $projectDir
Write-DailyLog 'Daily collection started.'

$browserReady = $false
try {
  Invoke-RestMethod -Uri 'http://127.0.0.1:9222/json/version' -TimeoutSec 2 | Out-Null
  $browserReady = $true
} catch {
  Write-DailyLog 'Collector Chrome is not running; starting it.'
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'start-browser.ps1') |
    ForEach-Object { Write-DailyLog $_ }
}

if (-not $browserReady) {
  for ($attempt = 1; $attempt -le 30; $attempt++) {
    Start-Sleep -Seconds 2
    try {
      Invoke-RestMethod -Uri 'http://127.0.0.1:9222/json/version' -TimeoutSec 2 | Out-Null
      $browserReady = $true
      break
    } catch {
      # Keep waiting for Chrome for up to one minute.
    }
  }
}

if (-not $browserReady) {
  Write-DailyLog 'FAILED: Collector Chrome did not become ready.'
  exit 1
}

Write-DailyLog 'Collector Chrome is ready; collecting configured complexes.'
$previousErrorActionPreference = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
try {
  & npm.cmd run collect 2>&1 | ForEach-Object { Write-DailyLog ([string]$_) }
  $collectExitCode = $LASTEXITCODE
} finally {
  $ErrorActionPreference = $previousErrorActionPreference
}
if ($collectExitCode -ne 0) {
  Write-DailyLog "FAILED: Collector exited with code $collectExitCode."
  exit $collectExitCode
}

Write-DailyLog 'Daily collection completed successfully.'
Write-DailyLog 'Updating official apartment trades and KB price status.'
$previousErrorActionPreference = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
try {
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'run-molit.ps1') -Action sync -Mode auto 2>&1 |
    ForEach-Object { Write-DailyLog ([string]$_) }
  $molitExitCode = $LASTEXITCODE
} finally {
  $ErrorActionPreference = $previousErrorActionPreference
}
if ($molitExitCode -ne 0) {
  Write-DailyLog "WARNING: Official trade update failed with code $molitExitCode; previous data is preserved."
}
$previousErrorActionPreference = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
try {
  & npm.cmd run molit:merge 2>&1 | ForEach-Object { Write-DailyLog ([string]$_) }
  $mappingReviewExitCode = $LASTEXITCODE
  if ($mappingReviewExitCode -eq 0) {
    & npm.cmd run molit:import 2>&1 | ForEach-Object { Write-DailyLog ([string]$_) }
    $mappingImportExitCode = $LASTEXITCODE
  } else { $mappingImportExitCode = $mappingReviewExitCode }
  if ($mappingImportExitCode -eq 0) {
    & npm.cmd run kb:template 2>&1 | ForEach-Object { Write-DailyLog ([string]$_) }
    $kbTemplateExitCode = $LASTEXITCODE
  } else { $kbTemplateExitCode = $mappingImportExitCode }
  & npm.cmd run molit:stats 2>&1 | ForEach-Object { Write-DailyLog ([string]$_) }
  $molitStatsExitCode = $LASTEXITCODE
  & npm.cmd run kb:report 2>&1 | ForEach-Object { Write-DailyLog ([string]$_) }
  $kbReportExitCode = $LASTEXITCODE
} finally {
  $ErrorActionPreference = $previousErrorActionPreference
}
if ($mappingImportExitCode -ne 0) { Write-DailyLog "WARNING: Area mapping review/import failed with code $mappingImportExitCode." }
if ($kbTemplateExitCode -ne 0) { Write-DailyLog "WARNING: KB input template update failed with code $kbTemplateExitCode." }
if ($molitStatsExitCode -ne 0) { Write-DailyLog "WARNING: Trade analysis failed with code $molitStatsExitCode." }
if ($kbReportExitCode -ne 0) { Write-DailyLog "WARNING: KB price status failed with code $kbReportExitCode." }
Write-DailyLog 'Analyzing listings and validating report files.'
$previousErrorActionPreference = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
try {
  & npm.cmd run analyze 2>&1 | ForEach-Object { Write-DailyLog ([string]$_) }
  $analyzeExitCode = $LASTEXITCODE
} finally {
  $ErrorActionPreference = $previousErrorActionPreference
}
if ($analyzeExitCode -ne 0) {
  Write-DailyLog "FAILED: Analysis exited with code $analyzeExitCode; GitHub upload skipped."
  exit $analyzeExitCode
}

Write-DailyLog 'Publishing the report data to GitHub.'
$previousErrorActionPreference = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
try {
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'publish-github.ps1') 2>&1 |
    ForEach-Object { Write-DailyLog ([string]$_) }
  $publishExitCode = $LASTEXITCODE
} finally {
  $ErrorActionPreference = $previousErrorActionPreference
}
if ($publishExitCode -ne 0) {
  Write-DailyLog "FAILED: GitHub publishing exited with code $publishExitCode."
  exit $publishExitCode
}

Write-DailyLog 'GitHub publishing completed successfully.'
try {
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'backup-storage.ps1') 2>&1 |
    ForEach-Object { Write-DailyLog ([string]$_) }
  if ($LASTEXITCODE -ne 0) { Write-DailyLog "WARNING: Local database backup exited with code $LASTEXITCODE." }
} catch {
  Write-DailyLog "WARNING: Local database backup failed: $($_.Exception.Message)"
}

$scheduledWindow = ($runStartedAt.Hour -eq 4) -or
  ($runStartedAt.Hour -eq 5 -and $runStartedAt.Minute -le 30)
if ($scheduledWindow) {
  # The helper waits for this scheduled task to exit before requesting sleep.
  # Otherwise the sleeping task can still be running at tomorrow's trigger.
  $sleepScript = Join-Path $PSScriptRoot 'sleep-after-publish.ps1'
  $sleepArguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}"' -f $sleepScript
  try {
    Start-Process -FilePath (Get-Command powershell.exe).Source -ArgumentList $sleepArguments -WindowStyle Hidden
    Write-DailyLog 'Post-publish sleep check started; scheduled collection can now exit.'
  } catch {
    Write-DailyLog "WARNING: Could not start post-publish sleep check: $($_.Exception.Message)"
  }
} else {
  Write-DailyLog 'Automatic sleep skipped because this was not the scheduled early-morning run.'
}

exit 0
