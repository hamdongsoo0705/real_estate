param([switch]$ValidateOnly)
$ErrorActionPreference = 'Stop'

$repository = 'hamdongsoo0705/real_estate'
$branch = 'main'
$projectDir = Split-Path -Parent $PSScriptRoot
$manifestPath = Join-Path $projectDir 'output\report_manifest.json'
if (-not (Test-Path -LiteralPath $manifestPath)) {
  throw 'Report manifest is missing. Run npm.cmd run analyze first.'
}
$manifest = Get-Content -Raw -Encoding UTF8 -LiteralPath $manifestPath | ConvertFrom-Json
$latest = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $projectDir 'output\latest.json') | ConvertFrom-Json
if ($manifest.generatedAt -ne $latest.generatedAt) {
  throw 'Report manifest does not match latest.json collection time.'
}
if ($latest.failures.Count -gt 0 -or $manifest.status -eq 'FAILED') {
  throw 'Collection or analysis is marked as failed; upload cancelled.'
}
$reportDate = [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTimeOffset]::Parse($manifest.generatedAt), 'Korea Standard Time').ToString('yyyy-MM-dd')
if ($reportDate -ne [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTimeOffset]::UtcNow, 'Korea Standard Time').ToString('yyyy-MM-dd')) {
  throw "Report is stale: $reportDate"
}
foreach ($item in $manifest.files.PSObject.Properties) {
  $filePath = Join-Path (Join-Path $projectDir 'output') $item.Name
  if (-not (Test-Path -LiteralPath $filePath)) { throw "Report file missing: $($item.Name)" }
  $sha256 = [System.Security.Cryptography.SHA256]::Create()
  try {
    $actualHash = [BitConverter]::ToString($sha256.ComputeHash([System.IO.File]::ReadAllBytes($filePath))).Replace('-', '').ToLowerInvariant()
  } finally {
    $sha256.Dispose()
  }
  if ($actualHash -ne $item.Value) { throw "Report file changed after analysis: $($item.Name)" }
}
if ($ValidateOnly) {
  Write-Host "Validated report files for $reportDate."
  return
}

$ghCommand = Get-Command gh.exe -ErrorAction SilentlyContinue
$ghPath = if ($ghCommand) { $ghCommand.Source } else { 'C:\Program Files\GitHub CLI\gh.exe' }
if (-not (Test-Path -LiteralPath $ghPath)) {
  throw 'GitHub CLI (gh) is not installed.'
}

& $ghPath auth status | Out-Null
if ($LASTEXITCODE -ne 0) {
  throw 'GitHub CLI authentication is required. Run: gh auth login'
}

function Publish-GitHubFile([string]$localPath, [string]$repositoryPath) {
  if (-not (Test-Path -LiteralPath $localPath)) {
    throw "Upload source file was not found: $localPath"
  }

  $bytes = [System.IO.File]::ReadAllBytes($localPath)
  $content = [Convert]::ToBase64String($bytes)
  $sha = $null
  $previousPreference = $ErrorActionPreference
  $ErrorActionPreference = 'SilentlyContinue'
  $existingSha = & $ghPath api "repos/$repository/contents/$repositoryPath`?ref=$branch" --jq '.sha' 2>$null
  $lookupExitCode = $LASTEXITCODE
  $ErrorActionPreference = $previousPreference
  if ($lookupExitCode -eq 0 -and $existingSha) {
    $sha = $existingSha.Trim()
  }

  $gitHeader = [System.Text.Encoding]::UTF8.GetBytes("blob $($bytes.Length)`0")
  $gitObject = New-Object byte[] ($gitHeader.Length + $bytes.Length)
  [Array]::Copy($gitHeader, 0, $gitObject, 0, $gitHeader.Length)
  [Array]::Copy($bytes, 0, $gitObject, $gitHeader.Length, $bytes.Length)
  $sha1 = [System.Security.Cryptography.SHA1]::Create()
  try {
    $localGitSha = [BitConverter]::ToString($sha1.ComputeHash($gitObject)).Replace('-', '').ToLowerInvariant()
  } finally {
    $sha1.Dispose()
  }
  if ($sha -eq $localGitSha) {
    Write-Host "Unchanged: $repositoryPath"
    return
  }

  $payload = @{
    message = "Update daily real-estate report $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') KST"
    content = $content
    branch = $branch
  }
  if ($sha) { $payload.sha = $sha }

  $json = $payload | ConvertTo-Json -Compress
  $json | & $ghPath api "repos/$repository/contents/$repositoryPath" --method PUT --input - | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "GitHub upload failed: $repositoryPath"
  }
  Write-Host "Published: $repositoryPath"
}

$filesToPublish = @('latest.json', 'latest.csv', 'candidates.json', 'daily_analysis.json',
  'daily_changes.json', 'tenant_candidates.json', 'bargain_candidates.json',
  'data_quality.json', 'daily_report.xlsx')
foreach ($name in $filesToPublish) {
  if ($manifest.files.PSObject.Properties.Name -contains $name) {
    Publish-GitHubFile (Join-Path $projectDir "output\$name") "data/$name"
  }
}
# The manifest is uploaded last. Readers can reject an incomplete upload by
# comparing its run timestamp with latest.json and daily_analysis.json.
Publish-GitHubFile $manifestPath 'data/report_manifest.json'
