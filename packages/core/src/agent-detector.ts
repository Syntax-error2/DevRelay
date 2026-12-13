import { execFileSync } from "node:child_process";

export interface AgentIntegrationStatus {
  agent: "codex" | "gemini" | "gemini-neon" | "claude";
  label: string;
  installed: boolean;
  version: string | null;
  mcpConfigured: boolean;
  integrationMode: "cli_and_mcp" | "manual_handoff" | "not_installed";
  diagnostics: string;
}

function runQuiet(cmd: string, args: string[]): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(cmd, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      shell: process.platform === "win32",
      timeout: 5000,
    }).trim();
    return { ok: true, stdout, stderr: "" };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: String(e.stdout ?? "").trim(),
      stderr: String(e.stderr ?? e.message ?? "").trim(),
    };
  }
}

export function detectInstalledAgents(): AgentIntegrationStatus[] {
  const isWin = process.platform === "win32";
  const codexBin = isWin ? "codex.cmd" : "codex";
  const geminiBin = isWin ? "gemini.cmd" : "gemini";
  const claudeBin = isWin ? "claude.cmd" : "claude";

  // 1. Codex CLI + MCP check
  const codexVer = runQuiet(codexBin, ["--version"]);
  let codexMcpConfigured = false;
  let codexDiag = "Codex CLI not detected on PATH.";
  if (codexVer.ok) {
    const mcpList = runQuiet(codexBin, ["mcp", "list"]);
    codexMcpConfigured = mcpList.ok && /\bdevrelay\b/i.test(mcpList.stdout);
    codexDiag = codexMcpConfigured
      ? `Codex CLI (${codexVer.stdout}) detected with devrelay MCP registered.`
      : `Codex CLI (${codexVer.stdout}) detected; devrelay MCP not yet registered. Run: codex mcp add devrelay -- node <path-to-packages/mcp/dist/bin.js>`;
  }

  // 2. Gemini CLI check
  const geminiVer = runQuiet(geminiBin, ["--version"]);
  const geminiStatus: AgentIntegrationStatus = geminiVer.ok
    ? {
        agent: "gemini",
        label: "Gemini CLI",
        installed: true,
        version: geminiVer.stdout,
        mcpConfigured: false,
        integrationMode: "cli_and_mcp",
        diagnostics: `Gemini CLI (${geminiVer.stdout}) detected. Configure mcpServers in ~/.gemini/settings.json.`,
      }
    : {
        agent: "gemini",
        label: "Gemini CLI",
        installed: false,
        version: null,
        mcpConfigured: false,
        integrationMode: "not_installed",
        diagnostics: "Gemini CLI not detected on PATH. Use GEMINI.md + manual continuation prompts.",
      };

  // 3. Gemini Neon — honest capability disclosure (manual handoff fallback unless documented API present)
  const neonStatus: AgentIntegrationStatus = {
    agent: "gemini-neon",
    label: "Gemini Neon",
    installed: true,
    version: null,
    mcpConfigured: false,
    integrationMode: "manual_handoff",
    diagnostics:
      "Manual prompt handoff workflow active (no direct Gemini Neon automation API assumed).",
  };

  // 4. Claude Code CLI
  const claudeVer = runQuiet(claudeBin, ["--version"]);
  const claudeStatus: AgentIntegrationStatus = claudeVer.ok
    ? {
        agent: "claude",
        label: "Claude Code",
        installed: true,
        version: claudeVer.stdout,
        mcpConfigured: false,
        integrationMode: "cli_and_mcp",
        diagnostics: `Claude Code (${claudeVer.stdout}) detected. Configure .mcp.json for local MCP.`,
      }
    : {
        agent: "claude",
        label: "Claude Code",
        installed: false,
        version: null,
        mcpConfigured: false,
        integrationMode: "not_installed",
        diagnostics: "Claude Code CLI not detected on PATH.",
      };

  return [
    {
      agent: "codex",
      label: "Codex",
      installed: codexVer.ok,
      version: codexVer.ok ? codexVer.stdout : null,
      mcpConfigured: codexMcpConfigured,
      integrationMode: codexVer.ok ? "cli_and_mcp" : "not_installed",
      diagnostics: codexDiag,
    },
    geminiStatus,
    neonStatus,
    claudeStatus,
  ];
}

export function registerCodexMcpServer(params: {
  mcpBinPath: string;
  approved: boolean;
}): { ok: boolean; message: string } {
  if (!params.approved) {
    return {
      ok: false,
      message: "User authorization required before registering DevRelay MCP server in Codex.",
    };
  }
  const codexBin = process.platform === "win32" ? "codex.cmd" : "codex";
  const res = runQuiet(codexBin, [
    "mcp",
    "add",
    "devrelay",
    "--",
    "node",
    params.mcpBinPath,
  ]);
  if (res.ok) {
    return {
      ok: true,
      message: `Registered devrelay MCP server in Codex (${params.mcpBinPath}).`,
    };
  }
  return {
    ok: false,
    message: `Codex MCP registration failed: ${res.stderr || res.stdout}`,
  };
}
