#!/usr/bin/env pwsh
# Runs in the deploy job before the package goes up (cwd: the workspace holding ./publish).
# The F1 plan has 1 GB of disk and 165 MB/day of data out, so this keeps both in budget:
#   1. clears the Kudu zip-deploy temp folder (local disk);
#   2. deletes old run-from-package zips in data/SitePackages, keeping the live one (each ~150 MB), and the
#      cached copies on the instance's local disk (C:\local\SitePackages), where Kudu buffers the upload;
#   3. moves the 3D models (wwwroot/models, ~120 MB incl. the house splat) to the public 'models' blob container and out
#      of the package. The app then redirects /models/* there (PoMiniGames__Models__BaseUrl), so a
#      player opening a 3D game downloads them from Storage, not from the F1 data-out quota.
param([Parameter(Mandatory)][string]$BaseUrl)

$ErrorActionPreference = 'Stop'
$scmBaseUrl = $BaseUrl.TrimEnd('/').Replace('.azurewebsites.net', '.scm.azurewebsites.net')
$token = az account get-access-token --query accessToken -o tsv
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($token)) {
    throw 'Could not get an Azure access token for the Kudu cleanup.'
}
$kudu = @{ Authorization = "Bearer $token" }

# ── 1. Kudu zip-deploy temp folder ─────────────────────────────────────────────
$payload = @{
    command = 'cmd /c if exist C:\local\Temp\zipdeploy rd /s /q C:\local\Temp\zipdeploy'
    dir     = 'C:\local\Temp'
} | ConvertTo-Json -Compress
try {
    $result = Invoke-RestMethod -Uri "$scmBaseUrl/api/command" -Method Post -Headers $kudu `
        -ContentType 'application/json' -Body $payload -TimeoutSec 120 -ErrorAction Stop
    if ("$($result.ExitCode)" -ne '0') {
        Write-Warning "Clearing the Kudu zip-deploy temp folder exited $($result.ExitCode): $($result.Error)"
    }
    else { Write-Host 'Cleared the Kudu zip-deploy temp folder.' }
}
catch {
    Write-Warning "Could not clear the Kudu zip-deploy temp folder; the deploy may run out of local disk. $($_.Exception.Message)"
}

# ── 2. Old run-from-package zips ──────────────────────────────────────────────
# Two independent steps: on 2026-12-01 a 404 while pruning (packagename.txt named a zip that was already
# gone) skipped the local-cache cleanup below in the same try, the full local disk failed OneDeploy with
# 500 again and the site stayed 503.
try {
    $pkgUrl = "$scmBaseUrl/api/vfs/data/SitePackages"
    $live = ''
    try { $live = (Invoke-RestMethod -Uri "$pkgUrl/packagename.txt" -Headers $kudu -TimeoutSec 60).ToString().Trim() }
    catch { Write-Host 'No packagename.txt; no live package to keep.' }
    $zips = @((Invoke-RestMethod -Uri "$pkgUrl/" -Headers $kudu -TimeoutSec 60) | ForEach-Object { $_ } |
        Where-Object { $_.name -like '*.zip' })
    if ($live -and -not ($zips | Where-Object { $_.name -eq $live })) {
        Write-Warning "packagename.txt names $live, which is not in data/SitePackages; the site has no package until this deploy lands."
    }
    $old = @($zips | Where-Object { $_.name -ne $live })
    foreach ($zip in $old) {
        try {
            Invoke-RestMethod -Uri "$pkgUrl/$($zip.name)" -Method Delete -TimeoutSec 60 `
                -Headers ($kudu + @{ 'If-Match' = '*' }) | Out-Null
            Write-Host "Deleted old package $($zip.name) ($([math]::Round($zip.size / 1MB)) MB)."
        }
        catch { Write-Warning "Could not delete old package $($zip.name): $($_.Exception.Message)" }
    }
    Write-Host "Kept the live package '$live'; removed $($old.Count) old one(s)."
}
catch {
    Write-Warning "Could not prune data/SitePackages; old packages keep using disk. $($_.Exception.Message)"
}

# The instance caches the package on its small local disk (C:\local\SitePackages), and Kudu buffers the
# upload there too; a stale cached copy left the disk full and OneDeploy failing with 500 (2026-11-28, 2026-12-01).
try {
    $cacheUrl = "$scmBaseUrl/api/vfs/LocalSiteRoot/SitePackages"
    foreach ($zip in @((Invoke-RestMethod -Uri "$cacheUrl/" -Headers $kudu -TimeoutSec 60) | ForEach-Object { $_ } |
            Where-Object { $_.name -like '*.zip' })) {
        try {
            Invoke-RestMethod -Uri "$cacheUrl/$($zip.name)" -Method Delete -TimeoutSec 60 `
                -Headers ($kudu + @{ 'If-Match' = '*' }) | Out-Null
            Write-Host "Deleted cached package $($zip.name) ($([math]::Round($zip.size / 1MB)) MB) from the local disk."
        }
        catch { Write-Host "Kept cached package $($zip.name) (in use)." }
    }
}
catch {
    Write-Warning "Could not clear the local package cache; the upload may run out of local disk. $($_.Exception.Message)"
}

# ── 3. 3D models, audio & large PoFighter media to Blob Storage ───────────────
$models = Join-Path (Get-Location) 'publish/wwwroot/models'
$audioDir = Join-Path (Get-Location) 'publish/wwwroot/audio'
$fighterMedia = Join-Path (Get-Location) 'publish/wwwroot/data/pofighter'
if (-not (Test-Path $models) -and -not (Test-Path $audioDir) -and -not (Test-Path $fighterMedia)) { Write-Host 'No wwwroot/models, audio, or pofighter media in the package; nothing to move.'; exit 0 }

$settings = az webapp config appsettings list -g $env:RG -n $env:APP -o json | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw 'Could not read the app settings.' }
$modelsBase = ($settings | Where-Object name -eq 'PoMiniGames__Models__BaseUrl').value
$account = ($settings | Where-Object name -eq 'PoMiniGames__Storage__TableService__AccountName').value
if ([string]::IsNullOrWhiteSpace($modelsBase) -or [string]::IsNullOrWhiteSpace($account)) {
    Write-Warning 'PoMiniGames__Models__BaseUrl is not set on the app, so the models and media ship in the package (apply infra/main.bicep).'
    exit 0
}

$contentTypes = @{
    '.glb' = 'model/gltf-binary'; '.gltf' = 'model/gltf+json'; '.ksplat' = 'application/octet-stream'; '.spz' = 'application/octet-stream'; '.sog' = 'application/octet-stream'
    '.webp' = 'image/webp'; '.mp4' = 'video/mp4'; '.webm' = 'video/webm'
    '.mp3' = 'audio/mpeg'; '.wav' = 'audio/wav'; '.ogg' = 'audio/ogg'; '.json' = 'application/json'
}
# Prefer keyless Entra ID RBAC (--auth-mode login) via GitHub OIDC; fall back to key only until
# scripts/ci/ensure-azure-access.ps1 has been re-run to grant Storage Blob Data Contributor.
$authMode = 'login'
$accountKey = $null
$remote = @{}
$listJson = az storage blob list --account-name $account --auth-mode login -c models --num-results '*' `
    --query '[].{n:name, m:properties.contentSettings.contentMd5}' -o json 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Warning 'Keyless --auth-mode login failed for models container; falling back to single-fetch --account-key (avoids per-file ARM key-list throttling).'
    $authMode = 'key'
    $accountKey = az storage account keys list -g $env:RG --account-name $account --query '[0].value' -o tsv
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($accountKey)) { throw "Could not retrieve storage account key for $account." }
    $listJson = az storage blob list --account-name $account --account-key $accountKey -c models --num-results '*' `
        --query '[].{n:name, m:properties.contentSettings.contentMd5}' -o json
    if ($LASTEXITCODE -ne 0) { throw "Could not list the 'models' container in $account." }
}
$listJson | ConvertFrom-Json | ForEach-Object { $remote[$_.n] = $_.m }

$uploaded = 0
$total = 0
function Upload-BlobTree([string]$RootDir, [string]$BlobPrefix, [string[]]$OnlyExtensions) {
    if (-not (Test-Path $RootDir)) { return }
    $items = Get-ChildItem $RootDir -Recurse -File | Where-Object { $_.Extension -notin '.br', '.gz' }
    if ($OnlyExtensions.Count -gt 0) {
        $items = $items | Where-Object { $OnlyExtensions -contains $_.Extension.ToLowerInvariant() }
    }
    foreach ($f in $items) {
        $script:total++
        $rel = [IO.Path]::GetRelativePath($RootDir, $f.FullName).Replace('\', '/')
        $name = if ($BlobPrefix) { "$BlobPrefix/$rel" } else { $rel }
        $md5 = [Convert]::ToBase64String([Convert]::FromHexString((Get-FileHash $f.FullName -Algorithm MD5).Hash))
        if ($remote[$name] -ne $md5) {
            $type = $contentTypes[$f.Extension.ToLowerInvariant()] ?? 'application/octet-stream'
            if ($accountKey) {
                az storage blob upload --account-name $account --account-key $accountKey -c models -n $name -f $f.FullName `
                    --overwrite --content-type $type --content-md5 $md5 --content-cache-control 'public, max-age=604800' -o none
            } else {
                az storage blob upload --account-name $account --auth-mode login -c models -n $name -f $f.FullName `
                    --overwrite --content-type $type --content-md5 $md5 --content-cache-control 'public, max-age=604800' -o none
            }
            if ($LASTEXITCODE -ne 0) { throw "Uploading asset $name failed; the deploy stops so the site never points at a missing file." }
            $script:uploaded++
        }
        if ($OnlyExtensions.Count -gt 0) {
            Remove-Item $f.FullName -Force
            if (Test-Path "$($f.FullName).br") { Remove-Item "$($f.FullName).br" -Force }
            if (Test-Path "$($f.FullName).gz") { Remove-Item "$($f.FullName).gz" -Force }
        }
    }
}

Upload-BlobTree $models '' @()
if (Test-Path $models) { Remove-Item $models -Recurse -Force }
Upload-BlobTree $audioDir 'audio' @()
if (Test-Path $audioDir) { Remove-Item $audioDir -Recurse -Force }
Upload-BlobTree $fighterMedia 'pofighter' @('.webp', '.mp4', '.webm')
Write-Host "Blob assets: $uploaded uploaded, $($total - $uploaded) unchanged; stripped from package (served from $modelsBase)."
