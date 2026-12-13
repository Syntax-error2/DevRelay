import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const tempDirs: string[] = [];
const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const CLI_BIN = path.join(REPO_ROOT, "packages/cli/dist/bin.js");
const MCP_BIN = path.join(REPO_ROOT, "packages/mcp/dist/bin.js");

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

describe("Real-World Subprocess Integration — Compiled CLI, Stdio MCP Server, Codex & Gemini Continuity", () => {
  it("runs compiled devrelay CLI and stdio MCP server as real OS subprocesses for Codex <-> Gemini handoff", () => {
    expect(fs.existsSync(CLI_BIN)).toBe(true);
    expect(fs.existsSync(MCP_BIN)).toBe(true);

    const workspace = makeTempDir("devrelay-real-int-");
    const repo = path.join(workspace, "demo-service");
    const isolatedAppData = path.join(workspace, "appdata");
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.mkdirSync(isolatedAppData, { recursive: true });

    fs.writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "demo-service", scripts: { test: "node -e \"console.log('ok')\"" } })
    );
    fs.writeFileSync(path.join(repo, "src/server.ts"), "export const port = 3000;\n");
    fs.writeFileSync(path.join(repo, "AGENTS.md"), "# Existing Codex Rules\n- Keep handlers pure.\n");
    fs.writeFileSync(path.join(repo, "GEMINI.md"), "# Existing Gemini Rules\n- Prefer TypeScript strict mode.\n");

    execFileSync("git", ["init", "-b", "main"], { cwd: repo, windowsHide: true });
    execFileSync("git", ["config", "user.email", "dev@devrelay.local"], { cwd: repo, windowsHide: true });
    execFileSync("git", ["config", "user.name", "DevRelay"], { cwd: repo, windowsHide: true });
    execFileSync("git", ["add", "."], { cwd: repo, windowsHide: true });
    execFileSync("git", ["commit", "-m", "Initial commit"], { cwd: repo, windowsHide: true });

    const env = { ...process.env, LOCALAPPDATA: isolatedAppData, DEVRELAY_PROJECT_ROOT: repo };

    // 1. Real compiled CLI subprocess: init, status, context, handoff (Codex -> Gemini & Gemini Neon)
    const runCliSub = (args: string[]) =>
      spawnSync(process.execPath, [CLI_BIN, ...args], {
        cwd: repo,
        env,
        encoding: "utf8",
        windowsHide: true,
      });

    const initOut = runCliSub(["init"]);
    expect(initOut.status).toBe(0);
    expect(initOut.stdout).toContain("Initialized DevRelay memory");

    // Existing AGENTS.md & GEMINI.md user rules must remain intact
    expect(fs.readFileSync(path.join(repo, "AGENTS.md"), "utf8")).toContain("Keep handlers pure.");
    expect(fs.readFileSync(path.join(repo, "GEMINI.md"), "utf8")).toContain("Prefer TypeScript strict mode.");

    const handoffOut = runCliSub(["handoff", "--from", "codex", "--to", "gemini", "--budget", "800"]);
    expect(handoffOut.status).toBe(0);
    expect(handoffOut.stdout).toContain("Created handoff handoff-codex-to-gemini");

    const neonOut = runCliSub(["handoff", "--from", "codex", "--to", "gemini-neon", "--budget", "600"]);
    expect(neonOut.status).toBe(0);
    expect(neonOut.stdout).toContain("manual_prompt");

    const ctxOut = runCliSub(["context", "--budget", "700"]);
    expect(ctxOut.status).toBe(0);
    expect(ctxOut.stdout).toContain("Safety Constraints (Mandatory");

    // 2. Real compiled MCP stdio server subprocess: initialize -> tools/list -> tools/call
    const rpcInput = [
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "get_project_context", arguments: { mode: "minimal" } },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "record_decision", arguments: { decision: "Verified real stdio MCP transport" } },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "create_checkpoint", arguments: { agent: "gemini", nextAction: "Proceed to verification" } },
      }),
    ].join("\n") + "\n";

    const mcpProc = spawnSync(process.execPath, [MCP_BIN], {
      cwd: repo,
      env,
      input: rpcInput,
      encoding: "utf8",
      windowsHide: true,
    });

    expect(mcpProc.status).toBe(0);
    const responses = mcpProc.stdout
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { id: number; result?: Record<string, unknown> });

    expect(responses).toHaveLength(5);
    expect((responses[1].result as { tools: unknown[] }).tools).toHaveLength(10);
    expect(JSON.stringify(responses[2].result)).toContain("demo-service");
    expect(JSON.stringify(responses[3].result)).toContain("recorded");
    expect(JSON.stringify(responses[4].result)).toContain("checkpointVersion");
  });
});
