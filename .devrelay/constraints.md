# Safety & Engineering Constraints

1. **Local-First**: Operate completely offline without mandatory paid APIs or external cloud services.
2. **Data Protection**: Never reset, discard, stash, overwrite, or commit user changes without explicit user permission.
3. **Secret & Exclusion Hygiene**: Always respect `.gitignore` and exclude `.env*`, credentials, private keys, binaries, `node_modules`, `target`, `vendor`, `.git`, and generated artifacts.
4. **Honest Evidence**: Never fabricate test results, verification statuses, token counts, or provider quotas. Clearly label estimated token counts as estimates.
5. **Project Isolation**: Never mix files, checkpoints, decisions, or verification records across registered projects.
6. **Windows 11 Priority**: Ensure all path handling, CLI commands, and Git invocations work cleanly on Windows 11 PowerShell while remaining cross-platform.
7. **Five Phases Only**: Keep all work strictly organized within the 5 defined phases.
