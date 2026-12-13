import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { executeCli } from "../../cli/src/cli.js";
import { handleMcpRequest } from "../../mcp/src/server.js";
import {
  checkExternalCheckpointStatus,
  discoverExternalCheckpoints,
  isPlaceholderCheckpoint,
  syncExternalCheckpoint,
} from "./checkpoint-sync.js";
import { loadPersistentContext, saveCheckpoint } from "./context-engine.js";
import { DevRelayStore } from "./storage.js";
import { buildOptimizedContext } from "./token-optimizer.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d && fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("v0.1.1 — Existing Project Context Recovery (CivicCore HRIS Replica)", () => {
  it("discovers docs/qa/DEVELOPMENT_CHECKPOINT.md, selects latest full-suite test result over older/targeted runs, deduplicates by hash, resolves conflicts without modifying original doc, enforces context budget, and keeps CLI/MCP/SQLite consistent", async () => {
    const root = makeTempDir("devrelay-civiccore-");
    const dbPath = path.join(root, "devrelay.db");
    const repo = path.join(root, "CivicCore-HRIS");
    fs.mkdirSync(path.join(repo, "docs/qa"), { recursive: true });
    fs.mkdirSync(path.join(repo, "app"), { recursive: true });
    fs.writeFileSync(
      path.join(repo, "composer.json"),
      JSON.stringify({ require: { php: "^8.3", "laravel/framework": "^11.0" } })
    );
    fs.writeFileSync(path.join(repo, "artisan"), "#!/usr/bin/env php\n");

    // Synthetic CivicCore HRIS external checkpoint with UTF-8 BOM + repeated historical test runs
    const civicCoreCheckpoint =
      "\uFEFF" +
      [
        "# CivicCore HRIS — Development Checkpoint",
        "",
        "## Historical Verification Log",
        "- 2026-11-28: Phase L baseline — 52 passing tests / 2,100 assertions (full suite)",
        "- 2026-12-05: Phase M payroll — 64 passing tests / 3,410 assertions (full suite)",
        "- 2026-12-12: Phase N verified locally — 78 passing tests / 4,534 assertions",
        "- 2026-12-12: Targeted attendance smoke run — 14 passing tests / 310 assertions (targeted)",
        "",
        "## Project Constraints",
        "- Non-Git project",
        "- Synthetic QA only — never touch production MariaDB tables",
        "",
        "## Known Blockers",
        "- None",
        "",
        "## Next Step",
        "- Next task: disposable MariaDB attendance transfer rehearsal",
        "",
      ].join("\n");

    const externalPath = path.join(repo, "docs/qa/DEVELOPMENT_CHECKPOINT.md");
    fs.writeFileSync(externalPath, civicCoreCheckpoint, "utf8");

    // 1. Register project (non-Git) -> DevRelay initially creates placeholder .devrelay/checkpoint.md
    const store = new DevRelayStore(dbPath);
    const project = store.registerProject(repo);
    expect(project.git.isGitRepo).toBe(false);
    expect(isPlaceholderCheckpoint(repo)).toBe(true);

    // 2. Automatic discovery finds docs/qa/DEVELOPMENT_CHECKPOINT.md and flags placeholder
    const discovered = discoverExternalCheckpoints(repo);
    expect(discovered[0]?.relativePath).toBe("docs/qa/DEVELOPMENT_CHECKPOINT.md");
    const statusBefore = checkExternalCheckpointStatus(repo);
    expect(statusBefore.placeholderDetected).toBe(true);
    expect(statusBefore.status).toBe("placeholder_needs_import");

    // 3. CLI --version & --help
    const verRes = await executeCli(["--version"], repo, dbPath);
    expect(verRes.exitCode).toBe(0);
    expect(verRes.stdout).toBe("devrelay v0.3.0");

    const helpRes = await executeCli(["--help"], repo, dbPath);
    expect(helpRes.exitCode).toBe(0);
    expect(helpRes.stdout).toContain("import");
    expect(helpRes.stdout).toContain("sync");

    // 4. Preview without --approve must NOT mutate .devrelay/checkpoint.md
    const previewRes = await executeCli(["import"], repo, dbPath);
    expect(previewRes.exitCode).toBe(0);
    expect(previewRes.stdout).toContain("--approve");
    expect(isPlaceholderCheckpoint(repo)).toBe(true);

    // 5. User-approved import synchronizes latest full-suite verification (78 / 4,534, NOT targeted 14 / 310!)
    const importRes = await executeCli(["import", "--approve"], repo, dbPath);
    expect(importRes.exitCode).toBe(0);
    expect(importRes.stdout).toContain("78 passing tests / 4,534 assertions");
    expect(importRes.stdout).toContain("disposable MariaDB attendance transfer rehearsal");
    expect(isPlaceholderCheckpoint(repo)).toBe(false);

    const syncedCtx = loadPersistentContext(repo)!;
    expect(syncedCtx.exactNextAction).toBe("disposable MariaDB attendance transfer rehearsal");
    expect(syncedCtx.verificationResults[0]?.summary).toContain("78 passing tests / 4,534 assertions");
    expect(syncedCtx.safetyConstraints.some((c) => c.toLowerCase().includes("synthetic qa only"))).toBe(true);

    // 6. Content-hash deduplication: re-syncing unchanged external doc is a no-op
    const dedupeRes = syncExternalCheckpoint({
      rootDir: repo,
      projectId: project.id,
      projectName: project.name,
      approved: true,
    });
    expect(dedupeRes.deduplicated).toBe(true);
    expect(dedupeRes.synced).toBe(false);

    // 7. MCP reports identical consistent state
    const mcpStatus = handleMcpRequest(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_project_status" } },
      repo
    );
    const mcpStatusObj = JSON.parse(
      (mcpStatus?.result as { content: Array<{ text: string }> }).content[0].text
    ) as { exactNextAction: string; externalCheckpoint: { status: string; trackedSource: string } };
    expect(mcpStatusObj.exactNextAction).toBe("disposable MariaDB attendance transfer rehearsal");
    expect(mcpStatusObj.externalCheckpoint.status).toBe("in_sync");
    expect(mcpStatusObj.externalCheckpoint.trackedSource).toBe("docs/qa/DEVELOPMENT_CHECKPOINT.md");

    // 8. External change + local edit -> conflict detected & resolved cleanly WITHOUT modifying original file
    saveCheckpoint(repo, {
      ...syncedCtx,
      architectureDecisions: ["Keep MariaDB rehearsal strictly in disposable container"],
      trigger: "manual",
    });
    const updatedExternal =
      civicCoreCheckpoint +
      "- 2026-12-13: Phase N+1 prep — 80 passing tests / 4,600 assertions\n" +
      "- Next task: validate MariaDB rehearsal rollback script\n";
    fs.writeFileSync(externalPath, updatedExternal, "utf8");

    const statusConflict = checkExternalCheckpointStatus(repo);
    expect(statusConflict.status).toBe("conflict");

    const conflictSync = syncExternalCheckpoint({
      rootDir: repo,
      projectId: project.id,
      projectName: project.name,
      approved: true,
      strategy: "merge",
    });
    expect(conflictSync.conflictDetected).toBe(true);
    expect(conflictSync.resolutionApplied).toBe("merge");
    expect(conflictSync.originalUntouched).toBe(true);
    // Original external file MUST be byte-for-byte untouched
    expect(fs.readFileSync(externalPath, "utf8")).toBe(updatedExternal);
    // Local architecture decision was preserved during merge
    const mergedCtx = loadPersistentContext(repo)!;
    expect(mergedCtx.architectureDecisions).toContain(
      "Keep MariaDB rehearsal strictly in disposable container"
    );
    expect(mergedCtx.verificationResults.at(-1)?.summary).toContain("80 passing tests / 4,600 assertions");

    // 9. Accurate context-budget enforcement (respects budget while keeping mandatory safety constraints)
    const budgeted = buildOptimizedContext({
      rootDir: repo,
      context: mergedCtx,
      mode: "ultra",
      customBudget: 320,
    });
    expect(budgeted.safetyConstraintsPreserved).toBe(true);
    expect(budgeted.tokenCount.tokens).toBeLessThanOrEqual(320);

    // 10. Existing SQLite registrations preserved intact
    expect(store.listProjects().some((p) => p.id === project.id)).toBe(true);
    store.close();
  });
});
