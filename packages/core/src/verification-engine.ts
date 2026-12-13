import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./context-engine.js";
import {
  analyzeCommandSafety,
  appendAuditLog,
  DEFAULT_SAFETY_POLICY,
  redactSecrets,
  type SafetyPolicy,
} from "./safety-engine.js";
import { filterTestOutputForErrors } from "./token-optimizer.js";

export type VerificationStatus =
  | "passed"
  | "failed"
  | "skipped"
  | "unverified"
  | "agent_reported";

export interface VerificationRunRecord {
  id: string;
  runner: string;
  command: string;
  status: VerificationStatus;
  exitCode: number | null;
  durationMs: number;
  timestamp: string;
  outputExcerpt: string;
  scope: "targeted" | "full_regression";
}

export interface VerificationLedger {
  schemaVersion: string;
  updatedAt: string;
  runs: VerificationRunRecord[];
}

export function detectRunnerName(command: string): string {
  const lower = command.toLowerCase();
  if (lower.includes("vitest")) return "vitest";
  if (lower.includes("jest")) return "jest";
  if (lower.includes("playwright")) return "playwright";
  if (lower.includes("pest")) return "pest";
  if (lower.includes("phpunit") || lower.includes("artisan test")) return "phpunit";
  if (lower.includes("pytest")) return "pytest";
  if (lower.includes("cargo test")) return "cargo";
  if (lower.includes("gradle")) return "gradle";
  if (lower.includes("tsc") || lower.includes("typecheck")) return "typescript";
  return "custom";
}

export function loadVerificationLedger(rootDir: string): VerificationLedger {
  const filePath = path.join(rootDir, ".devrelay", "verification.json");
  if (!fs.existsSync(filePath)) {
    return { schemaVersion: "1.0.0", updatedAt: new Date().toISOString(), runs: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<VerificationLedger>;
    return {
      schemaVersion: parsed.schemaVersion ?? "1.0.0",
      updatedAt: parsed.updatedAt ?? new Date().toISOString(),
      runs: Array.isArray(parsed.runs) ? parsed.runs : [],
    };
  } catch {
    return { schemaVersion: "1.0.0", updatedAt: new Date().toISOString(), runs: [] };
  }
}

export function runVerifiedCommand(params: {
  rootDir: string;
  command: string;
  scope?: "targeted" | "full_regression";
  policy?: SafetyPolicy;
  explicitApproval?: boolean;
}): { allowed: boolean; reason?: string; record?: VerificationRunRecord } {
  const {
    rootDir,
    command,
    scope = "targeted",
    policy = DEFAULT_SAFETY_POLICY,
    explicitApproval = false,
  } = params;

  const decision = analyzeCommandSafety(command, policy, explicitApproval);
  if (!decision.allowed) {
    appendAuditLog(rootDir, {
      action: `verify:${command}`,
      outcome: "blocked",
      actor: "verification-engine",
      detail: decision.reason,
    });
    return { allowed: false, reason: decision.reason };
  }

  const started = Date.now();
  let exitCode = 0;
  let rawOutput = "";

  try {
    rawOutput = execSync(command, {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  } catch (err: unknown) {
    const e = err as { status?: number; stdout?: string; stderr?: string; message?: string };
    exitCode = typeof e.status === "number" ? e.status : 1;
    rawOutput = `${e.stdout ?? ""}\n${e.stderr ?? ""}\n${e.message ?? ""}`;
  }

  const durationMs = Date.now() - started;
  const filtered = exitCode === 0 ? rawOutput.slice(-600) : filterTestOutputForErrors(rawOutput, 20);
  const { text: safeOutput } = redactSecrets(filtered);

  const record: VerificationRunRecord = {
    id: `ver-${Date.now()}`,
    runner: detectRunnerName(command),
    command,
    status: exitCode === 0 ? "passed" : "failed",
    exitCode,
    durationMs,
    timestamp: new Date().toISOString(),
    outputExcerpt: safeOutput.trim(),
    scope,
  };

  const ledger = loadVerificationLedger(rootDir);
  ledger.runs.push(record);
  ledger.updatedAt = record.timestamp;

  writeFileAtomic(
    path.join(rootDir, ".devrelay", "verification.json"),
    JSON.stringify(ledger, null, 2)
  );

  appendAuditLog(rootDir, {
    action: `verify:${command}`,
    outcome: "allowed",
    actor: "verification-engine",
    detail: `status=${record.status} exit=${exitCode} durationMs=${durationMs}`,
  });

  return { allowed: true, record };
}

/**
 * Rejects task completion claims that lack actual passing verification evidence.
 */
export function validateTaskCompletionClaim(params: {
  rootDir: string;
  task: string;
  claimedByAgent?: string;
}): {
  acceptedAsVerified: boolean;
  status: VerificationStatus;
  reason: string;
  supportingRunId?: string;
} {
  const ledger = loadVerificationLedger(params.rootDir);
  const latestPass = [...ledger.runs]
    .reverse()
    .find((r) => r.status === "passed" && r.exitCode === 0);

  if (!latestPass) {
    return {
      acceptedAsVerified: false,
      status: params.claimedByAgent ? "agent_reported" : "unverified",
      reason:
        "No passing verification run recorded in .devrelay/verification.json. Task cannot be marked verified without evidence.",
    };
  }

  return {
    acceptedAsVerified: true,
    status: "passed",
    reason: `Backed by recorded verification run "${latestPass.command}" (${latestPass.timestamp}).`,
    supportingRunId: latestPass.id,
  };
}
