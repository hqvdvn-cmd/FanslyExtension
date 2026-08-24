$ErrorActionPreference = 'Stop'

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$manifestPath = Join-Path $repoRoot 'manifest.json'
$manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
$safeName = ($manifest.name.ToLowerInvariant() -replace '[^a-z0-9]+', '-').Trim('-')
$releaseRoot = Join-Path $repoRoot 'releases'
$stagingRoot = Join-Path $releaseRoot "$safeName-$($manifest.version)"
$zipPath = Join-Path $releaseRoot "$safeName-$($manifest.version).zip"

$files = @(
  'manifest.json',
  'popup.html',
  'popup.css',
  'popup.js',
  'background.js',
  'fanslyAutomation.js',
  'fanslyContent.js',
  'scheduler.js',
  'snippetStore.js',
  'extensionLogger.js',
  'pic/1.jpg',
  'pic/2.jpg',
  'pic/papka.png',
  'pic/1-16.png',
  'pic/1-32.png',
  'pic/1-48.png',
  'pic/1-128.png',
  'pic/2-16.png',
  'pic/2-32.png',
  'pic/2-48.png',
  'pic/2-128.png'
)

if (Test-Path -LiteralPath $stagingRoot) {
  Remove-Item -LiteralPath $stagingRoot -Recurse -Force
}
if (Test-Path -LiteralPath $zipPath) {
  Remove-Item -LiteralPath $zipPath -Force
}

New-Item -ItemType Directory -Path $stagingRoot | Out-Null

foreach ($relativePath in $files) {
  $source = Join-Path $repoRoot $relativePath
  if (-not (Test-Path -LiteralPath $source)) {
    throw "Release file missing: $relativePath"
  }

  $destination = Join-Path $stagingRoot $relativePath
  $destinationDirectory = Split-Path -Parent $destination
  New-Item -ItemType Directory -Path $destinationDirectory -Force | Out-Null
  Copy-Item -LiteralPath $source -Destination $destination
}

Compress-Archive -Path (Join-Path $stagingRoot '*') -DestinationPath $zipPath -CompressionLevel Optimal
Remove-Item -LiteralPath $stagingRoot -Recurse -Force

Write-Host "Created $zipPath"
