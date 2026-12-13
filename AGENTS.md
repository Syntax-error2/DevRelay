# AGENTS.md — DevRelay

## Project Overview
DevRelay is a local-first desktop application, CLI, and local MCP server that automates persistent AI project context, minimizes token consumption, and enables seamless development continuity across AI coding agents (Codex, Gemini CLI, Gemini Neon, Claude Code, and generic agents).

## Architecture & Stack
- **Desktop Shell & Native Engine**: Tauri v2 (`src-tauri/`) with Rust, SQLite (`rusqlite` bundled), `notify` filesystem watcher, `ignore` + `sha2` incremental indexer, Git CLI inspection.
- **Desktop UI**: React + TypeScript + Vite + Tailwind CSS + shadcn/ui patterns + Lucide icons (`src/`).
- **Shared Core**: TypeScript + Zod (`packages/core/`) sharing the `.devrelay/` schema and SQLite database contract with Rust.
- **CLI & Local MCP Server**: Node.js + TypeScript (`packages/cli/`, `packages/mcp/`).
- **Testing**: Vitest (unit/integration), Playwright (UI E2E), `cargo test` (Rust backend).

## Permanent Working Protocol
1. **Read `.devrelay/checkpoint.md` and `.devrelay/state.json` first** before exploring the repository.
2. **Respect `.devrelay/constraints.md`** at all times. Never bypass safety rules, never commit secrets, never discard user changes.
3. **Avoid redundant full-repo scans**: rely on `.devrelay/` memory and targeted reads.
4. **Targeted tests first, full regression before phase completion**: run relevant Vitest / Cargo tests during development and full suite before closing a phase.
5. **Update `.devrelay/` before stopping**: update `checkpoint.md`, `state.json`, `verification.json`, and `history/` with actual verified evidence.
6. **Roadmap discipline**: keep all work strictly inside the 5 defined phases in `.devrelay/roadmap.md`.

## Key Commands
- `npm test` — Run Vitest unit & integration tests.
- `npm run build` — Typecheck and build frontend + packages.
- `cargo test --manifest-path src-tauri/Cargo.toml` — Run Rust backend tests.
- `npm run tauri dev` — Launch desktop app in dev mode.

<!-- DEVRELAY:MANAGED:START -->
## DevRelay Development Protocol (DevRelay)

At session start:
- Retrieve project status, current goal, next task, constraints, and verification using DevRelay MCP.
- Request optimized context with a default budget of 1,000 tokens.
- Inspect only relevant implementation files.

During development:
- Report meaningful progress using `report_progress`.
- Record important architectural decisions using `record_decision`.
- Avoid repeating verified work.
- Use targeted tests before full regression testing.

Before ending:
- Record actual verification evidence.
- Mark completed tasks only when supported by evidence.
- Create an updated checkpoint containing unfinished work and the exact next action.

If MCP is unavailable, use local DevRelay CLI (`devrelay context --budget 1000`, `devrelay status`) or `.devrelay/checkpoint.md` as a documented fallback.

Never override project safety constraints or fabricate verification results.
<!-- DEVRELAY:MANAGED:END -->
