# GEMINI.md — DevRelay

## Context Continuity Instructions
Before scanning files or planning work in this repository:
1. Read `.devrelay/checkpoint.md` for the latest verified state and exact next action.
2. Read `.devrelay/state.json`, `.devrelay/goals.md`, and `.devrelay/constraints.md`.
3. Follow the 5-phase roadmap in `.devrelay/roadmap.md`; do not add extra phases.

## Stack & Structure
- `src/` — React + TypeScript + Vite + Tailwind CSS + Lucide desktop UI.
- `src-tauri/` — Tauri v2 Rust backend (SQLite, incremental hash indexer, Git inspection, FS watcher, global settings).
- `packages/core/` — Shared TypeScript + Zod domain schemas, project intelligence, context engine, verification/safety modules.
- `packages/cli/` — Global `devrelay` CLI (Phase 3).
- `packages/mcp/` — Local MCP server (Phase 3).
- `.devrelay/` — Persistent project memory (`project.json`, `state.json`, `goals.md`, `roadmap.md`, `checkpoint.md`, `decisions.md`, `constraints.md`, `verification.json`, `history/`, `handoffs/`, `cache/`).

## Rules
- Prioritize Windows 11 compatibility while keeping cross-platform paths and APIs clean.
- Operate 100% locally without mandatory paid APIs.
- Never fabricate test results, token counts, or provider quotas. Label estimated token counts as estimates.
- Update `.devrelay/checkpoint.md`, `.devrelay/state.json`, and `.devrelay/verification.json` at every phase boundary.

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
