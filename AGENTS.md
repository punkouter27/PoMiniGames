# AGENTS.md — PoMiniGames

For UNITE model and brain work, follow the shared guidance in `../PoPunkouterSoftware/docs/unite/docs/AGENTS-SECTION.md`.

14 instant-play mini-games on a .NET 10 minimal API (`src/PoMiniGames.Api`, SignalR, Azure Table/Blob) serving Blazor WASM (`src/PoMiniGames.Client`) and `src/PoMiniGames.Shared`. Heavy games use JS engines in `Client/wwwroot/js/<game>/`. This repo owns every file; only `PoShared` Azure resources are shared.

## Git & Deploy
- Commit directly to `master` (pushing deploys via `.github/workflows/deploy.yml`, the only workflow).
- Before committing/pushing: `git fetch origin && git rebase --autostash origin/master`.
- Stage only your files (`git add <paths>`, never `-A`/`.`); never revert others' work or owner decisions.
- Live: `https://app-5ln5hfdrvof5u-f1win2.azurewebsites.net` (F1 Windows, 331 MB/day limit — never run tests against live).

## Commands & Testing
- Local: `docker compose up -d azurite`, then `dotnet run --project src/PoMiniGames.Api --launch-profile http` (`http://localhost:5080`). Never build `Client` alone while API runs.
- Gates (warnings are errors): `dotnet format PoMiniGames.slnx --verify-no-changes`, `dotnet build PoMiniGames.slnx -c Release`, `pwsh scripts/ci/css-lint.ps1`, `npm run lint --prefix scripts/ci/js-lint`.
- `tests/` holds only `.Unit`, `.Integration`, `.E2EAPI`, `.E2EUI`. Run only related tests; use `pwsh scripts/run-e2eui.ps1` for trimmed E2E UI.

## Architecture & Rules
- **Identity & AI:** No OAuth/sign-in (browser ID + 3 initials via `X-Player-Id`/`X-Player-Initials`) and no server AI. Do not re-add them.
- **UI & Shell:** Follow `README.md` (**Shared game UI**). Use `po-tokens.css` (`--po-*`), Radzen (`PoButton`, `PoTextBox`, `PoSelect`, `DialogService`), and `BuildVersion` (`vYYMMDD`). `/diag` is the only status page (`/api/diag`, `/health`, `/health/live` with `X-Commit`). PoEcosystem is observation-only.
- **WASM & CSP:** Register new client DTOs in `ApiJsonContext.cs` (trimmed WASM); no `'unsafe-eval'`.
- **Config & Ops:** No `dotnet user-secrets`. Keep RBAC in `scripts/ci/ensure-azure-access.ps1`. New external dependencies need overrides in all three test host fixtures.
- **Workflow:** Run commands directly, update `README.md`/`docs/` when behavior changes, and use `pwsh scripts/screenshots.ps1 -Feature <name>` for UI changes.
