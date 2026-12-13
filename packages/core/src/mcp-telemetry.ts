import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeFileAtomic } from "./context-engine.js";

export interface McpActivityEvent {
  id: string;
  timestamp: string;
  tool: string;
  projectPath: string;
  durationMs: number;
  estimatedTokens: number | null;
  status: "ok" | "error";
  detail: string;
}

export interface McpHealthCheckResult {
  ok: boolean;
  serverName: string | null;
  serverVersion: string | null;
  toolCount: number;
  latencyMs: number;
  error: string | null;
}

export function appendMcpActivity(rootDir: string, event: Omit<McpActivityEvent, "id" | "timestamp">): void {
  try {
    const logPath = path.join(rootDir, ".devrelay", "history", "mcp-activity.jsonl");
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    const record: McpActivityEvent = {
      id: `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      ...event,
    };
    fs.appendFileSync(logPath, `${JSON.stringify(record)}\n`, "utf8");
  } catch {
    // Non-fatal telemetry error
  }
}

export function readMcpActivity(rootDir: string, limit = 40): McpActivityEvent[] {
  const logPath = path.join(rootDir, ".devrelay", "history", "mcp-activity.jsonl");
  if (!fs.existsSync(logPath)) return [];
  try {
    const lines = fs.readFileSync(logPath, "utf8").split(/\r?\n/).filter(Boolean);
    return lines
      .slice(-limit)
      .reverse()
      .map((l) => JSON.parse(l) as McpActivityEvent);
  } catch {
    return [];
  }
}

/**
 * Performs a real live stdio JSON-RPC 2.0 handshake (`initialize` + `tools/list`)
 * against the compiled local DevRelay MCP server binary.
 */
export function pingLocalMcpServer(mcpBinPath: string, projectRoot = process.cwd()): McpHealthCheckResult {
  const started = Date.now();
  if (!fs.existsSync(mcpBinPath)) {
    return {
      ok: false,
      serverName: null,
      serverVersion: null,
      toolCount: 0,
      latencyMs: 0,
      error: `MCP binary not found at ${mcpBinPath}. Run npm run build:packages.`,
    };
  }

  const input =
    [
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    ].join("\n") + "\n";

  const proc = spawnSync(process.execPath, [mcpBinPath], {
    cwd: projectRoot,
    env: { ...process.env, DEVRELAY_PROJECT_ROOT: projectRoot },
    input,
    encoding: "utf8",
    windowsHide: true,
    timeout: 6000,
  });

  const latencyMs = Date.now() - started;
  if (proc.status !== 0) {
    return {
      ok: false,
      serverName: null,
      serverVersion: null,
      toolCount: 0,
      latencyMs,
      error: (proc.stderr || proc.stdout || "MCP process exited non-zero").trim(),
    };
  }

  try {
    const responses = proc.stdout
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { id: number; result?: Record<string, unknown> });

    const initInfo = (responses[0]?.result?.serverInfo ?? {}) as {
      name?: string;
      version?: string;
    };
    const tools = (responses[1]?.result?.tools ?? []) as unknown[];

    return {
      ok: Boolean(initInfo.name && tools.length >= 10),
      serverName: initInfo.name ?? null,
      serverVersion: initInfo.version ?? null,
      toolCount: tools.length,
      latencyMs,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      serverName: null,
      serverVersion: null,
      toolCount: 0,
      latencyMs,
      error: `Invalid MCP response: ${String(err)}`,
    };
  }
}

/**
 * Configures local MCP server entry for Claude Code (.mcp.json) or Gemini CLI (~/.gemini/settings.json)
 * non-destructively, preserving all unrelated servers and settings.
 */
export function configureJsonMcpClient(params: {
  client: "claude" | "gemini";
  projectRoot: string;
  mcpBinPath: string;
  approved: boolean;
  configPathOverride?: string;
}): { ok: boolean; configPath: string; message: string } {
  const configPath =
    params.configPathOverride ??
    (params.client === "claude"
      ? path.join(params.projectRoot, ".mcp.json")
      : path.join(os.homedir(), ".gemini", "settings.json"));

  if (!params.approved) {
    return {
      ok: false,
      configPath,
      message: `Explicit approval required before updating ${configPath}.`,
    };
  }

  let existing: Record<string, unknown> = {};
  if (fs.existsSync(configPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
    } catch {
      return {
        ok: false,
        configPath,
        message: `Refusing to overwrite malformed JSON at ${configPath}.`,
      };
    }
  }

  const servers =
    existing.mcpServers && typeof existing.mcpServers === "object"
      ? { ...(existing.mcpServers as Record<string, unknown>) }
      : {};

  servers.devrelay = {
    command: "node",
    args: [params.mcpBinPath.replace(/\\/g, "/")],
  };

  const next = { ...existing, mcpServers: servers };
  writeFileAtomic(configPath, JSON.stringify(next, null, 2));

  return {
    ok: true,
    configPath,
    message: `Configured devrelay MCP server in ${configPath} (unrelated settings preserved).`,
  };
}
