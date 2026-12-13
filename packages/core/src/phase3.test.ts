import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { executeCli } from "../../cli/src/cli.js";
import { handleMcpRequest, MCP_TOOLS } from "../../mcp/src/server.js";
import {
  acquireWorkspaceLock,
  createAgentHandoff,
  releaseWorkspaceLock,
  syncAgentInstructionFile,
} from "./agent-relay.js";
import { saveCheckpoint } from "./context-engine.js";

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

describe("Phase 3 — AI Agent Integration, CLI & Local MCP Server", () => {
  it("preserves existing instruction files, enforces workspace locks, relays Codex -> Gemini & Gemini Neon, runs CLI commands, and serves all 10 MCP tools", async () => {
    const root = makeTempDir("devrelay-p3-");
    const repo = path.join(root, "relay-app");
    const dbPath = path.join(root, "devrelay.db");
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "relay-app", scripts: { test: "vitest run" } })
    );
    fs.writeFileSync(path.join(repo, "src/index.ts"), "export const ok = true;\n");
    // Pre-existing user AGENTS.md that MUST remain intact
    fs.writeFileSync(path.join(repo, "AGENTS.md"), "# Custom Team Rules\n- Never break public API.\n");

    // 1. Non-destructive instruction file sync
    const synced = syncAgentInstructionFile(repo, "codex", "relay-app");
    expect(synced.preservedExisting).toBe(true);
    const agentsMd = fs.readFileSync(path.join(repo, "AGENTS.md"), "utf8");
    expect(agentsMd).toContain("Never break public API.");
    expect(agentsMd).toContain("DEVRELAY:MANAGED:START");

    // 2. Workspace lock prevents concurrent conflicting modifications
    const lock1 = acquireWorkspaceLock(repo, "p3", "codex", "implementing auth");
    expect(lock1.ok).toBe(true);
    const lock2 = acquireWorkspaceLock(repo, "p3", "gemini", "concurrent edit");
    expect(lock2.ok).toBe(false);
    expect(releaseWorkspaceLock(repo, "codex")).toBe(true);

    // 3. Shared context & Codex -> Gemini + Gemini Neon manual fallback handoff
    saveCheckpoint(repo, {
      schemaVersion: "1.0.0",
      projectId: "p3",
      projectName: "relay-app",
      trigger: "agent_interrupted",
      activeAgent: "codex",
      currentGoal: "Finish OAuth PKCE callback",
      activePhase: 3,
      phaseName: "Agent Integration",
      completedTasks: ["Added PKCE verifier"],
      unfinishedTasks: ["Handle callback token exchange", "Add unit tests"],
      architectureDecisions: ["Store PKCE verifier in memory only"],
      safetyConstraints: ["Never log OAuth tokens."],
      relevantFiles: ["src/index.ts"],
      verificationResults: [],
      knownBlockers: [],
      exactNextAction: "Implement callback token exchange in src/index.ts",
    });

    const handoff = createAgentHandoff({
      rootDir: repo,
      projectId: "p3",
      projectName: "relay-app",
      fromAgent: "codex",
      toAgent: "gemini-neon",
      mode: "minimal",
      reason: "Codex usage limit reached",
    });
    expect(fs.existsSync(handoff.handoffFilePath)).toBe(true);
    expect(handoff.fallbackMode).toBe("manual_prompt");
    expect(handoff.optimizedContext.safetyConstraintsPreserved).toBe(true);
    expect(fs.existsSync(path.join(repo, "GEMINI.md"))).toBe(true);

    // 4. Global CLI commands
    const initRes = await executeCli(["init"], repo, dbPath);
    expect(initRes.exitCode).toBe(0);
    const statusRes = await executeCli(["status"], repo, dbPath);
    expect(statusRes.exitCode).toBe(0);
    expect(statusRes.stdout).toContain("relay-app");
    const nextRes = await executeCli(["next"], repo, dbPath);
    expect(nextRes.stdout).toContain("Handle callback token exchange");
    const ctxRes = await executeCli(["context", "--budget", "600"], repo, dbPath);
    expect(ctxRes.exitCode).toBe(0);
    expect(ctxRes.stdout).toContain("DevRelay Continuation Context");
    const resumeRes = await executeCli(["resume", "--agent", "gemini"], repo, dbPath);
    expect(resumeRes.exitCode).toBe(0);
    const handoffCli = await executeCli(["handoff", "--from", "codex", "--to", "gemini"], repo, dbPath);
    expect(handoffCli.exitCode).toBe(0);
    const doctorRes = await executeCli(["doctor"], repo, dbPath);
    expect(doctorRes.exitCode).toBe(0);
    const histRes = await executeCli(["history"], repo, dbPath);
    expect(histRes.stdout).toContain("v1");

    // 5. Local MCP server (all 10 tools)
    const listRes = handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }, repo);
    expect(MCP_TOOLS).toHaveLength(10);
    expect((listRes?.result as { tools: unknown[] }).tools).toHaveLength(10);

    const statusTool = handleMcpRequest(
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_project_status" } },
      repo
    );
    expect(JSON.stringify(statusTool?.result)).toContain("relay-app");

    const decisionTool = handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "record_decision", arguments: { decision: "Use stdio JSON-RPC for MCP" } },
      },
      repo
    );
    expect(JSON.stringify(decisionTool?.result)).toContain("recorded");

    const completeTool = handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "complete_task",
          arguments: { task: "Handle callback token exchange", evidence: "vitest passed" },
        },
      },
      repo
    );
    const completePayload = JSON.parse(
      (completeTool?.result as { content: Array<{ text: string }> }).content[0].text
    ) as { verified: boolean; remainingTasks: number };
    expect(completePayload.verified).toBe(true);
    expect(completePayload.remainingTasks).toBe(1);
  });
});
