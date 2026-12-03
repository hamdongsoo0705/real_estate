$ErrorActionPreference = 'Stop'

$projectDir = Split-Path -Parent $PSScriptRoot
$logPath = Join-Path $projectDir ('output\logs\{0}-daily.log' -f (Get-Date -Format 'yyyy-MM-dd'))

function Write-SleepLog([string]$message) {
  $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $message
  $line | Out-File -LiteralPath $logPath -Encoding utf8 -Append
}

try {
  # Give the parent scheduled task time to finish before suspending the PC.
  Start-Sleep -Seconds 15

  Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class CollectorPowerControl {
  [StructLayout(LayoutKind.Sequential)]
  private struct LASTINPUTINFO {
    public uint cbSize;
    public uint dwTime;
  }
  [DllImport("user32.dll")]
  private static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
  [DllImport("powrprof.dll", SetLastError = true)]
  private static extern bool SetSuspendState(bool hibernate, bool forceCritical, bool disableWakeEvent);
  public static uint IdleSeconds() {
    var info = new LASTINPUTINFO();
    info.cbSize = (uint)Marshal.SizeOf(info);
    if (!GetLastInputInfo(ref info)) return 0;
    return ((uint)Environment.TickCount - info.dwTime) / 1000;
  }
  public static bool Sleep() {
    return SetSuspendState(false, false, false);
  }
}
'@

  $idleSeconds = [CollectorPowerControl]::IdleSeconds()
  for ($retry = 1; $idleSeconds -lt 300 -and $retry -le 3; $retry++) {
    Write-SleepLog "PC recently used ($idleSeconds idle seconds); retrying sleep check in 5 minutes ($retry/3)."
    Start-Sleep -Seconds 300
    $idleSeconds = [CollectorPowerControl]::IdleSeconds()
  }
  if ($idleSeconds -lt 300) {
    Write-SleepLog "Sleep skipped after 3 retries because the PC was used within the last 5 minutes ($idleSeconds idle seconds)."
    exit 0
  }

  Write-SleepLog "GitHub upload is complete and the PC has been idle for $idleSeconds seconds; requesting sleep."
  if (-not [CollectorPowerControl]::Sleep()) {
    Write-SleepLog 'FAILED: Windows rejected the sleep request.'
    exit 1
  }
} catch {
  Write-SleepLog "FAILED: Post-publish sleep check: $($_.Exception.Message)"
  exit 1
}

exit 0
