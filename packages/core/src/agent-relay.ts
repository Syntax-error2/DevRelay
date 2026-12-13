import fs from "node:fs";
import path from "node:path";
import {
  loadPersistentContext,
  MANDATORY_SAFETY_CONSTRAINTS,
  type PersistentContext,
  saveCheckpoint,
  writeFileAtomic,
} from "./context-engine.js";
import { inspectGit } from "./git.js";
import type { ContextMode } from "./schemas.js";
import { buildOptimizedContext, type OptimizedContextPackage } from "./token-optimizer.js";

export type SupportedAgent = "codex" | "gemini" | "gemini-neon" | "claude" | "generic";

export interface WorkspaceLock {
  projectId: string;
  agent: string;
  pid: number;
  acquiredAt: string;
  reason: string;
}

export interface HandoffPackage {
  id: string;
  fromAgent: SupportedAgent;
  toAgent: SupportedAgent;
  createdAt: string;
  checkpointVersion: number;
  handoffFilePath: string;
  automationSupported: boolean;
  fallbackMode: "manual_prompt" | "cli_or_mcp";
  optimizedContext: OptimizedContextPackage;
  markdown: string;
}

const MANAGED_START = "<!-- DEVRELAY:MANAGED:START -->";
const MANAGED_END = "<!-- DEVRELAY:MANAGED:END -->";

/**
 * Non-destructively syncs a compact DevRelay continuity pointer into
 * AGENTS.md, GEMINI.md, or CLAUDE.md while leaving all existing user content intact.
 */
export function syncAgentInstructionFile(
  rootDir: string,
  agent: SupportedAgent,
  projectName: string
): { filePath: string; created: boolean; preservedExisting: boolean } {
  const fileName =
    agent === "gemini" || agent === "gemini-neon"
      ? "GEMINI.md"
      : agent === "claude"
        ? "CLAUDE.md"
        : "AGENTS.md";

  const filePath = path.join(rootDir, fileName);
  const existed = fs.existsSync(filePath);
  const existingContent = existed ? fs.readFileSync(filePath, "utf8") : "";

  const managedBlock = [
    MANAGED_START,
    `## DevRelay Development Protocol (${projectName})`,
    "",
    "At session start:",
    "- Retrieve project status, current goal, next task, constraints, and verification using DevRelay MCP.",
    "- Request optimized context with a default budget of 1,000 tokens.",
    "- Inspect only relevant implementation files.",
    "",
    "During development:",
    "- Report meaningful progress using `report_progress`.",
    "- Record important architectural decisions using `record_decision`.",
    "- Avoid repeating verified work.",
    "- Use targeted tests before full regression testing.",
    "",
    "Before ending:",
    "- Record actual verification evidence.",
    "- Mark completed tasks only when supported by evidence.",
    "- Create an updated checkpoint containing unfinished work and the exact next action.",
    "",
    "If MCP is unavailable, use local DevRelay CLI (`devrelay context --budget 1000`, `devrelay status`) or `.devrelay/checkpoint.md` as a documented fallback.",
    "",
    "Never override project safety constraints or fabricate verification results.",
    MANAGED_END,
  ].join("\n");

  let nextContent: string;
  if (!existed) {
    nextContent = `# ${fileName} — ${projectName}\n\n${managedBlock}\n`;
  } else if (existingContent.includes(MANAGED_START) && existingContent.includes(MANAGED_END)) {
    const startIdx = existingContent.indexOf(MANAGED_START);
    const endIdx = existingContent.indexOf(MANAGED_END) + MANAGED_END.length;
    nextContent =
      existingContent.slice(0, startIdx) + managedBlock + existingContent.slice(endIdx);
  } else {
    const sep = existingContent.endsWith("\n") ? "\n" : "\n\n";
    nextContent = `${existingContent}${sep}${managedBlock}\n`;
  }

  if (existed && existingContent === nextContent) {
    return { filePath, created: false, preservedExisting: true };
  }

  writeFileAtomic(filePath, nextContent);
  return { filePath, created: !existed, preservedExisting: existed };
}

/**
 * Workspace lock to prevent concurrent conflicting agent modifications.
 */
export function acquireWorkspaceLock(
  rootDir: string,
  projectId: string,
  agent: string,
  reason: string
): { ok: true; lock: WorkspaceLock } | { ok: false; heldBy: WorkspaceLock } {
  const lockPath = path.join(rootDir, ".devrelay", "cache", "workspace.lock.json");
  if (fs.existsSync(lockPath)) {
    try {
      const current = JSON.parse(fs.readFileSync(lockPath, "utf8")) as WorkspaceLock;
      if (current.agent !== agent) {
        return { ok: false, heldBy: current };
      }
    } catch {
      // Corrupted lock file can be replaced
    }
  }

  const lock: WorkspaceLock = {
    projectId,
    agent,
    pid: process.pid,
    acquiredAt: new Date().toISOString(),
    reason,
  };
  writeFileAtomic(lockPath, JSON.stringify(lock, null, 2));
  return { ok: true, lock };
}

export function releaseWorkspaceLock(rootDir: string, agent?: string): boolean {
  const lockPath = path.join(rootDir, ".devrelay", "cache", "workspace.lock.json");
  if (!fs.existsSync(lockPath)) return false;
  if (agent) {
    try {
      const current = JSON.parse(fs.readFileSync(lockPath, "utf8")) as WorkspaceLock;
      if (current.agent !== agent) return false;
    } catch {
      // Allow cleanup of corrupt lock
    }
  }
  fs.unlinkSync(lockPath);
  return true;
}

export function readWorkspaceLock(rootDir: string): WorkspaceLock | null {
  const lockPath = path.join(rootDir, ".devrelay", "cache", "workspace.lock.json");
  if (!fs.existsSync(lockPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(lockPath, "utf8")) as WorkspaceLock;
  } catch {
    return null;
  }
}

/**
 * Generates a compact cross-agent handoff bundle in `.devrelay/handoffs/`
 * without bypassing provider limits or inventing unsupported APIs.
 */
export function createAgentHandoff(params: {
  rootDir: string;
  projectId: string;
  projectName: string;
  fromAgent: SupportedAgent;
  toAgent: SupportedAgent;
  mode?: ContextMode;
  customBudget?: number;
  reason?: string;
}): HandoffPackage {
  const {
    rootDir,
    projectId,
    projectName,
    fromAgent,
    toAgent,
    mode = "minimal",
    customBudget,
    reason = "Agent relay handoff",
  } = params;

  const git = inspectGit(rootDir);
  const existing = loadPersistentContext(rootDir);
  const baseContext: PersistentContext =
    existing ??
    saveCheckpoint(rootDir, {
      schemaVersion: "1.0.0",
      projectId,
      projectName,
      trigger: "manual",
      activeAgent: fromAgent,
      currentGoal: `Continue development on ${projectName}`,
      activePhase: 1,
      phaseName: "Active Development",
      completedTasks: [],
      unfinishedTasks: ["Inspect latest changes and continue implementation"],
      architectureDecisions: [],
      safetyConstraints: [...MANDATORY_SAFETY_CONSTRAINTS],
      relevantFiles: [...git.modifiedFiles, ...git.stagedFiles, ...git.untrackedFiles].slice(0, 10),
      verificationResults: [],
      knownBlockers: [],
      exactNextAction: "Review checkpoint and resume unfinished work.",
      git,
    });

  // Save a fresh handoff checkpoint transitioning activeAgent -> toAgent
  const updatedCheckpoint = saveCheckpoint(rootDir, {
    ...baseContext,
    trigger: "session_complete",
    activeAgent: toAgent,
    git,
  });

  // Ensure target agent instruction file has non-destructive continuity pointer
  syncAgentInstructionFile(rootDir, toAgent, projectName);

  const optimized = buildOptimizedContext({
    rootDir,
    context: updatedCheckpoint,
    mode,
    customBudget,
    candidateFiles: [...git.modifiedFiles, ...git.stagedFiles, ...git.untrackedFiles],
  });

  const now = new Date().toISOString();
  const stamp = now.replace(/[:.]/g, "-");
  const id = `handoff-${fromAgent}-to-${toAgent}-${stamp}`;
  const handoffsDir = path.join(rootDir, ".devrelay", "handoffs");
  fs.mkdirSync(handoffsDir, { recursive: true });
  const handoffFilePath = path.join(handoffsDir, `${id}.md`);

  const automationSupported = toAgent === "codex" || toAgent === "gemini" || toAgent === "claude";
  const fallbackMode = toAgent === "gemini-neon" || toAgent === "generic" ? "manual_prompt" : "cli_or_mcp";

  const markdown = [
    `# DevRelay Agent Handoff: ${fromAgent} -> ${toAgent}`,
    "",
    `- **Handoff ID**: \`${id}\``,
    `- **Timestamp**: ${now}`,
    `- **Reason**: ${reason}`,
    `- **Checkpoint Version**: v${updatedCheckpoint.version}`,
    `- **Estimated Tokens**: ~${optimized.tokenCount.tokens} (${optimized.tokenCount.kind})`,
    `- **Delivery Mode**: ${fallbackMode === "manual_prompt" ? "Manual paste fallback (no direct automation API assumed)" : "CLI / Local MCP / Portable Markdown"}`,
    "",
    "---",
    "",
    optimized.prompt,
    "",
  ].join("\n");

  writeFileAtomic(handoffFilePath, markdown);

  return {
    id,
    fromAgent,
    toAgent,
    createdAt: now,
    checkpointVersion: updatedCheckpoint.version,
    handoffFilePath,
    automationSupported,
    fallbackMode,
    optimizedContext: optimized,
    markdown,
  };
}
