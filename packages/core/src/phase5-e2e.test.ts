import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { handleMcpRequest } from "../../mcp/src/server.js";
import {
  acquireWorkspaceLock,
  createAgentHandoff,
  releaseWorkspaceLock,
} from "./agent-relay.js";
import { loadPersistentContext, saveCheckpoint } from "./context-engine.js";
import { generateNextGoal } from "./goal-generator.js";
import { diagnoseProjectRecovery } from "./recovery-engine.js";
import { DevRelayStore } from "./storage.js";
import { buildOptimizedContext } from "./token-optimizer.js";
import { runVerifiedCommand, validateTaskCompletionClaim } from "./verification-engine.js";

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

describe("Phase 5 — Final 10-Step Continuity Workflow & Large Repo Performance", () => {
  it("completes the full 10-step agent continuity workflow while preserving code and redacting secrets", () => {
    const root = makeTempDir("devrelay-p5-e2e-");
    const repo = path.join(root, "commerce-api");
    const dbPath = path.join(root, "devrelay.db");

    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "commerce-api",
        scripts: { test: 'node -e "console.log(\'all tests passed\')"', build: "tsc --noEmit" },
        dependencies: { express: "^5.0.0" },
        devDependencies: { typescript: "^5.8.0" },
      })
    );
    fs.writeFileSync(path.join(repo, "src/checkout.ts"), "export function checkout() { return 1; }\n");
    fs.writeFileSync(path.join(repo, "README.md"), "# Commerce API\n");
    fs.writeFileSync(path.join(repo, ".env"), "STRIPE_SECRET_KEY=sk_live_secretvalue1234567890\n");

    execFileSync("git", ["init", "-b", "main"], { cwd: repo, windowsHide: true });
    execFileSync("git", ["config", "user.email", "dev@devrelay.local"], { cwd: repo, windowsHide: true });
    execFileSync("git", ["config", "user.name", "DevRelay"], { cwd: repo, windowsHide: true });
    execFileSync("git", ["add", "package.json", "src/checkout.ts", "README.md"], {
      cwd: repo,
      windowsHide: true,
    });
    execFileSync("git", ["commit", "-m", "Initial commerce API"], { cwd: repo, windowsHide: true });

    const store = new DevRelayStore(dbPath);
    try {
      // Step 1 & 2: Register project & discover architecture
      const project = store.registerProject(repo);
      expect(project.stack.languages).toContain("TypeScript");
      expect(project.stack.frameworks).toContain("Express");
      expect(project.commands.some((c) => c.command === "npm test")).toBe(true);
      expect(store.getFileHashes(project.id).has(".env")).toBe(false);

      // Step 3: Agent A (Codex) receives optimized goal
      const initialCtx = saveCheckpoint(repo, {
        schemaVersion: "1.0.0",
        projectId: project.id,
        projectName: project.name,
        trigger: "manual",
        activeAgent: "codex",
        currentGoal: "Add idempotency key validation to src/checkout.ts",
        activePhase: 1,
        phaseName: "Checkout Hardening",
        completedTasks: [],
        unfinishedTasks: ["Add idempotency check in src/checkout.ts", "Add refund guard"],
        architectureDecisions: ["Store idempotency keys in SQLite"],
        safetyConstraints: ["Never expose Stripe keys."],
        relevantFiles: ["src/checkout.ts"],
        verificationResults: [],
        knownBlockers: [],
        exactNextAction: "Implement idempotency check in src/checkout.ts",
      });
      const codexPrompt = buildOptimizedContext({
        rootDir: repo,
        context: initialCtx,
        mode: "minimal",
      });
      expect(codexPrompt.safetyConstraintsPreserved).toBe(true);

      // Step 4: Agent A records progress and edits code (uncommitted)
      acquireWorkspaceLock(repo, project.id, "codex", "checkout idempotency");
      const updatedCode =
        "export function checkout(key: string) { if (!key) throw new Error('missing'); return 1; }\n";
      fs.writeFileSync(path.join(repo, "src/checkout.ts"), updatedCode);

      // Step 5: Agent A session is interrupted mid-task
      saveCheckpoint(repo, {
        ...initialCtx,
        trigger: "agent_interrupted",
        knownBlockers: ["Interrupted with leaked token sk-1234567890abcdefghijklmnop in stderr"],
        exactNextAction: "Verify idempotency check in src/checkout.ts and finish refund guard.",
      });

      // Step 6: DevRelay diagnoses interruption, preserves uncommitted work, generates compact recovery handoff
      const diagnosis = diagnoseProjectRecovery(repo, "gemini");
      expect(diagnosis.sessionConflictDetected).toBe(true);
      expect(diagnosis.uncommittedFilesPreserved).toContain("src/checkout.ts");
      releaseWorkspaceLock(repo, "codex");

      const handoff = createAgentHandoff({
        rootDir: repo,
        projectId: project.id,
        projectName: project.name,
        fromAgent: "codex",
        toAgent: "gemini",
        mode: "minimal",
        reason: "Codex interrupted at usage limit",
      });
      expect(handoff.markdown).not.toContain("sk-1234567890abcdefghijklmnop");
      expect(fs.readFileSync(path.join(repo, "src/checkout.ts"), "utf8")).toBe(updatedCode);

      // Step 7: Agent B (Gemini) resumes via MCP without full conversation history
      const mcpCtx = handleMcpRequest(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_project_context", arguments: { mode: "minimal" } },
        },
        repo
      );
      expect(JSON.stringify(mcpCtx?.result)).toContain("idempotency");

      // Step 8: Execute actual test command & verify evidence
      const run = runVerifiedCommand({
        rootDir: repo,
        command: "npm test",
        scope: "targeted",
      });
      expect(run.allowed).toBe(true);
      expect(run.record?.status).toBe("passed");

      const claim = validateTaskCompletionClaim({
        rootDir: repo,
        task: "Add idempotency check in src/checkout.ts",
        claimedByAgent: "gemini",
      });
      expect(claim.acceptedAsVerified).toBe(true);

      // Step 9: Update checkpoint with verified completion
      const latest = loadPersistentContext(repo)!;
      const verifiedCp = saveCheckpoint(repo, {
        ...latest,
        trigger: "test_complete",
        completedTasks: [...latest.completedTasks, "Add idempotency check in src/checkout.ts"],
        unfinishedTasks: ["Add refund guard"],
        verificationResults: [
          {
            command: run.record!.command,
            status: "passed",
            exitCode: 0,
            timestamp: run.record!.timestamp,
            summary: run.record!.outputExcerpt,
          },
        ],
        exactNextAction: "Implement refund guard in src/checkout.ts",
      });
      expect(verifiedCp.version).toBeGreaterThanOrEqual(3);

      // Step 10: Automatically generate next development goal
      const nextGoal = generateNextGoal({
        rootDir: repo,
        context: verifiedCp,
        discoveredCommands: project.commands,
      });
      expect(nextGoal.nextUnfinishedTasks[0]).toBe("Add refund guard");
      expect(nextGoal.requiredTests).toContain("npm test");
    } finally {
      store.close();
    }
  });

  it("handles large repositories (500 files) incrementally without rescanning unchanged files", () => {
    const root = makeTempDir("devrelay-p5-scale-");
    const repo = path.join(root, "large-mono");
    const dbPath = path.join(root, "scale.db");
    fs.mkdirSync(path.join(repo, "packages"), { recursive: true });

    for (let i = 0; i < 500; i++) {
      fs.writeFileSync(
        path.join(repo, "packages", `mod_${String(i).padStart(3, "0")}.ts`),
        `export const id_${i} = ${i};\n`
      );
    }

    const store = new DevRelayStore(dbPath);
    try {
      const initial = store.registerProject(repo);
      // 500 source files + auto-synced AGENTS.md & GEMINI.md = 502
      expect(initial.indexStats.totalFiles).toBe(502);
      expect(initial.indexStats.hashedFiles).toBe(502);

      // Second scan with 0 changes -> 0 files re-hashed, 502 cached
      const second = store.scanProject(initial.id);
      expect(second.indexStats.hashedFiles).toBe(0);
      expect(second.indexStats.unchangedFiles).toBe(502);

      // Edit 1 file -> only 1 file re-hashed, 501 cached
      const target = path.join(repo, "packages", "mod_250.ts");
      fs.writeFileSync(target, "export const id_250 = 9999;\n");
      const future = new Date(Date.now() + 5000);
      fs.utimesSync(target, future, future);

      const third = store.scanProject(initial.id);
      expect(third.indexStats.hashedFiles).toBe(1);
      expect(third.indexStats.unchangedFiles).toBe(501);
    } finally {
      store.close();
    }
  });
});
