# DevRelay User & Release Guide (Windows 11)

## Global CLI Installation
From the DevRelay repository root in Windows PowerShell:
```powershell
npm install
npm link --workspace=@devrelay/cli
devrelay doctor
```

## Core CLI Workflow
```powershell
devrelay --version
devrelay --help
devrelay init
devrelay import --approve
devrelay sync --approve
devrelay scan
devrelay status
devrelay goal
devrelay context --budget 1000
devrelay checkpoint --message "Completed auth handler; next add unit tests"
devrelay handoff --from codex --to gemini --budget 1000
devrelay resume --agent gemini
devrelay verify
devrelay history
devrelay export --out context.md
```

## Existing Project Context Recovery (v0.1.1)
If a registered project already maintains a checkpoint document (e.g., `docs/qa/DEVELOPMENT_CHECKPOINT.md`):
```powershell
devrelay import                           # Preview discovered checkpoint without writing
devrelay import --approve                 # Import & synchronize into .devrelay/
devrelay sync --approve --strategy merge  # Sync external updates safely without modifying original file
```

## Building the Windows Desktop Installer (Tauri v2)
Requires Rust stable and Visual Studio C++ Build Tools (`link.exe` / Desktop development with C++):
```powershell
npm run tauri build
```
Installers (`.msi` and `.exe` NSIS) are output under `src-tauri/target/release/bundle/`.

## Upgrade Compatibility
- SQLite database lives at `%LOCALAPPDATA%\DevRelay\devrelay.db` using forward-compatible `schemaVersion` JSON columns.
- Per-project memory lives inside each repository's `.devrelay/` directory and is preserved across desktop/CLI upgrades.

## Uninstallation Workflow
1. Uninstall **DevRelay** from Windows Settings → Apps → Installed apps (for installer builds), or unlink the CLI with `npm unlink -g @devrelay/cli`.
2. Optional: remove `%LOCALAPPDATA%\DevRelay\` to clear local SQLite metadata (your source repositories and `.devrelay/` folders remain untouched unless you delete them explicitly).
