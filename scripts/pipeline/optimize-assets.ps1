#!/usr/bin/env pwsh
<#
.SYNOPSIS
  Offline GLB asset optimizer: applies Meshopt geometry compression and KTX2 (ETC1S/UASTC)
  texture transcoding via @gltf-transform/cli to protect the Azure F1 331 MB/day egress budget.

.EXAMPLE
  pwsh scripts/assets/optimize-assets.ps1 -InputDir src/PoMiniGames.Client/wwwroot/models
#>
param(
    [Parameter(Mandatory = $true)]
    [string]$InputDir,
    [string]$OutputDir = '',
    [ValidateSet('etc1s', 'uastc')]
    [string]$TextureFormat = 'etc1s',
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path $InputDir)) {
    throw "Input directory not found: $InputDir"
}
if (-not $OutputDir) {
    $OutputDir = $InputDir
}
New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null

$npx = if (Get-Command npx.cmd -ErrorAction SilentlyContinue) { 'npx.cmd' } else { 'npx' }
$files = Get-ChildItem -Path $InputDir -Filter '*.glb' -File

if ($files.Count -eq 0) {
    Write-Host "No .glb files found in $InputDir" -ForegroundColor Yellow
    exit 0
}

foreach ($file in $files) {
    $outPath = Join-Path $OutputDir ($file.BaseName + '.opt.glb')
    $args = @(
        '--yes', '@gltf-transform/cli', 'optimize',
        $file.FullName, $outPath,
        '--compress', 'meshopt',
        '--texture-compress', 'ktx2',
        '--texture-size', '1024'
    )
    if ($TextureFormat -eq 'uastc') {
        $args += @('--ktx2-mode', 'uastc')
    }
    if ($DryRun) {
        Write-Host "[DryRun] $npx $($args -join ' ')" -ForegroundColor Cyan
    } else {
        Write-Host "Optimizing $($file.Name) -> $(Split-Path -Leaf $outPath)..." -ForegroundColor Green
        & $npx @args
        if ($LASTEXITCODE -ne 0) {
            throw "gltf-transform failed for $($file.Name) (exit $LASTEXITCODE)"
        }
    }
}
