import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildOptimizedContext,
  buildRepoSymbolMap,
  checkExternalCheckpointStatus,
  type ContextMode,
  createAgentHandoff,
  createAgentWorktree,
  detectInstalledAgents,
  DevRelayStore,
  diffCheckpoints,
  discoverExternalCheckpoints,
  ensureSyncedCanonicalState,
  generateNextGoal,
  initializeProjectMemory,
  listCheckpointHistory,
  listGitWorktrees,
  loadCheckpointVersion,
  loadPersistentContext,
  loadTokenSavingsSummary,
  MANDATORY_SAFETY_CONSTRAINTS,
  pingLocalMcpServer,
  readWorkspaceLock,
  recordTokenSavings,
  removeAgentWorktree,
  saveCheckpoint,
  type SupportedAgent,
  syncAgentInstructionFile,
  syncExternalCheckpoint,
} from "@devrelay/core";

export const CLI_VERSION = "0.3.0";

const HELP_TEXT = `DevRelay CLI v${CLI_VERSION} — Universal AI Development Continuity Toolkit

Usage: devrelay <command> [options]

Commands:
  init                                  Initialize .devrelay/ memory & agent pointers
  add [path]                            Register repository in local SQLite store
  scan                                  Run incremental SHA-256 repository scan
  status                                Show project, Git, checkpoint & external sync status
  import [file] [--approve]             Discover & import existing checkpoint doc (e.g. docs/qa/DEVELOPMENT_CHECKPOINT.md)
  sync [--approve] [--strategy <mode>]  Synchronize external checkpoint changes (merge | prefer_external | keep_local)
  goal                                  Generate next actionable goal in .devrelay/goals.md
  next                                  Print exact next unfinished task
  checkpoint [--message "..."]          Create atomic versioned checkpoint
  context [--mode <m>] [--budget <n>]   Generate token-optimized continuation prompt
  resume --agent <agent> [--budget <n>] Generate resume prompt for codex, gemini, gemini-neon, claude
  handoff --from <a> --to <b>           Create cross-agent handoff bundle in .devrelay/handoffs/
  verify [--cmd "<cmd>"]                Run approved verification command
  watch [--once]                        Watch repository for incremental changes
  history                               List versioned checkpoints
  diff <v1> <v2>                        Show side-by-side checkpoint diff between two versions
  map [--refresh]                       Build or inspect deterministic symbol-aware repo map
  savings                               Show cumulative estimated token savings ledger
  worktree <list|add|remove>            Manage isolated Git worktrees for parallel agents
  mcp-ping                              Run live stdio JSON-RPC health ping against local MCP server
  export [--out <file>]                 Export portable Markdown context package
  doctor                                Check Node.js, SQLite DB, and workspace health

Options:
  -h, --help                            Show this help message
  -v, --version                         Show CLI version`;

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export function defaultDbPath(): string {
  const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), ".devrelay");
  return path.join(localAppData, "DevRelay", "devrelay.db");
}

function parseFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  const prefix = `${flag}=`;
  const eq = args.find((a) => a.startsWith(prefix));
  return eq ? eq.slice(prefix.length) : undefined;
}

export async function executeCli(
  argv: string[],
  cwd: string,
  dbPath = defaultDbPath()
): Promise<CliResult> {
  const [command = "status", ...rest] = argv;
  if (command === "--version" || command === "-v" || command === "version") {
    return { exitCode: 0, stdout: `devrelay v${CLI_VERSION}`, stderr: "" };
  }
  if (
    command === "--help" ||
    command === "-h" ||
    command === "help" ||
    rest.includes("--help") ||
    rest.includes("-h")
  ) {
    return { exitCode: 0, stdout: HELP_TEXT, stderr: "" };
  }

  const out: string[] = [];
  const err: string[] = [];

  const store = new DevRelayStore(dbPath);
  try {
    const resolvedCwd = path.resolve(cwd).replace(/\\/g, "/");
    const findCurrentProject = () =>
      store
        .listProjects()
        .find((p) => p.rootPath.toLowerCase() === resolvedCwd.toLowerCase());

    switch (command) {
      case "init": {
        const project = store.registerProject(cwd);
        initializeProjectMemory(project);
        syncAgentInstructionFile(cwd, "codex", project.name);
        syncAgentInstructionFile(cwd, "gemini", project.name);
        const candidates = discoverExternalCheckpoints(cwd);
        out.push(`Initialized DevRelay memory for ${project.name} (${project.rootPath})`);
        out.push(`Stack: ${project.stack.frameworks.join(", ") || project.stack.languages.join(", ") || "Generic"}`);
        if (candidates.length > 0) {
          out.push(
            `Discovered existing checkpoint: ${candidates[0].relativePath} — run \`devrelay import --approve\` to synchronize.`
          );
        }
        break;
      }

      case "import":
      case "sync": {
        const project = findCurrentProject() ?? store.registerProject(cwd);
        const positionalSource =
          command === "import" && rest[0] && !rest[0].startsWith("-") ? rest[0] : parseFlag(rest, "--source");
        const approved = rest.includes("--approve") || rest.includes("--yes") || rest.includes("-y");
        const strategyArg = parseFlag(rest, "--strategy") as
          | "prefer_external"
          | "merge"
          | "keep_local"
          | undefined;

        const res = syncExternalCheckpoint({
          rootDir: project.rootPath,
          projectId: project.id,
          projectName: project.name,
          sourcePath: positionalSource,
          approved,
          strategy: strategyArg ?? "merge",
        });

        out.push(res.message);
        if (res.parsed) {
          out.push(`Source: ${res.parsed.sourcePath} (SHA-256 ${res.parsed.sourceSha256.slice(0, 12)})`);
          out.push(`Phase: ${res.parsed.phaseLabel}`);
          if (res.parsed.latestFullSuiteTest) {
            out.push(
              `Latest Full-Suite Verification: ${res.parsed.latestFullSuiteTest.passedTests} passing tests` +
                (res.parsed.latestFullSuiteTest.assertions !== null
                  ? ` / ${res.parsed.latestFullSuiteTest.assertions.toLocaleString("en-US")} assertions`
                  : "")
            );
          }
          out.push(`Next Action: ${res.parsed.exactNextAction}`);
        }
        if (res.conflictDetected) {
          out.push(`Conflict detected: resolved via "${res.resolutionApplied}" (original file untouched).`);
        }
        if (!res.sourcePath) {
          return { exitCode: 1, stdout: out.join("\n"), stderr: "No external checkpoint found." };
        }
        break;
      }

      case "add": {
        const target = rest[0] ? path.resolve(cwd, rest[0]) : cwd;
        const project = store.registerProject(target);
        out.push(`Registered project "${project.name}" (${project.id}) at ${project.rootPath}`);
        out.push(`Indexed ${project.indexStats.totalFiles} files (${project.indexStats.hashedFiles} hashed).`);
        break;
      }

      case "scan": {
        const project = findCurrentProject() ?? store.registerProject(cwd);
        const updated = store.scanProject(project.id);
        out.push(
          `Scanned ${updated.name}: ${updated.indexStats.totalFiles} files (${updated.indexStats.hashedFiles} hashed, ${updated.indexStats.unchangedFiles} cached, ${updated.indexStats.removedFiles} removed) in ${updated.indexStats.durationMs}ms.`
        );
        break;
      }

      case "status": {
        const project = findCurrentProject() ?? store.registerProject(cwd);
        const canonical = ensureSyncedCanonicalState(project.rootPath, project.id, project.name);
        const ctx = loadPersistentContext(project.rootPath);
        const lock = readWorkspaceLock(project.rootPath);
        const extStatus = checkExternalCheckpointStatus(project.rootPath);
        out.push(`Project: ${project.name} (${project.rootPath})`);
        out.push(
          `Git: ${project.git.isGitRepo ? `${project.git.branch ?? "HEAD"} · ${project.git.commitShort ?? "unborn"} · ${project.git.isDirty ? "dirty" : "clean"}` : "not a git repo"}`
        );
        out.push(`Stack: ${[...project.stack.frameworks, ...project.stack.languages].join(", ") || "Generic"}`);
        out.push(
          `Phase: ${canonical ? `${canonical.phaseId} (${canonical.phaseStatus})` : ctx ? `Phase ${ctx.activePhase}: ${ctx.phaseName}` : "placeholder/none"}`
        );
        out.push(`Checkpoint: ${ctx ? `v${ctx.version}` : "placeholder/none"}`);
        if (canonical?.verification) {
          out.push(`Verification: ${canonical.verification.summary} [${canonical.verification.provenance}]`);
        }
        out.push(`Next Action: ${canonical?.exactNextAction ?? ctx?.exactNextAction ?? "Run `devrelay import --approve` or `devrelay goal`."}`);
        if (extStatus.trackedSource) {
          out.push(`External Checkpoint: ${extStatus.trackedSource} (${extStatus.status})`);
        }
        if (lock) {
          out.push(`Workspace Lock: HELD by ${lock.agent} (PID ${lock.pid}) since ${lock.acquiredAt}`);
        }
        break;
      }

      case "agents": {
        const agents = detectInstalledAgents();
        out.push("Detected AI Coding Agents:");
        for (const a of agents) {
          out.push(
            `- ${a.label}: ${a.installed ? "detected" : "not installed"} | mode=${a.integrationMode} | mcp=${a.mcpConfigured ? "configured" : "not configured"} — ${a.diagnostics}`
          );
        }
        break;
      }

      case "map": {
        const project = findCurrentProject() ?? store.registerProject(cwd);
        const symMap = buildRepoSymbolMap(project.rootPath);
        out.push(`Symbol Repo Map (${symMap.entries.length} files / ${symMap.totalFilesScanned} scanned):`);
        out.push(symMap.compactMarkdown || "No exported symbols extracted.");
        break;
      }

      case "savings": {
        const project = findCurrentProject() ?? store.registerProject(cwd);
        const s = loadTokenSavingsSummary(project.rootPath);
        out.push(`Token Savings Ledger (${project.name} — estimated tokens):`);
        out.push(`- Generations: ${s.totalGenerations}`);
        out.push(`- Cumulative Saved: ~${s.cumulativeSavedEstimatedTokens.toLocaleString("en-US")} est. tokens (${s.averageReductionPercent}% avg reduction)`);
        break;
      }

      case "diff": {
        const project = findCurrentProject() ?? store.registerProject(cwd);
        const v1 = Number.parseInt(rest[0] ?? "1", 10);
        const v2 = Number.parseInt(rest[1] ?? "2", 10);
        const c1 = loadCheckpointVersion(project.rootPath, v1);
        const c2 = loadCheckpointVersion(project.rootPath, v2);
        if (!c1 || !c2) {
          err.push(`Could not load checkpoints v${v1} and v${v2} from .devrelay/history/.`);
          return { exitCode: 1, stdout: out.join("\n"), stderr: err.join("\n") };
        }
        const d = diffCheckpoints(c1, c2);
        out.push(`Checkpoint Diff v${d.fromVersion} -> v${d.toVersion}`);
        out.push(`- Goal changed: ${d.goalChanged}`);
        out.push(`- Next action changed: ${d.nextActionChanged}`);
        if (d.addedCompletedTasks.length) out.push(`- Completed (+): ${d.addedCompletedTasks.join("; ")}`);
        if (d.addedDecisions.length) out.push(`- Decisions (+): ${d.addedDecisions.join("; ")}`);
        if (d.verificationDelta.length) out.push(`- Verification (+): ${d.verificationDelta.join("; ")}`);
        break;
      }

      case "worktree": {
        const project = findCurrentProject() ?? store.registerProject(cwd);
        const sub = rest[0] ?? "list";
        if (sub === "list") {
          const wts = listGitWorktrees(project.rootPath);
          if (wts.length === 0) out.push("No Git worktrees found (or non-Git repo).");
          for (const w of wts) {
            out.push(`${w.isMain ? "[main] " : "       "}${w.branch ?? "detached"} -> ${w.path}`);
          }
        } else if (sub === "add") {
          const agent = rest[1] ?? "gemini";
          const branch = rest[2] ?? `devrelay/${agent}`;
          const res = createAgentWorktree({ rootDir: project.rootPath, agentName: agent, branchName: branch });
          out.push(res.message);
          if (!res.ok) return { exitCode: 1, stdout: out.join("\n"), stderr: res.message };
        } else if (sub === "remove" && rest[1]) {
          const res = removeAgentWorktree(project.rootPath, rest[1], rest.includes("--force"));
          out.push(res.message);
          if (!res.ok) return { exitCode: 1, stdout: out.join("\n"), stderr: res.message };
        }
        break;
      }

      case "mcp-ping": {
        const mcpBin = path.resolve(import.meta.dirname, "../../mcp/dist/bin.js");
        const health = pingLocalMcpServer(mcpBin, cwd);
        if (health.ok) {
          out.push(`MCP HEALTHY: ${health.serverName} v${health.serverVersion} (${health.toolCount} tools, ${health.latencyMs}ms)`);
        } else {
          err.push(`MCP UNHEALTHY: ${health.error}`);
          return { exitCode: 1, stdout: out.join("\n"), stderr: err.join("\n") };
        }
        break;
      }

      case "goal": {
        const project = findCurrentProject() ?? store.registerProject(cwd);
        ensureSyncedCanonicalState(project.rootPath, project.id, project.name);
        const ctx = ensureContext(project.rootPath, project.id, project.name);
        const goal = generateNextGoal({
          rootDir: project.rootPath,
          context: ctx,
          discoveredCommands: project.commands,
        });
        fs.writeFileSync(path.join(project.rootPath, ".devrelay", "goals.md"), goal.markdown, "utf8");
        out.push(goal.markdown);
        break;
      }

      case "next": {
        const project = findCurrentProject() ?? store.registerProject(cwd);
        const canonical = ensureSyncedCanonicalState(project.rootPath, project.id, project.name);
        const ctx = ensureContext(project.rootPath, project.id, project.name);
        out.push(canonical?.exactNextAction ?? ctx.unfinishedTasks[0] ?? ctx.exactNextAction);
        break;
      }

      case "checkpoint": {
        const project = findCurrentProject() ?? store.registerProject(cwd);
        const existing = ensureContext(project.rootPath, project.id, project.name);
        const message = parseFlag(rest, "--message") ?? existing.exactNextAction;
        const cp = saveCheckpoint(project.rootPath, {
          ...existing,
          trigger: "manual",
          exactNextAction: message,
        });
        out.push(`Saved checkpoint v${cp.version} -> .devrelay/checkpoint.md`);
        break;
      }

      case "context": {
        const project = findCurrentProject() ?? store.registerProject(cwd);
        ensureSyncedCanonicalState(project.rootPath, project.id, project.name);
        const ctx = ensureContext(project.rootPath, project.id, project.name);
        const budgetStr = parseFlag(rest, "--budget");
        const modeArg = (parseFlag(rest, "--mode") as ContextMode | undefined) ?? "minimal";
        const customBudget = budgetStr ? Number.parseInt(budgetStr, 10) : undefined;
        const pkg = buildOptimizedContext({
          rootDir: project.rootPath,
          context: ctx,
          mode: modeArg,
          customBudget: Number.isFinite(customBudget) ? customBudget : undefined,
        });
        recordTokenSavings(project.rootPath, {
          mode: pkg.mode,
          rawEstimatedTokens: pkg.rawTokenCount.tokens,
          optimizedEstimatedTokens: pkg.tokenCount.tokens,
          reductionPercent: pkg.reductionPercent,
          source: "cli",
        });
        out.push(pkg.prompt);
        out.push(
          `\n[DevRelay: ~${pkg.tokenCount.tokens} ${pkg.tokenCount.kind} tokens, ${pkg.reductionPercent}% reduction]`
        );
        break;
      }

      case "resume": {
        const agent = (parseFlag(rest, "--agent") as SupportedAgent | undefined) ?? "generic";
        const modeArg = (parseFlag(rest, "--mode") as ContextMode | undefined) ?? "minimal";
        const budgetStr = parseFlag(rest, "--budget");
        const customBudget = budgetStr ? Number.parseInt(budgetStr, 10) : undefined;
        const project = findCurrentProject() ?? store.registerProject(cwd);
        const ctx = ensureContext(project.rootPath, project.id, project.name);
        syncAgentInstructionFile(project.rootPath, agent, project.name);
        const pkg = buildOptimizedContext({
          rootDir: project.rootPath,
          context: ctx,
          mode: modeArg,
          customBudget: Number.isFinite(customBudget) ? customBudget : undefined,
        });
        out.push(`# Resume Prompt for ${agent}`);
        out.push(pkg.prompt);
        break;
      }

      case "handoff": {
        const fromAgent = (parseFlag(rest, "--from") as SupportedAgent | undefined) ?? "codex";
        const toAgent = (parseFlag(rest, "--to") as SupportedAgent | undefined) ?? "gemini";
        const budgetStr = parseFlag(rest, "--budget");
        const customBudget = budgetStr ? Number.parseInt(budgetStr, 10) : undefined;
        const project = findCurrentProject() ?? store.registerProject(cwd);
        const handoff = createAgentHandoff({
          rootDir: project.rootPath,
          projectId: project.id,
          projectName: project.name,
          fromAgent,
          toAgent,
          customBudget: Number.isFinite(customBudget) ? customBudget : undefined,
        });
        out.push(`Created handoff ${handoff.id} -> ${handoff.handoffFilePath}`);
        out.push(`Delivery mode: ${handoff.fallbackMode} (~${handoff.optimizedContext.tokenCount.tokens} est. tokens)`);
        break;
      }

      case "verify": {
        const project = findCurrentProject() ?? store.registerProject(cwd);
        const explicitCmd = parseFlag(rest, "--cmd");
        const cmd =
          explicitCmd ?? project.commands.find((c) => c.kind === "test")?.command;
        if (!cmd) {
          err.push("No test command discovered. Pass --cmd \"<command>\" explicitly.");
          return { exitCode: 1, stdout: out.join("\n"), stderr: err.join("\n") };
        }
        const started = Date.now();
        try {
          const output = execSync(cmd, { cwd: project.rootPath, encoding: "utf8", stdio: "pipe" });
          out.push(`VERIFIED PASSED (${Date.now() - started}ms): ${cmd}`);
          out.push(output.slice(-800));
        } catch (e: unknown) {
          err.push(`VERIFIED FAILED (${Date.now() - started}ms): ${cmd}`);
          err.push(String(e));
          return { exitCode: 1, stdout: out.join("\n"), stderr: err.join("\n") };
        }
        break;
      }

      case "watch": {
        const project = findCurrentProject() ?? store.registerProject(cwd);
        out.push(`Watching ${project.rootPath} for incremental changes (press Ctrl+C to stop)...`);
        const watcher = fs.watch(project.rootPath, { recursive: true }, (_ev, filename) => {
          if (!filename || filename.includes(".git") || filename.includes(".devrelay")) return;
          store.scanProject(project.id);
        });
        if (rest.includes("--once")) {
          watcher.close();
          out.push("Watch check completed (--once).");
        }
        break;
      }

      case "doctor": {
        const project = findCurrentProject();
        out.push(`DevRelay Doctor`);
        out.push(`- Node.js: ${process.version}`);
        out.push(`- Platform: ${process.platform} (${process.arch})`);
        out.push(`- SQLite DB: ${dbPath}`);
        out.push(`- Registered Projects: ${store.listProjects().length}`);
        out.push(`- Current Directory Registered: ${project ? `yes (${project.name})` : "no"}`);
        out.push(`- .devrelay/ Memory Present: ${fs.existsSync(path.join(cwd, ".devrelay")) ? "yes" : "no"}`);
        break;
      }

      case "history": {
        const project = findCurrentProject() ?? store.registerProject(cwd);
        const history = listCheckpointHistory(project.rootPath);
        if (history.length === 0) {
          out.push("No versioned checkpoints in .devrelay/history/ yet.");
        } else {
          for (const item of history) {
            out.push(`v${item.version} [${item.trigger}] ${item.updatedAt} — ${item.exactNextAction}`);
          }
        }
        break;
      }

      case "export": {
        const project = findCurrentProject() ?? store.registerProject(cwd);
        const ctx = ensureContext(project.rootPath, project.id, project.name);
        const pkg = buildOptimizedContext({
          rootDir: project.rootPath,
          context: ctx,
          mode: "balanced",
        });
        const outFile = parseFlag(rest, "--out");
        if (outFile) {
          fs.writeFileSync(path.resolve(cwd, outFile), pkg.prompt, "utf8");
          out.push(`Exported portable Markdown context package to ${outFile}`);
        } else {
          out.push(pkg.prompt);
        }
        break;
      }

      default:
        err.push(`Unknown command: ${command}`);
        return { exitCode: 1, stdout: out.join("\n"), stderr: err.join("\n") };
    }

    return { exitCode: 0, stdout: out.join("\n"), stderr: err.join("\n") };
  } finally {
    store.close();
  }
}

export async function runCli(argv: string[], cwd: string): Promise<number> {
  const res = await executeCli(argv, cwd);
  if (res.stdout) console.log(res.stdout);
  if (res.stderr) console.error(res.stderr);
  return res.exitCode;
}

function ensureContext(rootDir: string, projectId: string, projectName: string) {
  return (
    loadPersistentContext(rootDir) ??
    saveCheckpoint(rootDir, {
      schemaVersion: "1.0.0",
      projectId,
      projectName,
      trigger: "manual",
      activeAgent: null,
      currentGoal: `Develop and verify ${projectName}`,
      activePhase: 1,
      phaseName: "Active Development",
      completedTasks: [],
      unfinishedTasks: ["Define next task"],
      architectureDecisions: [],
      safetyConstraints: [...MANDATORY_SAFETY_CONSTRAINTS],
      relevantFiles: [],
      verificationResults: [],
      knownBlockers: [],
      exactNextAction: "Review project status and define next task.",
    })
  );
}
