import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export type SessionImportFormat =
  | "markdown"
  | "plaintext"
  | "json"
  | "checkpoint"
  | "agent_log"
  | "git_history";

export interface ImportedEvidenceItem {
  claim: string;
  provenance: "agent_reported" | "verified_git" | "verified_test";
  evidence?: string;
}

export interface ImportedSessionResult {
  format: SessionImportFormat;
  sourceLabel: string;
  agentReportedClaims: ImportedEvidenceItem[];
  verifiedEvidence: ImportedEvidenceItem[];
  unresolvedTasks: string[];
  decisions: string[];
  blockers: string[];
  mentionedFiles: string[];
  suggestedNextAction: string;
}

export function importSessionFromContent(params: {
  rootDir: string;
  format: SessionImportFormat;
  content: string;
  sourceLabel?: string;
}): ImportedSessionResult {
  const { rootDir, format, content, sourceLabel = format } = params;
  const text = format === "json" ? flattenJsonSession(content) : content;

  const completedClaims: string[] = [];
  const unresolvedTasks: string[] = [];
  const decisions: string[] = [];
  const blockers: string[] = [];
  const mentionedFiles = new Set<string>();

  const filePathRegex = /\b(?:[\w.-]+\/)+[\w.-]+\.(?:ts|tsx|js|jsx|rs|php|py|go|java|kt|json|md|toml|yaml|yml|css|sql)\b/g;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    // Collect mentioned file paths
    let fm: RegExpExecArray | null;
    while ((fm = filePathRegex.exec(line)) !== null) {
      mentionedFiles.add(fm[0]);
    }

    // Checkboxes & task markers
    if (/^[-*]\s*\[x\]\s+/i.test(line)) {
      completedClaims.push(line.replace(/^[-*]\s*\[x\]\s+/i, "").trim());
    } else if (/^[-*]\s*\[\s\]\s+/.test(line)) {
      unresolvedTasks.push(line.replace(/^[-*]\s*\[\s\]\s+/, "").trim());
    } else if (/^(TODO|NEXT|UNFINISHED|REMAINING)\s*[:\-]\s*/i.test(line)) {
      unresolvedTasks.push(line.replace(/^(TODO|NEXT|UNFINISHED|REMAINING)\s*[:\-]\s*/i, "").trim());
    } else if (/^(DONE|COMPLETED|IMPLEMENTED|FIXED)\s*[:\-]\s*/i.test(line)) {
      completedClaims.push(line.replace(/^(DONE|COMPLETED|IMPLEMENTED|FIXED)\s*[:\-]\s*/i, "").trim());
    } else if (/^(DECISION|ADR-\d+)\s*[:\-]\s*/i.test(line)) {
      decisions.push(line.replace(/^(DECISION|ADR-\d+)\s*[:\-]\s*/i, "").trim());
    } else if (/^(BLOCKER|BLOCKED|ERROR|FAILED)\s*[:\-]\s*/i.test(line)) {
      blockers.push(line.replace(/^(BLOCKER|BLOCKED|ERROR|FAILED)\s*[:\-]\s*/i, "").trim());
    }
  }

  // Cross-reference against independent local evidence (Git commits + .devrelay/verification.json)
  const verifiedEvidence: ImportedEvidenceItem[] = [];
  const agentReportedClaims: ImportedEvidenceItem[] = [];

  const gitCommits = readRecentGitCommits(rootDir, 20);
  const verificationRuns = readVerificationRuns(rootDir);

  for (const claim of dedupe(completedClaims)) {
    const matchingCommit = gitCommits.find((c) =>
      c.toLowerCase().includes(claim.slice(0, 24).toLowerCase())
    );
    const matchingRun = verificationRuns.find(
      (r) => r.status === "passed" && claim.toLowerCase().includes(r.command.toLowerCase())
    );

    if (matchingRun) {
      verifiedEvidence.push({
        claim,
        provenance: "verified_test",
        evidence: `Verified by ${matchingRun.command} (exit ${matchingRun.exitCode ?? 0})`,
      });
    } else if (matchingCommit) {
      verifiedEvidence.push({
        claim,
        provenance: "verified_git",
        evidence: `Matched git commit: ${matchingCommit}`,
      });
    } else {
      agentReportedClaims.push({
        claim,
        provenance: "agent_reported",
        evidence: "Unverified claim from imported transcript",
      });
    }
  }

  const dedupedUnresolved = dedupe(unresolvedTasks);
  const suggestedNextAction =
    dedupedUnresolved[0] ??
    (blockers[0] ? `Resolve blocker: ${blockers[0]}` : "Verify imported claims and continue active phase.");

  return {
    format,
    sourceLabel,
    agentReportedClaims,
    verifiedEvidence,
    unresolvedTasks: dedupedUnresolved,
    decisions: dedupe(decisions),
    blockers: dedupe(blockers),
    mentionedFiles: [...mentionedFiles].sort(),
    suggestedNextAction,
  };
}

export function importGitCommitHistory(rootDir: string, limit = 25): ImportedSessionResult {
  const commits = readRecentGitCommits(rootDir, limit);
  return {
    format: "git_history",
    sourceLabel: `git log -n ${limit}`,
    agentReportedClaims: [],
    verifiedEvidence: commits.map((c) => ({
      claim: c,
      provenance: "verified_git",
      evidence: "Observed directly from local Git commit history",
    })),
    unresolvedTasks: [],
    decisions: [],
    blockers: [],
    mentionedFiles: [],
    suggestedNextAction: "Review latest verified commits and confirm remaining phase tasks.",
  };
}

function flattenJsonSession(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as unknown;
    const lines: string[] = [];
    const visit = (node: unknown) => {
      if (typeof node === "string") {
        lines.push(node);
      } else if (Array.isArray(node)) {
        for (const item of node) visit(item);
      } else if (node && typeof node === "object") {
        const obj = node as Record<string, unknown>;
        for (const key of ["content", "text", "message", "summary", "messages", "events", "tasks"]) {
          if (key in obj) visit(obj[key]);
        }
      }
    };
    visit(parsed);
    return lines.join("\n");
  } catch {
    return raw;
  }
}

function readRecentGitCommits(rootDir: string, limit: number): string[] {
  try {
    const out = execFileSync("git", ["log", `-n`, String(limit), "--pretty=%h %s"], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    }).trim();
    return out ? out.split(/\r?\n/) : [];
  } catch {
    return [];
  }
}

function readVerificationRuns(
  rootDir: string
): Array<{ command: string; status: string; exitCode?: number | null }> {
  const vPath = path.join(rootDir, ".devrelay", "verification.json");
  if (!fs.existsSync(vPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(vPath, "utf8")) as {
      runs?: Array<{ command: string; status: string; exitCode?: number | null }>;
    };
    return Array.isArray(parsed.runs) ? parsed.runs : [];
  } catch {
    return [];
  }
}

function dedupe(items: string[]): string[] {
  return [...new Set(items.map((s) => s.trim()).filter(Boolean))];
}
