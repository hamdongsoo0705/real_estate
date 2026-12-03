param([switch]$ValidateOnly)
$ErrorActionPreference = 'Stop'
$repository = 'hamdongsoo0705/real_estate'
$branch = 'main'
$projectDir = Split-Path -Parent $PSScriptRoot
$outputDir = Join-Path $projectDir 'output'
$manifestPath = Join-Path $outputDir 'report_manifest.json'
if (-not (Test-Path -LiteralPath $manifestPath)) { throw 'Report manifest is missing. Run npm.cmd run analyze first.' }
$manifest = Get-Content -Raw -Encoding UTF8 -LiteralPath $manifestPath | ConvertFrom-Json
$latest = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $outputDir 'latest.json') | ConvertFrom-Json
$daily = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $outputDir 'daily_analysis.json') | ConvertFrom-Json
if ($manifest.generatedAt -ne $latest.generatedAt -or $manifest.generatedAt -ne $daily.generatedAt) {
  throw 'Report manifest does not match listing and analysis collection times.'
}
if ($latest.failures.Count -gt 0 -or $manifest.status -eq 'FAILED') {
  throw 'Collection or analysis failed; upload cancelled.'
}
$kst = [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTimeOffset]::UtcNow, 'Korea Standard Time').ToString('yyyy-MM-dd')
$reportDate = [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTimeOffset]::Parse($manifest.generatedAt), 'Korea Standard Time').ToString('yyyy-MM-dd')
if ($reportDate -ne $kst -or $manifest.reportDateKst -ne $kst) { throw "Report is stale: $reportDate; today $kst" }
if (@($manifest.files.PSObject.Properties).Count -lt 8) { throw 'Report manifest has too few files.' }
foreach ($entry in $manifest.files.PSObject.Properties) {
  $filePath = Join-Path $outputDir $entry.Name
  if (-not (Test-Path -LiteralPath $filePath)) { throw "Report file missing: $($entry.Name)" }
  $hash = [System.Security.Cryptography.SHA256]::Create()
  try { $actual = [BitConverter]::ToString($hash.ComputeHash([System.IO.File]::ReadAllBytes($filePath))).Replace('-', '').ToLowerInvariant() }
  finally { $hash.Dispose() }
  if ($actual -ne $entry.Value) { throw "Report file changed after analysis: $($entry.Name)" }
}
foreach ($name in @('transaction_summary.json', 'kb_prices.json', 'complex_mapping.json')) {
  if ($manifest.files.PSObject.Properties.Name -contains $name) {
    $document = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $outputDir $name) | ConvertFrom-Json
    if ($document.reportDate -ne $reportDate) { throw "External report date mismatch: $name" }
    if ($name -eq 'transaction_summary.json' -and $document.analysisStatus -ne 'UNAVAILABLE' -and
      $document.listingCollectedAt -ne $latest.generatedAt) { throw 'Trade analysis uses a different listing snapshot.' }
  }
}
if ($ValidateOnly) { Write-Host "Validated report files for $reportDate."; return }

$ghCommand = Get-Command gh.exe -ErrorAction SilentlyContinue
$ghPath = if ($ghCommand) { $ghCommand.Source } else { 'C:\Program Files\GitHub CLI\gh.exe' }
if (-not (Test-Path -LiteralPath $ghPath)) { throw 'GitHub CLI (gh) is not installed.' }
& $ghPath auth status | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'GitHub CLI authentication is required. Run: gh auth login' }

function Invoke-GhJson([string]$method, [string]$endpoint, $body = $null) {
  $arguments = @('api', "repos/$repository/$endpoint", '--method', $method)
  if ($null -ne $body) {
    $json = $body | ConvertTo-Json -Depth 12 -Compress
    $response = $json | & $ghPath @arguments --input -
  } else { $response = & $ghPath @arguments }
  if ($LASTEXITCODE -ne 0) { throw "GitHub API $method $endpoint failed." }
  return ($response | ConvertFrom-Json)
}

function Get-GitBlobSha([byte[]]$bytes) {
  $header = [System.Text.Encoding]::UTF8.GetBytes("blob $($bytes.Length)`0")
  $gitObject = New-Object byte[] ($header.Length + $bytes.Length)
  [Array]::Copy($header, 0, $gitObject, 0, $header.Length)
  [Array]::Copy($bytes, 0, $gitObject, $header.Length, $bytes.Length)
  $sha1 = [System.Security.Cryptography.SHA1]::Create()
  try { return [BitConverter]::ToString($sha1.ComputeHash($gitObject)).Replace('-', '').ToLowerInvariant() }
  finally { $sha1.Dispose() }
}

$names = @('latest.json', 'latest.csv', 'candidates.json', 'complex_mapping.json',
  'transaction_summary.json', 'kb_prices.json', 'daily_analysis.json', 'daily_changes.json',
  'tenant_candidates.json', 'bargain_candidates.json', 'data_quality.json', 'daily_report.xlsx')
$names = @($names | Where-Object { $manifest.files.PSObject.Properties.Name -contains $_ })
$names += 'report_manifest.json'
$localFiles = @{}
foreach ($name in $names) {
  $bytes = [System.IO.File]::ReadAllBytes((Join-Path $outputDir $name))
  $localFiles["data/$name"] = @{ Bytes = $bytes; Sha = (Get-GitBlobSha $bytes) }
}

for ($attempt = 1; $attempt -le 3; $attempt++) {
  $head = Invoke-GhJson 'GET' "git/ref/heads/$branch"
  $baseCommitSha = $head.object.sha
  $baseCommit = Invoke-GhJson 'GET' "git/commits/$baseCommitSha"
  $baseTreeSha = $baseCommit.tree.sha
  $remoteTree = Invoke-GhJson 'GET' "git/trees/$baseTreeSha`?recursive=1"
  if ($remoteTree.truncated) { throw 'GitHub tree response was truncated; upload cancelled.' }
  $remoteShas = @{}
  foreach ($entry in $remoteTree.tree) { $remoteShas[$entry.path] = $entry.sha }
  $changedPaths = @($localFiles.Keys | Where-Object { $remoteShas[$_] -ne $localFiles[$_].Sha } | Sort-Object)
  if ($changedPaths.Count -eq 0) { Write-Host 'Unchanged: all validated report files.'; exit 0 }
  $elements = @()
  foreach ($repositoryPath in $changedPaths) {
    $blob = Invoke-GhJson 'POST' 'git/blobs' @{
      content = [Convert]::ToBase64String($localFiles[$repositoryPath].Bytes); encoding = 'base64' }
    if ($blob.sha -ne $localFiles[$repositoryPath].Sha) { throw "GitHub blob hash mismatch: $repositoryPath" }
    $elements += @{ path = $repositoryPath; mode = '100644'; type = 'blob'; sha = $blob.sha }
  }
  $newTree = Invoke-GhJson 'POST' 'git/trees' @{ base_tree = $baseTreeSha; tree = $elements }
  $commit = Invoke-GhJson 'POST' 'git/commits' @{
    message = "Update daily real-estate report $reportDate KST"
    tree = $newTree.sha; parents = @($baseCommitSha) }
  try {
    Invoke-GhJson 'PATCH' "git/refs/heads/$branch" @{ sha = $commit.sha; force = $false } | Out-Null
    Write-Host "Published $($changedPaths.Count) files atomically: $($commit.sha)"
    exit 0
  } catch {
    if ($attempt -eq 3) { throw }
    Start-Sleep -Seconds (2 * $attempt)
  }
}
