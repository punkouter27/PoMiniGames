#!/usr/bin/env pwsh
<#
.SYNOPSIS
  Optional OFFLINE-ONLY Azure Container Apps Jobs batch launcher for large RL / self-play sweeps.
  Scale-to-zero, keyless `az login`, Azure-first. Defaults to dry-run (`-Execute` required to submit).
  Live PoMiniGames runtime NEVER calls external AI services ($0 runtime API cost).
#>
param(
    [Parameter(Mandatory)][string]$JobName,
    [string]$ResourceGroup = 'rg-pominigames-ml',
    [string]$Image = 'ghcr.io/popunkouter/pominigames-ml-runner:latest',
    [int]$FromSeed = 1,
    [int]$ToSeed = 1000,
    [string]$Script = 'scripts/pomarblerace/winprob-train.mjs',
    [switch]$Execute
)

$ErrorActionPreference = 'Stop'
Write-Host "Azure Container Apps Job (offline batch, scale-to-zero):" -ForegroundColor Cyan
Write-Host "  Job:    $JobName ($ResourceGroup)"
Write-Host "  Seeds:  $FromSeed..$ToSeed"
Write-Host "  Script: $Script"
Write-Host "  Image:  $Image"

$cmd = @(
    'containerapp', 'job', 'start',
    '--name', $JobName,
    '--resource-group', $ResourceGroup,
    '--args', "node $Script collect $FromSeed $ToSeed"
)

if (-not $Execute) {
    Write-Host "`n[DRY RUN] Would execute: az $($cmd -join ' ')" -ForegroundColor Yellow
    Write-Host "Pass -Execute after confirming 'az login' and budget limits."
    exit 0
}

& az @cmd
if ($LASTEXITCODE -ne 0) { throw "az containerapp job start failed (exit $LASTEXITCODE)" }
