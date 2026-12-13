# Architecture Decisions

## ADR-001: Shared SQLite + `.devrelay/` Dual-Layer Storage
- **Date**: 2026-12-13
- **Decision**: Store multi-project registry, file hash cache, scan history, and global settings in local SQLite (`devrelay.db`), while persisting human-readable, portable project memory in each project's `.devrelay/` directory.
- **Rationale**: SQLite enables fast incremental indexing, multi-project queries, and crash-safe transactions; `.devrelay/` files allow any AI agent (Codex, Gemini, Claude) or Git workflow to inspect context directly without requiring the desktop app to be running.

## ADR-002: Rust Native Engine in Tauri v2 + TypeScript Core (`packages/core`)
- **Date**: 2026-12-13
- **Decision**: Use Rust (`rusqlite` bundled, `ignore`, `sha2`, `notify`, Git CLI) inside `src-tauri/` for native desktop performance, OS dialogs, and file watching, paired with `packages/core` (TypeScript + Zod) for shared schemas, CLI/MCP parity, and Vitest testability.
- **Rationale**: Zero external DB dependencies on Windows 11, native speed for large repositories, and full TypeScript ergonomics for the UI, CLI, and MCP server.
