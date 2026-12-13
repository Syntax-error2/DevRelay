import fs from "node:fs";
import path from "node:path";
import { readWorkspaceLock } from "./agent-relay.js";
import {
  computeContextChecksum,
  type PersistentContext,
  PersistentContextSchema,
  renderCheckpointMarkdown,
  writeFileAtomic,
} from "./context-engine.js";
import { inspectGit } from "./git.js";
import { appendAuditLog } from "./safety-engine.js";

export interface RecoveryDiagnosis {
  interruptedSessionDetected: boolean;
  checkpointCorrupted: boolean;
  sessionConflictDetected: boolean;
  branchDiverged: boolean;
  uncommittedFilesCount: number;
  uncommittedFilesPreserved: string[];
  details: string[];
}

export interface RecoveryOutcome {
  recovered: boolean;
  restoredVersion: number | null;
  sourceFile: string | null;
  uncommittedWorkTouched: false; // Hard invariant: DevRelay NEVER discards/resets/stashes user changes
  message: string;
}

export function isCheckpointValid(ctx: PersistentContext): boolean {
  if (!ctx.checksum) return true;
  const { checksum, ...rest } = ctx;
  return computeContextChecksum(rest) === checksum;
}

export function diagnoseProjectRecovery(rootDir: string, currentAgent?: string): RecoveryDiagnosis {
  const details: string[] = [];
  const git = inspectGit(rootDir);
  const uncommittedFiles = [
    ...new Set([...git.stagedFiles, ...git.modifiedFiles, ...git.untrackedFiles]),
  ];

  // 1. Check workspace lock / conflict
  const lock = readWorkspaceLock(rootDir);
  const sessionConflictDetected = Boolean(lock && currentAgent && lock.agent !== currentAgent);
  if (sessionConflictDetected && lock) {
    details.push(`Active workspace lock held by "${lock.agent}" (PID ${lock.pid}).`);
  }

  // 2. Check checkpoint integrity
  const contextPath = path.join(rootDir, ".devrelay", "context.json");
  let checkpointCorrupted = false;
  let parsedContext: PersistentContext | null = null;

  if (fs.existsSync(contextPath)) {
    try {
      const candidate = PersistentContextSchema.parse(
        JSON.parse(fs.readFileSync(contextPath, "utf8"))
      );
      if (!isCheckpointValid(candidate)) {
        checkpointCorrupted = true;
        details.push("Checkpoint checksum mismatch in .devrelay/context.json.");
      } else {
        parsedContext = candidate;
      }
    } catch {
      checkpointCorrupted = true;
      details.push("Corrupted or unreadable JSON in .devrelay/context.json.");
    }
  }

  // 3. Interrupted session detection
  const interruptedSessionDetected = Boolean(
    parsedContext?.trigger === "agent_interrupted" ||
      (lock && !sessionConflictDetected) ||
      (uncommittedFiles.length > 0 && !parsedContext)
  );
  if (interruptedSessionDetected) {
    details.push(
      `Interrupted session signal detected (${uncommittedFiles.length} uncommitted file(s) preserved on disk).`
    );
  }

  // 4. Git branch divergence detection
  let branchDiverged = false;
  if (
    git.isGitRepo &&
    parsedContext?.gitSnapshot?.branch &&
    git.branch &&
    parsedContext.gitSnapshot.branch !== git.branch
  ) {
    branchDiverged = true;
    details.push(
      `Git branch diverged: checkpoint recorded "${parsedContext.gitSnapshot.branch}", current branch is "${git.branch}".`
    );
  }
  if (git.isGitRepo && git.ahead > 0 && git.behind > 0) {
    branchDiverged = true;
    details.push(`Git branch diverged from upstream (ahead ${git.ahead}, behind ${git.behind}).`);
  }

  return {
    interruptedSessionDetected,
    checkpointCorrupted,
    sessionConflictDetected,
    branchDiverged,
    uncommittedFilesCount: uncommittedFiles.length,
    uncommittedFilesPreserved: uncommittedFiles,
    details,
  };
}

/**
 * Recovers a corrupted `.devrelay/context.json` from the most recent valid versioned snapshot
 * in `.devrelay/history/` (or a specifically requested version).
 * NEVER touches, resets, stashes, or discards uncommitted user code.
 */
export function recoverCheckpoint(rootDir: string, targetVersion?: number): RecoveryOutcome {
  const histDir = path.join(rootDir, ".devrelay", "history");
  if (!fs.existsSync(histDir)) {
    return {
      recovered: false,
      restoredVersion: null,
      sourceFile: null,
      uncommittedWorkTouched: false,
      message: "No .devrelay/history/ directory found for checkpoint recovery.",
    };
  }

  const candidates = fs
    .readdirSync(histDir)
    .filter((f) => f.startsWith("checkpoint-v") && f.endsWith(".json"))
    .sort()
    .reverse();

  for (const fileName of candidates) {
    try {
      const parsed = PersistentContextSchema.parse(
        JSON.parse(fs.readFileSync(path.join(histDir, fileName), "utf8"))
      );
      if (!isCheckpointValid(parsed)) continue;
      if (targetVersion !== undefined && parsed.version !== targetVersion) continue;

      const baseDir = path.join(rootDir, ".devrelay");
      writeFileAtomic(path.join(baseDir, "context.json"), JSON.stringify(parsed, null, 2));
      writeFileAtomic(path.join(baseDir, "checkpoint.md"), renderCheckpointMarkdown(parsed));

      appendAuditLog(rootDir, {
        action: "recover_checkpoint",
        outcome: "recovered",
        actor: "recovery-engine",
        detail: `Restored checkpoint v${parsed.version} from ${fileName}; uncommitted user files untouched.`,
      });

      return {
        recovered: true,
        restoredVersion: parsed.version,
        sourceFile: fileName,
        uncommittedWorkTouched: false,
        message: `Recovered valid checkpoint v${parsed.version} from ${fileName} without touching working tree.`,
      };
    } catch {
      continue;
    }
  }

  return {
    recovered: false,
    restoredVersion: null,
    sourceFile: null,
    uncommittedWorkTouched: false,
    message:
      targetVersion !== undefined
        ? `No valid checkpoint v${targetVersion} found in .devrelay/history/.`
        : "No valid historical checkpoint snapshot found.",
  };
}
