# DevRelay Checkpoint — v0.3.0 (Phase 5 Complete)

- **Version**: `0.3.0`
- **Repository**: https://github.com/Syntax-error2/DevRelay (`main`)
- **Installer**: `src-tauri/target/release/bundle/msi/DevRelay_0.3.0_x64_en-US.msi` (5.19 MiB)
- **Global CLI**: `devrelay v0.3.0` (verified live + `devrelay mcp-ping`: `devrelay-mcp v0.3.0`, 10 tools, 82ms)

## Delivered in v0.3.0
1. **Live MCP Activity Stream & Client Setup**: Every MCP `tools/call` logged to `.devrelay/history/mcp-activity.jsonl`, live stdio handshake ping (`devrelay mcp-ping`), non-destructive `.mcp.json` / `~/.gemini/settings.json` configuration, and Desktop telemetry stream in the **Activity** tab.
2. **Symbol-Aware Repo Map**: Deterministic symbol extractor (TS/JS/Rust/PHP/Python/Go) cached in `.devrelay/cache/repo-map.json`, exposed via `devrelay map`, and injected into non-`ultra` continuation prompts.
3. **Managed Git Worktrees**: `devrelay worktree <list|add|remove>` plus Rust IPC + **Git** tab controls to isolate parallel AI agents on separate branches.
4. **Interactive Verification Runner & Smart Targeted Testing**: Changed-file → targeted test mapper + safety-allowlisted one-click **Run** buttons in **Docs & Commands** recording actual exit code, duration, and output into `.devrelay/verification.json`.
5. **Visual Checkpoint Timeline & Diff Inspector**: `devrelay diff <v1> <v2>` plus side-by-side diff and atomic **Restore** in **Context & Checkpoints** (working tree untouched).
6. **Cumulative Token-Savings Ledger**: Persisted per project in `.devrelay/history/token-savings.json`, shown via `devrelay savings` and in the **Activity** tab (explicitly labeled as local estimates).
7. **Pre-Handoff Secret Redaction Audit & Custom Regexes**: Built-in + user-configurable regex rules in **Settings**, audited live before copying or handing off continuation prompts.

## Verified Evidence
- `npm run build` (core, cli, mcp, Vite): **PASSED**
- `npm run typecheck` (all 4 workspaces): **PASSED**
- `npm test` (Vitest): **9/9 files, 15/15 tests PASSED**
- `npm run test:e2e` (Playwright 1280×720 & 1920×1080): **2/2 PASSED**
- `cargo test --manifest-path src-tauri/Cargo.toml`: **1/1 PASSED**
- `npx tauri build --bundles msi --no-sign`: **PASSED** (`DevRelay_0.3.0_x64_en-US.msi`, 5.19 MiB)

## Exact Next Action
Install `src-tauri/target/release/bundle/msi/DevRelay_0.3.0_x64_en-US.msi` (closing any running DevRelay window first) to upgrade the installed Windows desktop app to v0.3.0.
