param(
  [ValidateSet('probe', 'sync')][string]$Action = 'probe',
  [ValidateSet('initial', 'daily', 'monthly', 'full', 'auto')][string]$Mode = 'initial',
  [int]$MaxPartitions = 0
)
$ErrorActionPreference = 'Stop'
$projectDir = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectDir
if (-not $env:MOLIT_API_KEY) {
  $env:MOLIT_API_KEY = [Environment]::GetEnvironmentVariable('MOLIT_API_KEY', 'User')
}
if (-not $env:MOLIT_API_KEY) {
  throw 'MOLIT_API_KEY user environment variable is missing.'
}
& node (Join-Path $projectDir 'src\molit\cli.js') $Action --mode $Mode --max-partitions $MaxPartitions
exit $LASTEXITCODE
