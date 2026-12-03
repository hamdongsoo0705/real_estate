$ErrorActionPreference = 'Stop'

$currentIdentity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$currentPrincipal = New-Object System.Security.Principal.WindowsPrincipal($currentIdentity)
$isAdministrator = $currentPrincipal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdministrator) {
  $elevatedArguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}"' -f $PSCommandPath
  Start-Process powershell.exe -Verb RunAs -ArgumentList $elevatedArguments
  Write-Host '관리자 권한 확인 창에서 예를 눌러주세요.'
  exit 0
}

$taskName = 'Naver Real Estate Daily Collection'
$projectDir = Split-Path -Parent $PSScriptRoot
$dailyScript = Join-Path $PSScriptRoot 'daily-collect.ps1'
$powerShellPath = (Get-Command powershell.exe).Source
$argument = '-NoProfile -ExecutionPolicy Bypass -File "{0}"' -f $dailyScript

$action = New-ScheduledTaskAction -Execute $powerShellPath -Argument $argument -WorkingDirectory $projectDir
$trigger = New-ScheduledTaskTrigger -Daily -At '04:50'
$settings = New-ScheduledTaskSettingsSet `
  -WakeToRun `
  -StartWhenAvailable `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Hours 1)
$principal = New-ScheduledTaskPrincipal `
  -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) `
  -LogonType Interactive `
  -RunLevel Limited

$task = New-ScheduledTask -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
  -Description 'Collect and publish Naver real-estate listings daily before the 06:00 ChatGPT report.'
Register-ScheduledTask -TaskName $taskName -InputObject $task -Force | Out-Null

$registered = Get-ScheduledTask -TaskName $taskName
$info = Get-ScheduledTaskInfo -TaskName $taskName
Write-Host "Registered: $($registered.TaskName)"
Write-Host "State: $($registered.State)"
Write-Host "Next run: $($info.NextRunTime)"
