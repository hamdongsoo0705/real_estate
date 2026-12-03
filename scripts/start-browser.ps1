$ErrorActionPreference = 'Stop'

$projectDir = Split-Path -Parent $PSScriptRoot
$profileDir = Join-Path $projectDir '.manual-chrome-profile'
$configPath = Join-Path $projectDir 'complexes.json'
$complex = Get-Content -Raw -Encoding UTF8 -LiteralPath $configPath | ConvertFrom-Json |
  Where-Object { $_.enabled -ne $false } |
  Select-Object -First 1

$chromeCandidates = @(
  (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
  (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'),
  (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe')
)
$chromePath = $chromeCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $chromePath) {
  throw 'Google Chrome을 찾지 못했습니다.'
}
if (-not $complex.pageUrl) {
  throw 'complexes.json에 활성 단지의 pageUrl이 없습니다.'
}

$argumentText = '--remote-debugging-port=9222 --user-data-dir="{0}" --no-first-run --no-default-browser-check "{1}"' -f `
  $profileDir, [string]$complex.pageUrl
Start-Process -FilePath $chromePath -ArgumentList $argumentText
Write-Host '수집용 Chrome을 열었습니다. 단지 매물이 보이면 이 창에서 npm.cmd run collect를 실행하세요.'
