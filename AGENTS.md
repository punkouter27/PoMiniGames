# AGENTS.md — PoMiniGames

14 mini-games on a .NET 10 minimal API (`src/PoMiniGames.Api`, SignalR, Azure Table/Blob) serving Blazor WASM (`src/PoMiniGames.Client`) and `src/PoMiniGames.Shared`. Heavy games use JS engines in `Client/wwwroot/js/<game>/`. Only `PoShared` Azure resources are shared.

## Git & Deploy
- Commit locally to `master` after `pwsh scripts/verify.ps1` passes; never `git push` unless asked (every push deploys production via `.github/workflows/deploy.yml`).
- Before committing: `git fetch origin && git rebase --autostash origin/master`. On conflict: `git rebase --abort`, report files, and ask before resolving.
- Stage only your paths (`git add <paths>`, never `-A`/`.`); never revert others' commits or decisions in `README.md`/`docs/` without asking.
- Live: `https://app-5ln5hfdrvof5u-f1win2.azurewebsites.net` (F1 Windows, 331 MB/day — never test against live).

## Commands & Testing
- Local: `az login` (real Azure Table Storage in `appsettings.Development.json`; never Azurite), then `dotnet run --project src/PoMiniGames.Api --launch-profile http` (`http://localhost:5080`). Never build `Client` alone while API runs.
- **Agent rules:** Only run tests related to recently changed functionality — never run ALL tests. Always ask 3 follow-up questions on the work just done. Any answer over 100 words must include a simple TL;DR of 20 words or less. Use `pwsh scripts/screenshots.ps1 -Feature <name>` for UI changes.

## Architecture & Rules
- **Identity & AI:** No OAuth/sign-in (browser ID + 3 initials via `X-Player-Id`/`X-Player-Initials`); no server AI.
- **UI & Shell:** Follow `README.md` (**Shared game UI**): `po-tokens.css` (`--po-*`), Radzen (`PoButton`, `PoTextBox`, `PoSelect`, `DialogService`), `BuildVersion` (`vYYMMDD`), and `/diag` (`/api/diag`, `/health`, `/health/live` with `X-Commit`). PoEcosystem is observation-only.
- **WASM, CSP & Ops:** Register client DTOs in `ApiJsonContext.cs`; no `'unsafe-eval'`; no `dotnet user-secrets`; keep RBAC in `scripts/ci/ensure-azure-access.ps1`. Mirror external overrides across all three test fixtures (`TestWebApplicationFactory.cs`, `PoMiniGamesE2EFixture.cs`, `KestrelServerFixture.cs`).
- **UNITE:** Owned by `PoPunkouterSoftware` and used only by Unreal apps and PoRobotTrain (never Unity or this web app). Do not add UNITE contracts, sidecars, or training here.
