# AGENTS.md — PoMiniGames

14 instant-play mini-games on a .NET 10 minimal API (`src/PoMiniGames.Api`, SignalR, Azure Table/Blob) serving Blazor WASM (`src/PoMiniGames.Client`) and `src/PoMiniGames.Shared`. Heavy games use JS engines in `Client/wwwroot/js/<game>/`. This repo owns every file; only `PoShared` Azure resources are shared.

## Git & Deploy
- Commit locally to `master` after `pwsh scripts/verify.ps1` passes; do not `git push` unless the user explicitly asks, since every push deploys production via `.github/workflows/deploy.yml` (the only workflow).
- Before committing/pushing: `git fetch origin && git rebase --autostash origin/master`. If the rebase conflicts, run `git rebase --abort`, report the conflicting files, and ask the user before resolving; never resolve by taking only your side.
- Stage only your files (`git add <paths>`, never `-A`/`.`); never revert others' commits or decisions recorded in `README.md`/`docs/`. If a change requires reversing one of those decisions, stop and ask first.
- Live: `https://app-5ln5hfdrvof5u-f1win2.azurewebsites.net` (F1 Windows, 331 MB/day limit — never run tests against live).

## Commands & Testing
- Local: `docker compose up -d azurite`, then `dotnet run --project src/PoMiniGames.Api --launch-profile http` (`http://localhost:5080`). Never build `Client` alone while API runs.
- Verify (warnings are errors): `pwsh scripts/verify.ps1` (`-Full` adds E2E API + trimmed E2E UI). See `docs/notes.md` for per-tier commands and UNITE guidance.

## Architecture & Rules
- **Identity & AI:** No OAuth/sign-in (browser ID + 3 initials via `X-Player-Id`/`X-Player-Initials`) and no server AI. Do not re-add them.
- **UI & Shell:** Follow `README.md` (**Shared game UI**). Use `po-tokens.css` (`--po-*`), Radzen (`PoButton`, `PoTextBox`, `PoSelect`, `DialogService`), and `BuildVersion` (`vYYMMDD`). `/diag` is the only status page (`/api/diag`, `/health`, `/health/live` with `X-Commit`). PoEcosystem is observation-only.
- **WASM & CSP:** Register new client DTOs in `ApiJsonContext.cs` (trimmed WASM); no `'unsafe-eval'`.
- **Config & Ops:** No `dotnet user-secrets`. Keep RBAC in `scripts/ci/ensure-azure-access.ps1`. New external dependencies need overrides in all three test host fixtures: `tests/PoMiniGames.Integration/TestWebApplicationFactory.cs`, `tests/PoMiniGames.E2EAPI/PoMiniGamesE2EFixture.cs`, and `tests/PoMiniGames.E2EUI/KestrelServerFixture.cs`.
- **Workflow:** Execute build/test commands yourself in the terminal rather than asking the user to run them (no wrapper scripts); update `README.md`/`docs/` when behavior changes, and use `pwsh scripts/screenshots.ps1 -Feature <name>` for UI changes.

## UNITE is not used here

Owner rule: the UNITE framework comes from PoPunkouterSoftware (`../PoPunkouterSoftware/docs/unite`), and all UNITE
training is done there, never in an app's repo. **Only the Unreal apps and PoRobotTrain (the virtual and real Unitree R1)
use UNITE** (they load the finished brains). **Unity apps do not use UNITE.** This repo is a web app, so it does not use UNITE: do not adopt UNITE contracts,
sidecars or `unite_train.py`, and do not train UNITE brains here.
