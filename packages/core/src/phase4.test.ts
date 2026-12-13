import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acquireWorkspaceLock } from "./agent-relay.js";
import { loadPersistentContext, saveCheckpoint } from "./context-engine.js";
import { diagnoseProjectRecovery, recoverCheckpoint } from "./recovery-engine.js";
import {
  analyzeCommandSafety,
  DEFAULT_SAFETY_POLICY,
  readAuditLog,
  redactSecrets,
} from "./safety-engine.js";
import { buildOptimizedContext } from "./token-optimizer.js";
import {
  loadVerificationLedger,
  runVerifiedCommand,
  validateTaskCompletionClaim,
} from "./verification-engine.js";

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

describe("Phase 4 — Verification, Recovery & Safety", () => {
  it("recovers from simulated interruption and corrupted checkpoint while preserving uncommitted work, rejects unverified claims, blocks unauthorized commands, redacts secrets, and records real verification evidence", () => {
    const repo = makeTempDir("devrelay-p4-");
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src/app.ts"), "export const v = 1;\n");

    execFileSync("git", ["init", "-b", "main"], { cwd: repo, windowsHide: true });
    execFileSync("git", ["config", "user.email", "dev@devrelay.local"], { cwd: repo, windowsHide: true });
    execFileSync("git", ["config", "user.name", "DevRelay"], { cwd: repo, windowsHide: true });
    execFileSync("git", ["add", "src/app.ts"], { cwd: repo, windowsHide: true });
    execFileSync("git", ["commit", "-m", "initial"], { cwd: repo, windowsHide: true });

    // Create uncommitted user work that MUST NEVER be touched
    const uncommittedContent = "export const v = 2; // important uncommitted work\n";
    fs.writeFileSync(path.join(repo, "src/app.ts"), uncommittedContent);

    // 1. Save valid v1 checkpoint, then simulate agent interruption + lock
    const cp1 = saveCheckpoint(repo, {
      schemaVersion: "1.0.0",
      projectId: "p4",
      projectName: "SafeApp",
      trigger: "agent_interrupted",
      activeAgent: "codex",
      currentGoal: "Harden payment webhook with DATABASE_URL=postgres://user:pass@prod/db",
      activePhase: 4,
      phaseName: "Verification & Safety",
      completedTasks: ["Added signature check"],
      unfinishedTasks: ["Add replay protection"],
      architectureDecisions: [],
      safetyConstraints: ["Never touch production DB."],
      relevantFiles: ["src/app.ts"],
      verificationResults: [],
      knownBlockers: ["API key leaked in log: sk-abcdefghijklmnopqrstuvwxyz123456"],
      exactNextAction: "Add replay protection in src/app.ts",
    });
    expect(cp1.version).toBe(1);
    acquireWorkspaceLock(repo, "p4", "codex", "interrupted run");

    // 2. Reject unsupported task completion claim before any verification run
    const rejected = validateTaskCompletionClaim({
      rootDir: repo,
      task: "Add replay protection",
      claimedByAgent: "codex",
    });
    expect(rejected.acceptedAsVerified).toBe(false);
    expect(rejected.status).toBe("agent_reported");

    // 3. Corrupt the active checkpoint file and diagnose + recover
    fs.writeFileSync(path.join(repo, ".devrelay/context.json"), "{ corrupted json !!!", "utf8");
    const diagnosis = diagnoseProjectRecovery(repo, "gemini");
    expect(diagnosis.checkpointCorrupted).toBe(true);
    expect(diagnosis.sessionConflictDetected).toBe(true);
    expect(diagnosis.uncommittedFilesPreserved).toContain("src/app.ts");

    const recovery = recoverCheckpoint(repo);
    expect(recovery.recovered).toBe(true);
    expect(recovery.restoredVersion).toBe(1);
    expect(recovery.uncommittedWorkTouched).toBe(false);
    expect(loadPersistentContext(repo)?.version).toBe(1);
    // Uncommitted user work is 100% preserved
    expect(fs.readFileSync(path.join(repo, "src/app.ts"), "utf8")).toBe(uncommittedContent);

    // 4. Secret redaction in generated context
    const optimized = buildOptimizedContext({
      rootDir: repo,
      context: loadPersistentContext(repo)!,
      mode: "balanced",
    });
    expect(optimized.prompt).not.toContain("sk-abcdefghijklmnopqrstuvwxyz123456");
    expect(optimized.prompt).not.toContain("postgres://user:pass@prod/db");
    expect(optimized.prompt).toContain("[REDACTED:");

    const directRedaction = redactSecrets("AWS=AKIAIOSFODNN7EXAMPLE token=ghp_1234567890abcdefghij123456");
    expect(directRedaction.redactions).toBeGreaterThanOrEqual(2);
    expect(directRedaction.text).not.toContain("AKIAIOSFODNN7EXAMPLE");

    // 5. Safety engine blocks destructive, migration, deployment, and read-only-legacy commands
    expect(analyzeCommandSafety("rm -rf /", DEFAULT_SAFETY_POLICY).allowed).toBe(false);
    expect(analyzeCommandSafety("git reset --hard HEAD~1", DEFAULT_SAFETY_POLICY).allowed).toBe(false);
    expect(analyzeCommandSafety("prisma migrate deploy", DEFAULT_SAFETY_POLICY).allowed).toBe(false);
    expect(analyzeCommandSafety("terraform apply", DEFAULT_SAFETY_POLICY).allowed).toBe(false);
    expect(
      analyzeCommandSafety("npm run build", {
        ...DEFAULT_SAFETY_POLICY,
        profile: "read-only-legacy",
      }).allowed
    ).toBe(false);

    // 6. Verification engine blocks unauthorized command and runs approved command with real evidence
    const blockedRun = runVerifiedCommand({
      rootDir: repo,
      command: "git reset --hard",
    });
    expect(blockedRun.allowed).toBe(false);

    const passedRun = runVerifiedCommand({
      rootDir: repo,
      command: 'node -e "console.log(\'verification ok\')"',
      scope: "targeted",
    });
    expect(passedRun.allowed).toBe(true);
    expect(passedRun.record?.status).toBe("passed");
    expect(passedRun.record?.exitCode).toBe(0);
    expect(loadVerificationLedger(repo).runs).toHaveLength(1);

    // Now task completion claim is backed by real recorded verification evidence
    const accepted = validateTaskCompletionClaim({
      rootDir: repo,
      task: "Add replay protection",
      claimedByAgent: "gemini",
    });
    expect(accepted.acceptedAsVerified).toBe(true);
    expect(accepted.status).toBe("passed");

    // Audit log recorded recovery, blocked command, and allowed command
    const audit = readAuditLog(repo);
    expect(audit.some((a) => a.outcome === "recovered")).toBe(true);
    expect(audit.some((a) => a.outcome === "blocked")).toBe(true);
    expect(audit.some((a) => a.outcome === "allowed")).toBe(true);
  });
});
