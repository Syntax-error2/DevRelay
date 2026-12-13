# Active Goal — Phase 2: Context Engine & Token Optimization

## Objective
Build the deterministic persistent context engine, atomic versioned checkpoints, 4-tier token optimizer (Ultra/Minimal/Balanced/Deep), automatic goal generator, and multi-format session importer in `packages/core` and expose them in the DevRelay desktop UI.

## Acceptance Criteria
1. Generate compact continuation prompts across Ultra (300–500), Minimal (500–1,000), Balanced (2,000–4,000), and Deep (6,000–12,000) token budgets without ever dropping mandatory safety constraints.
2. Recover project context from imported transcripts (Markdown, plain text, JSON, checkpoints, logs, Git history) while separating agent-reported claims from verified evidence.
3. Preserve architecture decisions and versioned checkpoints atomically without requiring full conversation history.
4. Produce measurable context size reduction compared to raw unfiltered context.
5. Automatically detect the next unfinished task, roadmap drift, conflicting task statuses, and skipped requirements.
