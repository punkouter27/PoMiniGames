#!/usr/bin/env pwsh
<#
.SYNOPSIS
  The one local verification script for PoMiniGames (replaces test-all.ps1, ci-checks.ps1 and smoke-local.ps1).

.DESCRIPTION
  Default (quick): free the host lock on port 5080, format check, Release build (warnings are errors),
  Unit, Integration, CSS lint, JS lint. Integration skips itself (DockerFact) when Docker is not running.

  -Full adds: Bicep compile, WASM trim audit (35 MB _framework budget), E2E API (starts the compose Azurite;
  skipped with a reason without Docker) and E2E UI on the trimmed Release publish (scripts/run-e2eui.ps1; it
  skips itself without Docker or Playwright Chromium). About 40 minutes.

  -Smoke runs only the HTTP smoke probes against an app already running on -BaseUrl (default
  http://localhost:5080), e.g. after `dotnet run --project src/PoMiniGames.Api --launch-profile http`.

  Exit code is non-zero when any step fails; every step runs and the summary lists them all.

.EXAMPLE
  pwsh scripts/verify.ps1
  pwsh scripts/verify.ps1 -Full
  pwsh scripts/verify.ps1 -Full -E2EUIFilter "FullyQualifiedName~LinkAudit"
  pwsh scripts/verify.ps1 -Smoke
#>
param(
    [switch]$Full,
    [switch]$Smoke,
    [string]$BaseUrl = 'http://localhost:5080',
    [string]$E2EUIFilter = ''
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$slnx = Join-Path $root 'PoMiniGames.slnx'
$results = [System.Collections.Generic.List[object]]::new()

function Invoke-Step([string]$Name, [scriptblock]$Command) {
    Write-Host "`n=== $Name ===" -ForegroundColor Cyan
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $status = 'OK'
    try {
        $global:LASTEXITCODE = 0
        $script:skip = $null
        & $Command | Out-Host
        if ($script:skip) { $status = "SKIP ($script:skip)" }
        elseif ($LASTEXITCODE -ne 0) { $status = "FAIL (exit $LASTEXITCODE)" }
    } catch {
        $status = "FAIL ($($_.Exception.Message))"
    }
    $color = if ($status -eq 'OK') { 'Green' } elseif ($status.StartsWith('SKIP')) { 'Yellow' } else { 'Red' }
    Write-Host "  [$status] $Name" -ForegroundColor $color
    $results.Add([pscustomobject]@{ Step = $Name; Result = $status; Seconds = [math]::Round($sw.Elapsed.TotalSeconds) })
}

function Test-Docker {
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { return $false }
    docker info *> $null
    return $LASTEXITCODE -eq 0
}

function Write-Summary {
    Write-Host "`n=== Summary ===" -ForegroundColor Cyan
    $results | Format-Table -AutoSize | Out-String | Write-Host
    $failed = @($results | Where-Object { $_.Result.StartsWith('FAIL') })
    if ($failed.Count -gt 0) { Write-Host "$($failed.Count) step(s) failed." -ForegroundColor Red; exit 1 }
    Write-Host 'All steps passed (skips listed above).' -ForegroundColor Green
    exit 0
}

# ── -Smoke: HTTP probes against a running app ─────────────────────────────────
if ($Smoke) {
    function Test-Endpoint([string]$Path, [int]$Expected = 200) {
        Invoke-Step "GET $Path -> $Expected" {
            $resp = Invoke-WebRequest -Uri "$BaseUrl$Path" -UseBasicParsing -TimeoutSec 10 -SkipHttpErrorCheck
            if ($resp.StatusCode -ne $Expected) { throw "got $($resp.StatusCode)" }
        }
    }
    Write-Host "Smoke test against $BaseUrl" -ForegroundColor Cyan
    Test-Endpoint '/health'
    Test-Endpoint '/health/live'
    # /api/diag is the JSON behind the Blazor /diag page; a bare /diag returns the WASM shell.
    Test-Endpoint '/api/diag'
    # OpenAPI is mapped for Development and Test only.
    Test-Endpoint '/openapi/v1.json'
    Test-Endpoint '/api/auth/antiforgery-token'
    Test-Endpoint '/api/leaderboards'
    Test-Endpoint '/_framework/blazor.webassembly.js'
    # An unmapped /api/* path must 404 rather than fall through to the SPA shell.
    Test-Endpoint '/api/definitely-not-a-route' 404
    Write-Summary
}

# ── Preflight: free the host lock (a running host locks the build output) ────
# Only the process on port 5080 and the PoMiniGames host; never unrelated dotnet processes.
Write-Host '=== Freeing the host lock (port 5080) ===' -ForegroundColor Cyan
try {
    Get-NetTCPConnection -LocalPort 5080 -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
        Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue
        Write-Host "  stopped process $($_.OwningProcess) on port 5080"
    }
} catch { Write-Host "  port check skipped: $($_.Exception.Message)" -ForegroundColor Yellow }
Get-Process -Name 'PoMiniGames.Api', 'PoMiniGames' -ErrorAction SilentlyContinue | ForEach-Object {
    Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
    Write-Host "  stopped host process $($_.Name) ($($_.Id))"
}

# ── Quick tier (always) ───────────────────────────────────────────────────────
Invoke-Step 'Format' { dotnet format $slnx --verify-no-changes --verbosity minimal }
Invoke-Step 'Build (Release, warnings are errors)' { dotnet build $slnx -c Release --nologo -v minimal }
Invoke-Step 'Unit tests' { dotnet test tests/PoMiniGames.Unit -c Release --no-build --nologo }
# Without Docker every Integration test skips with one reason (DockerFact).
Invoke-Step 'Integration tests' { dotnet test tests/PoMiniGames.Integration -c Release --no-build --nologo }
Invoke-Step 'CSS lint' { & (Join-Path $PSScriptRoot 'ci/css-lint.ps1') }
# A stale identifier in an engine throws on every frame and no test sees it; ESLint with correctness rules only.
Invoke-Step 'JS lint' {
    $npm = if (Get-Command npm.cmd -ErrorAction SilentlyContinue) { 'npm.cmd' } else { 'npm' }
    & $npm ci --prefix scripts/ci/js-lint --no-audit --no-fund
    if ($LASTEXITCODE -eq 0) { & $npm run lint --prefix scripts/ci/js-lint }
}
Invoke-Step 'JS unit & audit tests' {
    $jsTests = Get-ChildItem -Path (Join-Path $PSScriptRoot 'ci/js-tests') -Filter '*.test.mjs' -File | Select-Object -ExpandProperty FullName
    if ($jsTests.Count -gt 0) { node --test @jsTests }
}

# ── Full tier ─────────────────────────────────────────────────────────────────
if ($Full) {
    Invoke-Step 'Bicep compile' {
        if (-not (Get-Command az -ErrorAction SilentlyContinue)) { $script:skip = 'Azure CLI not installed'; return }
        az bicep build --file infra/main.bicep --stdout > $null
        if ($LASTEXITCODE -eq 0) { az bicep build-params --file infra/main.bicepparam --stdout > $null }
    }

    Invoke-Step 'WASM trim audit (_framework <= 35 MB)' {
        $trimOut = Join-Path ([IO.Path]::GetTempPath()) "pominigames-trim-$([guid]::NewGuid().ToString('N'))"
        try {
            dotnet publish src/PoMiniGames.Client/PoMiniGames.Client.csproj -c Release --no-build `
                -p:PublishTrimmed=true -p:TrimMode=partial -o $trimOut --no-restore --nologo -v q
            if ($LASTEXITCODE -ne 0) { return }
            $framework = Join-Path $trimOut 'wwwroot/_framework'
            if (-not (Test-Path $framework)) { throw "trimmed framework output not found: $framework" }
            $mb = [Math]::Ceiling((Get-ChildItem $framework -File -Recurse | Measure-Object Length -Sum).Sum / 1MB)
            Write-Host "  trimmed _framework: $mb MB (budget 35 MB; scripts/dev/bundle-report.ps1 has the breakdown)"
            if ($mb -gt 35) { throw "_framework $mb MB exceeds the 35 MB budget" }
        } finally {
            if (Test-Path $trimOut) { Remove-Item -LiteralPath $trimOut -Recurse -Force }
        }
    }

    Invoke-Step 'E2E API tests' {
        if (-not (Test-Docker)) { $script:skip = 'Docker is not running; E2E API needs the compose Azurite'; return }
        docker compose -f (Join-Path $root 'docker-compose.yml') up -d azurite | Out-Null
        dotnet test tests/PoMiniGames.E2EAPI -c Release --no-build --nologo
    }

    # run-e2eui.ps1 publishes the trimmed Release build and runs the tier against it; the tier skips
    # itself with one reason when Docker or Playwright Chromium is missing.
    Invoke-Step 'E2E UI tests (trimmed Release publish)' {
        $runner = Join-Path $PSScriptRoot 'run-e2eui.ps1'
        if ($E2EUIFilter) { & $runner -Filter $E2EUIFilter } else { & $runner }
    }
}

Write-Summary
