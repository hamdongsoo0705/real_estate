$ErrorActionPreference = 'Stop'
$projectDir = Split-Path -Parent $PSScriptRoot
$database = Join-Path $projectDir 'storage\molit.sqlite'
if (-not (Test-Path -LiteralPath $database)) { throw 'MoLIT database is missing.' }
$backupDir = Join-Path $projectDir 'storage\backups'
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
$date = [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTimeOffset]::UtcNow, 'Korea Standard Time').ToString('yyyyMMdd')
$destination = Join-Path $backupDir "molit-$date.zip"
Compress-Archive -LiteralPath $database -DestinationPath $destination -Force
$backups = @(Get-ChildItem -LiteralPath $backupDir -File -Filter 'molit-*.zip' | Sort-Object LastWriteTime -Descending)
foreach ($old in @($backups | Select-Object -Skip 7)) { Remove-Item -LiteralPath $old.FullName -Force }
Write-Host "Local database backup: $destination"
