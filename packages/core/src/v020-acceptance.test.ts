import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { executeCli } from "../../cli/src/cli.js";
import { handleMcpRequest } from "../../mcp/src/server.js";
import { createAgentHandoff } from "./agent-relay.js";
import { loadCanonicalState } from "./canonical-state.js";
import { parseExternalCheckpointMarkdown, syncExternalCheckpoint } from "./checkpoint-sync.js";
import { saveCheckpoint } from "./context-engine.js";
import { generateNextGoal } from "./goal-generator.js";
import { validateProjectDirectory } from "./path-safety.js";
import { diagnoseProjectRecovery, recoverCheckpoint } from "./recovery-engine.js";
import { DevRelayStore } from "./storage.js";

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

describe("DevRelay v0.2.0 — Autonomous Development Companion Acceptance Suite", () => {
  it("resolves CivicCore HRIS structured-state regression (Phase O completed, 79 tests / 4,572 assertions, build+typecheck passed, exact next action) consistently across Desktop/Canonical, CLI, and MCP", async () => {
    const root = makeTempDir("devrelay-v020-civiccore-");
    const dbPath = path.join(root, "devrelay.db");
    const repo = path.join(root, "CivicCore-HRIS");
    fs.mkdirSync(path.join(repo, "docs/qa"), { recursive: true });
    fs.mkdirSync(path.join(repo, "app"), { recursive: true });
    fs.writeFileSync(
      path.join(repo, "composer.json"),
      JSON.stringify({ require: { php: "^8.3", "laravel/framework": "^11.0" } })
    );
    fs.writeFileSync(path.join(repo, "artisan"), "#!/usr/bin/env php\n");

    const externalCheckpoint = [
      "# CivicCore HRIS — QA Development Checkpoint",
      "",
      "## Current State",
      "- Phase O completed",
      "- Non-Git project",
      "- Synthetic QA only",
      "",
      "## Verification Evidence",
      "- 2026-12-10: Phase N baseline — 78 passing tests / 4,534 assertions",
      "- 2026-12-13: Full suite — 79 tests and 4,572 assertions",
      "- Build passed",
      "- Typecheck passed",
      "",
      "## Next Action",
      "sustained concurrent station testing and held-event reconciliation",
      "",
    ].join("\n");

    const externalPath = path.join(repo, "docs/qa/DEVELOPMENT_CHECKPOINT.md");
    fs.writeFileSync(externalPath, externalCheckpoint, "utf8");

    const store = new DevRelayStore(dbPath);
    try {
      // 1. Register project & import external checkpoint
      const project = store.registerProject(repo);
      // Verify DevRelay Development Protocol was automatically applied to AGENTS.md & GEMINI.md
      const agentsContent = fs.readFileSync(path.join(repo, "AGENTS.md"), "utf8");
      const geminiContent = fs.readFileSync(path.join(repo, "GEMINI.md"), "utf8");
      expect(agentsContent).toContain("DevRelay Development Protocol");
      expect(agentsContent).toContain("default budget of 1,000 tokens");
      expect(geminiContent).toContain("report_progress");
      expect(geminiContent).toContain("record_decision");
      const syncRes = syncExternalCheckpoint({
        rootDir: repo,
        projectId: project.id,
        projectName: project.name,
        approved: true,
      });
      expect(syncRes.synced).toBe(true);
      expect(syncRes.originalUntouched).toBe(true);

      // 2. Canonical state accuracy — NEVER "Phase 1", NEVER generic next action
      const canonical = loadCanonicalState(repo)!;
      expect(canonical).not.toBeNull();
      expect(canonical.phaseId).toBe("Phase O");
      expect(canonical.phaseStatus).toBe("completed");
      expect(canonical.verification?.testsPassed).toBe(79);
      expect(canonical.verification?.assertions).toBe(4572);
      expect(canonical.verification?.buildStatus).toBe("passed");
      expect(canonical.verification?.typecheckStatus).toBe("passed");
      expect(canonical.verification?.provenance).toBe("reported_checkpoint");
      expect(canonical.safetyConstraints.some((c) => /synthetic qa only/i.test(c))).toBe(true);
      expect(canonical.exactNextAction).toBe(
        "sustained concurrent station testing and held-event reconciliation"
      );

      // 3. Goal generator prioritizes explicit next action & Phase O
      const goalRes = generateNextGoal({
        rootDir: repo,
        context: {
          schemaVersion: "1.0.0",
          version: canonical.syncVersion,
          projectId: project.id,
          projectName: project.name,
          updatedAt: canonical.updatedAt,
          trigger: "manual",
          activeAgent: "codex",
          currentGoal: canonical.currentGoal,
          activePhase: 1,
          phaseName: canonical.phaseId,
          completedTasks: canonical.completedTasks,
          unfinishedTasks: canonical.pendingTasks,
          architectureDecisions: [],
          safetyConstraints: canonical.safetyConstraints,
          relevantFiles: ["docs/qa/DEVELOPMENT_CHECKPOINT.md"],
          verificationResults: [],
          knownBlockers: [],
          exactNextAction: canonical.exactNextAction,
        },
        discoveredCommands: project.commands,
      });
      expect(goalRes.objective).toContain("Phase O");
      expect(goalRes.nextUnfinishedTasks[0]).toBe(
        "sustained concurrent station testing and held-event reconciliation"
      );

      // 4. CLI consistency
      const statusCli = await executeCli(["status"], repo, dbPath);
      expect(statusCli.stdout).toContain("Phase O (completed)");
      expect(statusCli.stdout).toContain("79 passing tests / 4,572 assertions");
      expect(statusCli.stdout).toContain("build passed");
      expect(statusCli.stdout).toContain("typecheck passed");

      const nextCli = await executeCli(["next"], repo, dbPath);
      expect(nextCli.stdout).toBe(
        "sustained concurrent station testing and held-event reconciliation"
      );

      // 5. MCP consistency with explicit projectPath resolution (even when server CWD is different!)
      const mcpStatus = handleMcpRequest(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_project_status", arguments: { projectPath: repo } },
        },
        os.tmpdir()
      );
      const parsedMcp = JSON.parse(
        (mcpStatus?.result as { content: Array<{ text: string }> }).content[0].text
      ) as {
        phaseId: string;
        phaseStatus: string;
        exactNextAction: string;
        verification: { testsPassed: number; assertions: number; buildStatus: string; typecheckStatus: string };
      };
      expect(parsedMcp.phaseId).toBe("Phase O");
      expect(parsedMcp.phaseStatus).toBe("completed");
      expect(parsedMcp.verification.testsPassed).toBe(79);
      expect(parsedMcp.verification.assertions).toBe(4572);
      expect(parsedMcp.verification.buildStatus).toBe("passed");
      expect(parsedMcp.verification.typecheckStatus).toBe("passed");
      expect(parsedMcp.exactNextAction).toBe(
        "sustained concurrent station testing and held-event reconciliation"
      );

      // 6. Simulate interruption + recovery + cross-agent handoff while preserving external doc
      saveCheckpoint(repo, {
        schemaVersion: "1.0.0",
        projectId: project.id,
        projectName: project.name,
        trigger: "agent_interrupted",
        activeAgent: "codex",
        currentGoal: canonical.currentGoal,
        activePhase: 1,
        phaseName: canonical.phaseId,
        completedTasks: [],
        unfinishedTasks: [canonical.exactNextAction],
        architectureDecisions: [],
        safetyConstraints: canonical.safetyConstraints,
        relevantFiles: ["docs/qa/DEVELOPMENT_CHECKPOINT.md"],
        verificationResults: [],
        knownBlockers: [],
        exactNextAction: canonical.exactNextAction,
      });
      const diag = diagnoseProjectRecovery(repo);
      expect(diag.interruptedSessionDetected).toBe(true);
      const rec = recoverCheckpoint(repo);
      expect(rec.recovered).toBe(true);

      const handoff = createAgentHandoff({
        rootDir: repo,
        projectId: project.id,
        projectName: project.name,
        fromAgent: "codex",
        toAgent: "gemini-neon",
        mode: "minimal",
      });
      expect(handoff.fallbackMode).toBe("manual_prompt");
      expect(fs.readFileSync(externalPath, "utf8")).toBe(externalCheckpoint);
    } finally {
      store.close();
    }
  });

  it("supports custom phase identifiers (Phase 5.1, Milestone M7, Sprint 12, Production readiness) and blocks protected system directories", () => {
    for (const [sample, expectedId] of [
      ["- Phase 5.1 verified", "Phase 5.1"],
      ["- Milestone M7 completed", "Milestone M7"],
      ["- Sprint 12 active", "Sprint 12"],
      ["- Production readiness verified", "Production readiness"],
    ]) {
      const parsed = parseExternalCheckpointMarkdown("CHECKPOINT.md", sample);
      expect(parsed.phaseId.toLowerCase()).toBe(expectedId.toLowerCase());
    }

    if (process.platform === "win32") {
      expect(validateProjectDirectory("C:\\").safe).toBe(false);
      expect(validateProjectDirectory("C:\\Windows").safe).toBe(false);
      expect(validateProjectDirectory("C:\\Windows\\System32").safe).toBe(false);
      expect(validateProjectDirectory("C:\\Program Files").safe).toBe(false);
    }

    const tmp = makeTempDir("devrelay-path-guard-");
    const nm = path.join(tmp, "node_modules");
    fs.mkdirSync(nm, { recursive: true });
    expect(validateProjectDirectory(nm).safe).toBe(false);
    expect(validateProjectDirectory(tmp).safe).toBe(true);
  });
});
