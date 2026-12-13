import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { executeCli } from "../../cli/src/cli.js";
import { handleMcpRequest } from "../../mcp/src/server.js";
import { saveCheckpoint } from "./context-engine.js";
import {
  appendMcpActivity,
  configureJsonMcpClient,
  pingLocalMcpServer,
  readMcpActivity,
} from "./mcp-telemetry.js";
import { buildRepoSymbolMap, extractSymbolsFromSource } from "./repo-map.js";
import { diffCheckpoints, loadCheckpointVersion, suggestTargetedTests } from "./smart-verify.js";
import { DevRelayStore } from "./storage.js";
import { buildOptimizedContext } from "./token-optimizer.js";
import {
  auditContextForSecrets,
  loadTokenSavingsSummary,
  recordTokenSavings,
} from "./token-savings.js";
import {
  createAgentWorktree,
  listGitWorktrees,
  removeAgentWorktree,
} from "./worktree-manager.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function baseContext(projectId: string, projectName: string) {
  return {
    schemaVersion: "1.0.0",
    projectId,
    projectName,
    activePhase: 1,
    phaseName: "Foundation",
    currentGoal: `Develop ${projectName}`,
    activeAgent: "codex" as string | null,
    completedTasks: [] as string[],
    unfinishedTasks: ["Finish implementation"],
    architectureDecisions: ["Local-first architecture"],
    safetyConstraints: [] as string[],
    relevantFiles: [] as string[],
    verificationResults: [] as Array<{
      command: string;
      status: "passed" | "failed" | "skipped" | "unverified" | "agent_reported";
      exitCode: number | null;
      durationMs: number;
      timestamp: string;
      summary: string;
      outputExcerpt: string;
    }>,
    knownBlockers: [] as string[],
    exactNextAction: "Continue implementation",
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("DevRelay v0.3.0 — All 7 System Upgrades", () => {
  it("1. Live MCP telemetry, JSON MCP client config preservation, and live stdio MCP ping", () => {
    const root = makeTempDir("devrelay-v030-mcp-");
    const dbPath = path.join(root, "devrelay.db");
    const repo = path.join(root, "app");
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src/auth.ts"), "export function verifyToken() { return true; }\n");

    const store = new DevRelayStore(dbPath);
    try {
      store.registerProject(repo);

      // Call MCP tool -> logs activity into .devrelay/history/mcp-activity.jsonl
      const res = handleMcpRequest(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_project_status", arguments: { projectPath: repo } },
        },
        repo
      );
      expect(res?.error).toBeUndefined();

      appendMcpActivity(repo, {
        tool: "get_constraints",
        projectPath: repo,
        durationMs: 4,
        estimatedTokens: 40,
        status: "ok",
        detail: "Fetched constraints",
      });
      const log = readMcpActivity(repo, 10);
      expect(log.length).toBeGreaterThanOrEqual(2);
      expect(log.some((e) => e.tool === "get_project_status")).toBe(true);

      // Configure Claude .mcp.json while preserving unrelated keys
      const mcpJsonPath = path.join(repo, ".mcp.json");
      fs.writeFileSync(
        mcpJsonPath,
        JSON.stringify({ mcpServers: { existingServer: { command: "echo", args: ["ok"] } } })
      );
      const mcpDist = path.resolve(process.cwd(), "packages/mcp/dist/bin.js");
      const cfgRes = configureJsonMcpClient({
        client: "claude",
        projectRoot: repo,
        mcpBinPath: mcpDist,
        approved: true,
        configPathOverride: mcpJsonPath,
      });
      expect(cfgRes.ok).toBe(true);
      const parsedCfg = JSON.parse(fs.readFileSync(mcpJsonPath, "utf8"));
      expect(parsedCfg.mcpServers.existingServer.command).toBe("echo");
      expect(parsedCfg.mcpServers.devrelay.command).toBe("node");

      // Live stdio ping against compiled MCP server
      if (fs.existsSync(mcpDist)) {
        const ping = pingLocalMcpServer(mcpDist, repo);
        expect(ping.ok).toBe(true);
        expect(ping.toolCount).toBeGreaterThanOrEqual(10);
      }
    } finally {
      store.close();
    }
  });

  it("2. Symbol-aware repo map extracts multi-language symbols and injects into optimized context", () => {
    const root = makeTempDir("devrelay-v030-map-");
    const dbPath = path.join(root, "devrelay.db");
    const repo = path.join(root, "polyglot");
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(repo, "src/service.ts"),
      "export interface UserRecord { id: string }\nexport async function createSession(id: string) { return id; }\nexport class AuthEngine {}\n"
    );
    fs.writeFileSync(
      path.join(repo, "src/lib.rs"),
      "pub struct Indexer {}\npub fn scan_workspace() {}\n"
    );
    fs.writeFileSync(
      path.join(repo, "src/worker.py"),
      "class JobRunner:\n    pass\ndef dispatch_task():\n    return True\n"
    );

    const tsSyms = extractSymbolsFromSource(
      "src/service.ts",
      fs.readFileSync(path.join(repo, "src/service.ts"), "utf8")
    );
    expect(tsSyms.map((s) => s.name)).toEqual(
      expect.arrayContaining(["UserRecord", "createSession", "AuthEngine"])
    );

    const store = new DevRelayStore(dbPath);
    try {
      const project = store.registerProject(repo);
      const map = buildRepoSymbolMap(repo);
      const totalSymbols = map.entries.reduce((acc, e) => acc + e.symbols.length, 0);
      expect(totalSymbols).toBeGreaterThanOrEqual(7);
      expect(fs.existsSync(path.join(repo, ".devrelay/cache/repo-map.json"))).toBe(true);

      const ctx = saveCheckpoint(repo, {
        ...baseContext(project.id, project.name),
        trigger: "manual",
        exactNextAction: "Extend AuthEngine",
      });
      const opt = buildOptimizedContext({
        context: ctx,
        mode: "balanced",
        rootDir: repo,
      });
      expect(opt.prompt).toContain("## Symbol Repo Map");
      expect(opt.prompt).toContain("AuthEngine");
    } finally {
      store.close();
    }
  });

  it("3. Managed Git worktrees create, list, and safely remove isolated agent branches", () => {
    const root = makeTempDir("devrelay-v030-wt-");
    const repo = path.join(root, "repo");
    fs.mkdirSync(repo, { recursive: true });
    fs.writeFileSync(path.join(repo, "README.md"), "# Worktree Test\n");
    execSync("git init -b main", { cwd: repo, stdio: "ignore" });
    execSync('git config user.email "test@devrelay.local"', { cwd: repo, stdio: "ignore" });
    execSync('git config user.name "DevRelay Test"', { cwd: repo, stdio: "ignore" });
    execSync("git add README.md", { cwd: repo, stdio: "ignore" });
    execSync('git commit -m "initial"', { cwd: repo, stdio: "ignore" });

    const created = createAgentWorktree({
      rootDir: repo,
      agentName: "gemini",
      branchName: "devrelay/gemini-test",
    });
    expect(created.ok).toBe(true);
    expect(fs.existsSync(created.worktreePath)).toBe(true);

    const listed = listGitWorktrees(repo);
    expect(listed.length).toBe(2);
    expect(listed.some((w) => w.branch === "devrelay/gemini-test")).toBe(true);

    const removed = removeAgentWorktree(repo, created.worktreePath);
    expect(removed.ok).toBe(true);
    expect(listGitWorktrees(repo).length).toBe(1);
  });

  it("4 & 5. Smart targeted test suggestions + checkpoint diff between versions", () => {
    const root = makeTempDir("devrelay-v030-diff-");
    const dbPath = path.join(root, "devrelay.db");
    const repo = path.join(root, "app");
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src/parser.ts"), "export const parse = () => 1;\n");
    fs.writeFileSync(path.join(repo, "src/parser.test.ts"), "export {};\n");
    fs.writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "app", scripts: { test: "vitest run" }, devDependencies: { vitest: "^3.0.0" } })
    );

    const store = new DevRelayStore(dbPath);
    try {
      const project = store.registerProject(repo);

      const suggestions = suggestTargetedTests(repo, ["src/parser.ts"], [
        "src/parser.ts",
        "src/parser.test.ts",
      ]);
      expect(suggestions.length).toBeGreaterThanOrEqual(1);
      expect(suggestions[0]?.suggestedCommand).toContain("src/parser.test.ts");

      const v1 = saveCheckpoint(repo, {
        ...baseContext(project.id, project.name),
        trigger: "manual",
        completedTasks: ["Task A"],
        unfinishedTasks: ["Task B"],
        exactNextAction: "Do Task B",
      });
      const v2 = saveCheckpoint(repo, {
        ...baseContext(project.id, project.name),
        trigger: "task_complete",
        completedTasks: ["Task A", "Task B"],
        unfinishedTasks: [],
        exactNextAction: "Run full regression",
      });

      const loaded1 = loadCheckpointVersion(repo, v1.version);
      const loaded2 = loadCheckpointVersion(repo, v2.version);
      expect(loaded1).not.toBeNull();
      expect(loaded2).not.toBeNull();
      const diff = diffCheckpoints(loaded1!, loaded2!);
      expect(diff.addedCompletedTasks).toContain("Task B");
      expect(diff.resolvedUnfinishedTasks).toContain("Task B");
      expect(diff.nextActionChanged).toBe(true);
    } finally {
      store.close();
    }
  });

  it("6 & 7. Cumulative token-savings ledger, custom secret redaction audit, and CLI v0.3.0 commands", async () => {
    const root = makeTempDir("devrelay-v030-cli-");
    const dbPath = path.join(root, "devrelay.db");
    const repo = path.join(root, "app");
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src/index.ts"), "export function main() { return 42; }\n");

    const store = new DevRelayStore(dbPath);
    try {
      store.registerProject(repo);
    } finally {
      store.close();
    }

    // Record token savings
    recordTokenSavings(repo, {
      mode: "minimal",
      source: "cli",
      rawEstimatedTokens: 5000,
      optimizedEstimatedTokens: 600,
      reductionPercent: 88,
    });
    const summary = loadTokenSavingsSummary(repo);
    expect(summary.totalGenerations).toBe(1);
    expect(summary.cumulativeSavedEstimatedTokens).toBe(4400);

    // Pre-handoff secret audit (built-in + custom regex)
    const audit = auditContextForSecrets(
      "Use key sk-1234567890abcdefghijklmnop and CORP_SECRET_9988776655",
      ["CORP_SECRET_[0-9]+"]
    );
    expect(audit.clean).toBe(false);
    expect(audit.totalRedactions).toBe(2);
    expect(audit.redactedPreview).not.toContain("sk-1234567890abcdefghijklmnop");
    expect(audit.redactedPreview).not.toContain("CORP_SECRET_9988776655");

    // CLI commands: map, context, savings
    const mapRes = await executeCli(["map"], repo, dbPath);
    expect(mapRes.exitCode).toBe(0);
    expect(mapRes.stdout).toContain("main");

    const ctxRes = await executeCli(["context", "--budget", "1000"], repo, dbPath);
    expect(ctxRes.exitCode).toBe(0);

    const savRes = await executeCli(["savings"], repo, dbPath);
    expect(savRes.exitCode).toBe(0);
    expect(savRes.stdout).toContain("2");
  });
});
