# DevRelay — Universal AI Development Continuity Toolkit

Local-first desktop application, CLI, and local MCP server for persistent project context, deterministic token optimization, and seamless AI coding agent continuity (Codex, Gemini CLI, Gemini Neon, Claude Code, and generic agents).

## Architecture
- `src/` — React + TypeScript + Vite + Tailwind CSS + Lucide desktop UI.
- `src-tauri/` — Tauri v2 Rust backend (SQLite via `rusqlite`, `ignore` + `sha2` incremental file hashing, Git CLI inspection, `notify` filesystem watcher).
- `packages/core/` — Shared TypeScript + Zod schemas, project intelligence, incremental indexer, SQLite store, context engine, verification & safety engines.
- `packages/cli/` — Global `devrelay` CLI (Phase 3).
- `packages/mcp/` — Lightweight local MCP server (Phase 3).
- `.devrelay/` — Standardized portable project memory (`project.json`, `state.json`, `goals.md`, `roadmap.md`, `checkpoint.md`, `decisions.md`, `constraints.md`, `verification.json`, `history/`, `handoffs/`, `cache/`).

## Prerequisites (Windows 11)
- Node.js 22+ (tested on Node 26)
- Git CLI
- Rust stable + Visual Studio C++ Build Tools (`link.exe`) for building/testing the Tauri v2 desktop binary (`src-tauri/`)

## Commands
```powershell
npm install
npm test              # Vitest unit & integration suite
npm run typecheck     # TypeScript strict check (UI + packages/core)
npm run build         # Production Vite UI bundle
npm run test:e2e      # Playwright E2E UI verification
npm run tauri dev     # Launch Tauri v2 desktop app (requires Rust + MSVC link.exe)
```
