# DevRelay Checkpoint — v0.2.1 Released (Final Automation & State Repair)

- **Version**: `0.2.1` (Phase 5 — Completed)
- **Updated**: 2026-12-13T02:53:00+08:00

## Verified v0.2.1 Fixes
- Added `parserVersion: "0.2.1"` invalidation and automatic reprocessing (`ensureSyncedCanonicalState` in TS, `get_canonical_state` in Rust) for existing synchronized checkpoints.
- Added retroactive, idempotent Development Protocol application to safe registered projects (preserving existing `AGENTS.md`/`GEMINI.md` content and skipping protected system paths).
- Verified live against registered **CivicCore HRIS** (`docs/qa/DEVELOPMENT_CHECKPOINT.md` SHA-256 unchanged):
  - `devrelay status`: `Phase O (completed)`, `79 passing tests / 4,572 assertions (full suite) · build passed · typecheck passed [reported_checkpoint]`.
  - `devrelay next`: `Rehearse sustained concurrent station traffic and held-event reconciliation on an isolated staging replica...`
  - `devrelay context --budget 1000`: `~469 estimate tokens` (`31% reduction`).
- Regression & Release: `npm test` **8/8 (10/10 tests)**, `npm run typecheck` **PASS**, `cargo test` **1/1 PASS**, `DevRelay_0.2.1_x64_en-US.msi` (`5.16 MiB`).
