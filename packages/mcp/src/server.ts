import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import {
  appendMcpActivity,
  buildOptimizedContext,
  checkExternalCheckpointStatus,
  type ContextMode,
  discoverCommands,
  ensureSyncedCanonicalState,
  generateNextGoal,
  inspectGit,
  loadCanonicalState,
  loadPersistentContext,
  MANDATORY_SAFETY_CONSTRAINTS,
  type PersistentContext,
  recordTokenSavings,
  saveCheckpoint,
  syncExternalCheckpoint,
} from "@devrelay/core";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export const MCP_TOOLS = [
  {
    name: "get_project_status",
    description: "Return compact active project status, Git state, active phase, and checkpoint version.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_current_goal",
    description: "Return the current actionable development goal and detected roadmap/task anomalies.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_next_task",
    description: "Return the exact next unfinished task and immediate next action.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_project_context",
    description: "Return a token-optimized continuation prompt scoped to the active project.",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["ultra", "minimal", "balanced", "deep"] },
        budget: { type: "number" },
      },
    },
  },
  {
    name: "get_constraints",
    description: "Return mandatory safety constraints and project-specific rules.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_verification",
    description: "Return recorded verification evidence from .devrelay/verification.json.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "report_progress",
    description: "Record observable agent progress and update next action in persistent memory.",
    inputSchema: {
      type: "object",
      properties: {
        summary: { type: "string" },
        nextAction: { type: "string" },
        agent: { type: "string" },
      },
      required: ["summary"],
    },
  },
  {
    name: "create_checkpoint",
    description: "Create an atomic versioned checkpoint in .devrelay/checkpoint.md and history/.",
    inputSchema: {
      type: "object",
      properties: {
        nextAction: { type: "string" },
        trigger: { type: "string" },
        agent: { type: "string" },
      },
    },
  },
  {
    name: "record_decision",
    description: "Persist an architecture decision into .devrelay/context.json and decisions.md.",
    inputSchema: {
      type: "object",
      properties: {
        decision: { type: "string" },
      },
      required: ["decision"],
    },
  },
  {
    name: "complete_task",
    description: "Mark a task completed (requires verification note or marks as agent-reported).",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string" },
        evidence: { type: "string" },
      },
      required: ["task"],
    },
  },
] as const;

function loadOrBootstrapContext(rootDir: string): PersistentContext {
  const existing = loadPersistentContext(rootDir);
  if (existing) return existing;
  const projectName = path.basename(path.resolve(rootDir));
  return saveCheckpoint(rootDir, {
    schemaVersion: "1.0.0",
    projectId: projectName.toLowerCase(),
    projectName,
    trigger: "manual",
    activeAgent: null,
    currentGoal: `Continue development on ${projectName}`,
    activePhase: 1,
    phaseName: "Active Development",
    completedTasks: [],
    unfinishedTasks: ["Inspect project and define next task"],
    architectureDecisions: [],
    safetyConstraints: [...MANDATORY_SAFETY_CONSTRAINTS],
    relevantFiles: [],
    verificationResults: [],
    knownBlockers: [],
    exactNextAction: "Inspect .devrelay/checkpoint.md and begin work.",
  });
}

export function handleMcpRequest(req: JsonRpcRequest, rootDir: string): JsonRpcResponse | null {
  const id = req.id ?? null;

  if (req.method === "notifications/initialized") {
    return null;
  }

  if (req.method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "devrelay-mcp", version: "0.3.0" },
      },
    };
  }

  if (req.method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: { tools: MCP_TOOLS },
    };
  }

  if (req.method === "tools/call") {
    const started = Date.now();
    const name = String(req.params?.name ?? "");
    const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
    const explicitRoot =
      typeof args.projectPath === "string" && args.projectPath.trim().length > 0
        ? path.resolve(args.projectPath.trim())
        : rootDir;
    const payload = callTool(name, args, explicitRoot);
    const estTok =
      payload && typeof payload === "object" && "tokenCount" in payload
        ? ((payload as { tokenCount?: { tokens?: number } }).tokenCount?.tokens ?? null)
        : null;
    appendMcpActivity(explicitRoot, {
      tool: name,
      projectPath: explicitRoot.replace(/\\/g, "/"),
      durationMs: Date.now() - started,
      estimatedTokens: estTok,
      status: "ok",
      detail: estTok ? `${estTok} est. tokens` : "completed",
    });
    return {
      jsonrpc: "2.0",
      id,
      result: {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      },
    };
  }

  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${req.method}` },
  };
}

function callTool(name: string, args: Record<string, unknown>, rootDir: string): unknown {
  const ctx0 = loadOrBootstrapContext(rootDir);
  const canonical =
    ensureSyncedCanonicalState(rootDir, ctx0.projectId, ctx0.projectName) ??
    loadCanonicalState(rootDir);
  const ctx = loadPersistentContext(rootDir) ?? ctx0;

  switch (name) {
    case "get_project_status": {
      const git = inspectGit(rootDir);
      const externalCheckpoint = checkExternalCheckpointStatus(rootDir);
      return {
        projectName: canonical?.projectName ?? ctx.projectName,
        rootPath: rootDir.replace(/\\/g, "/"),
        phaseId: canonical?.phaseId ?? `Phase ${ctx.activePhase}`,
        phaseStatus: canonical?.phaseStatus ?? "in_progress",
        activePhase: ctx.activePhase,
        phaseName: canonical?.phaseId ?? ctx.phaseName,
        checkpointVersion: canonical?.syncVersion ?? ctx.version,
        activeAgent: canonical?.activeAgent ?? ctx.activeAgent,
        unfinishedCount: (canonical?.pendingTasks ?? ctx.unfinishedTasks).length,
        completedCount: (canonical?.completedTasks ?? ctx.completedTasks).length,
        verification: canonical?.verification ?? null,
        externalCheckpoint: {
          status: externalCheckpoint.status,
          placeholderDetected: externalCheckpoint.placeholderDetected,
          trackedSource: externalCheckpoint.trackedSource,
        },
        git: {
          isGitRepo: git.isGitRepo,
          branch: git.branch,
          commitShort: git.commitShort,
          isDirty: git.isDirty,
          changedCount:
            git.modifiedFiles.length + git.stagedFiles.length + git.untrackedFiles.length,
        },
        exactNextAction: canonical?.exactNextAction ?? ctx.exactNextAction,
      };
    }

    case "sync_external_checkpoint": {
      const approved = Boolean(args.approved);
      const sourcePath = args.sourcePath ? String(args.sourcePath) : undefined;
      const strategy = args.strategy as "prefer_external" | "merge" | "keep_local" | undefined;
      return syncExternalCheckpoint({
        rootDir,
        projectId: ctx.projectId,
        projectName: ctx.projectName,
        sourcePath,
        approved,
        strategy: strategy ?? "merge",
      });
    }

    case "get_current_goal": {
      const goal = generateNextGoal({
        rootDir,
        context: ctx,
        discoveredCommands: discoverCommands(rootDir),
      });
      return {
        objective: goal.objective,
        scope: goal.scope,
        nextUnfinishedTasks: goal.nextUnfinishedTasks,
        requiredTests: goal.requiredTests,
        anomalies: goal.anomalies,
      };
    }

    case "get_next_task": {
      const next = canonical?.exactNextAction ?? ctx.exactNextAction ?? ctx.unfinishedTasks[0];
      return {
        phaseId: canonical?.phaseId ?? `Phase ${ctx.activePhase}`,
        phaseStatus: canonical?.phaseStatus ?? "in_progress",
        nextTask: next,
        exactNextAction: next,
        relevantFiles: ctx.relevantFiles.slice(0, 8),
      };
    }

    case "get_project_context": {
      const mode = (args.mode as ContextMode | undefined) ?? "minimal";
      const budget = typeof args.budget === "number" ? args.budget : undefined;
      const pkg = buildOptimizedContext({
        rootDir,
        context: ctx,
        mode,
        customBudget: budget,
      });
      recordTokenSavings(rootDir, {
        mode: pkg.mode,
        rawEstimatedTokens: pkg.rawTokenCount.tokens,
        optimizedEstimatedTokens: pkg.tokenCount.tokens,
        reductionPercent: pkg.reductionPercent,
        source: "mcp",
      });
      return {
        mode: pkg.mode,
        tokenCount: pkg.tokenCount,
        reductionPercent: pkg.reductionPercent,
        safetyConstraintsPreserved: pkg.safetyConstraintsPreserved,
        prompt: pkg.prompt,
      };
    }

    case "get_constraints": {
      const constraintsPath = path.join(rootDir, ".devrelay", "constraints.md");
      const fileText = fs.existsSync(constraintsPath)
        ? fs.readFileSync(constraintsPath, "utf8")
        : "";
      return {
        mandatory: MANDATORY_SAFETY_CONSTRAINTS,
        projectConstraints: ctx.safetyConstraints,
        constraintsMarkdown: fileText,
      };
    }

    case "get_verification": {
      const vPath = path.join(rootDir, ".devrelay", "verification.json");
      const runs = fs.existsSync(vPath)
        ? JSON.parse(fs.readFileSync(vPath, "utf8"))
        : { runs: [] };
      return runs;
    }

    case "report_progress": {
      const summary = String(args.summary ?? "").trim();
      const nextAction = args.nextAction ? String(args.nextAction) : ctx.exactNextAction;
      const agent = args.agent ? String(args.agent) : ctx.activeAgent;
      const updated = saveCheckpoint(rootDir, {
        ...ctx,
        activeAgent: agent,
        trigger: "task_complete",
        exactNextAction: nextAction,
        completedTasks: summary ? [...ctx.completedTasks, `[reported] ${summary}`] : ctx.completedTasks,
      });
      return { checkpointVersion: updated.version, updatedAt: updated.updatedAt };
    }

    case "create_checkpoint": {
      const updated = saveCheckpoint(rootDir, {
        ...ctx,
        trigger: "manual",
        activeAgent: args.agent ? String(args.agent) : ctx.activeAgent,
        exactNextAction: args.nextAction ? String(args.nextAction) : ctx.exactNextAction,
      });
      return {
        checkpointVersion: updated.version,
        updatedAt: updated.updatedAt,
        checksum: updated.checksum,
      };
    }

    case "record_decision": {
      const decision = String(args.decision ?? "").trim();
      const updated = saveCheckpoint(rootDir, {
        ...ctx,
        trigger: "manual",
        architectureDecisions: [...ctx.architectureDecisions, decision],
      });
      const decisionsPath = path.join(rootDir, ".devrelay", "decisions.md");
      fs.appendFileSync(decisionsPath, `\n- ${decision} (${updated.updatedAt})\n`, "utf8");
      return { recorded: true, totalDecisions: updated.architectureDecisions.length };
    }

    case "complete_task": {
      const task = String(args.task ?? "").trim();
      const evidence = args.evidence ? String(args.evidence).trim() : "";
      const remaining = ctx.unfinishedTasks.filter(
        (t) => t.toLowerCase() !== task.toLowerCase()
      );
      const label = evidence ? `${task} (evidence: ${evidence})` : `${task} [agent-reported, unverified]`;
      const updated = saveCheckpoint(rootDir, {
        ...ctx,
        trigger: "task_complete",
        completedTasks: [...ctx.completedTasks, label],
        unfinishedTasks: remaining,
        exactNextAction: remaining[0] ?? "Verify completed work and prepare next phase.",
      });
      return {
        completed: task,
        verified: Boolean(evidence),
        remainingTasks: remaining.length,
        checkpointVersion: updated.version,
      };
    }

    default:
      return { error: `Unknown tool: ${name}` };
  }
}

export function startStdioMcpServer(rootDir: string): void {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const req = JSON.parse(trimmed) as JsonRpcRequest;
      const res = handleMcpRequest(req, rootDir);
      if (res) {
        process.stdout.write(`${JSON.stringify(res)}\n`);
      }
    } catch (err) {
      process.stdout.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: `Parse error: ${String(err)}` },
        })}\n`
      );
    }
  });
}
