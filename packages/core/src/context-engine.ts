import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { inspectGit } from "./git.js";
import type { GitStatusSummary } from "./schemas.js";

export const CheckpointTriggerSchema = z.enum([
  "git_commit",
  "working_tree_change",
  "test_complete",
  "task_complete",
  "session_complete",
  "user_pause",
  "agent_interrupted",
  "manual",
]);
export type CheckpointTrigger = z.infer<typeof CheckpointTriggerSchema>;

export const VerificationSummarySchema = z.object({
  command: z.string(),
  status: z.enum(["passed", "failed", "skipped", "unverified", "agent_reported"]),
  exitCode: z.number().int().nullable().default(null),
  timestamp: z.string(),
  summary: z.string().default(""),
});
export type VerificationSummary = z.infer<typeof VerificationSummarySchema>;

export const PersistentContextSchema = z.object({
  schemaVersion: z.string().default("1.0.0"),
  version: z.number().int().nonnegative().default(1),
  projectId: z.string(),
  projectName: z.string(),
  updatedAt: z.string(),
  trigger: CheckpointTriggerSchema.default("manual"),
  activeAgent: z.string().nullable().default(null),
  currentGoal: z.string(),
  activePhase: z.number().int().min(1).max(5).default(1),
  phaseName: z.string().default("Phase 1"),
  completedTasks: z.array(z.string()).default([]),
  unfinishedTasks: z.array(z.string()).default([]),
  architectureDecisions: z.array(z.string()).default([]),
  safetyConstraints: z.array(z.string()).default([]),
  relevantFiles: z.array(z.string()).default([]),
  verificationResults: z.array(VerificationSummarySchema).default([]),
  knownBlockers: z.array(z.string()).default([]),
  exactNextAction: z.string(),
  gitSnapshot: z
    .object({
      branch: z.string().nullable(),
      commitShort: z.string().nullable(),
      isDirty: z.boolean(),
      changedCount: z.number().int().nonnegative(),
    })
    .optional(),
  checksum: z.string().optional(),
});
export type PersistentContext = z.infer<typeof PersistentContextSchema>;

export const MANDATORY_SAFETY_CONSTRAINTS: readonly string[] = [
  "Never expose, log, or transmit secrets, credentials, API keys, or .env contents.",
  "Never reset, discard, stash, overwrite, or commit uncommitted user changes without explicit approval.",
  "Never fabricate verification results, test passes, or provider usage/quotas.",
];

/**
 * Atomic file write: writes to a temporary sibling file and renames into place
 * so interrupted writes never leave a half-written JSON/Markdown checkpoint.
 */
export function writeFileAtomic(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(targetPath)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`
  );
  fs.writeFileSync(tmpPath, content, "utf8");
  fs.renameSync(tmpPath, targetPath);
}

export function computeContextChecksum(ctx: Omit<PersistentContext, "checksum">): string {
  const stable = JSON.stringify(ctx);
  return crypto.createHash("sha256").update(stable).digest("hex");
}

export function loadPersistentContext(rootDir: string): PersistentContext | null {
  const statePath = path.join(rootDir, ".devrelay", "context.json");
  if (!fs.existsSync(statePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
    return PersistentContextSchema.parse(parsed);
  } catch {
    return null;
  }
}

export function listCheckpointHistory(rootDir: string): Array<{
  fileName: string;
  version: number;
  updatedAt: string;
  trigger: string;
  exactNextAction: string;
}> {
  const histDir = path.join(rootDir, ".devrelay", "history");
  if (!fs.existsSync(histDir)) return [];
  const entries = fs
    .readdirSync(histDir)
    .filter((f) => f.startsWith("checkpoint-v") && f.endsWith(".json"))
    .sort()
    .reverse();

  const out: Array<{
    fileName: string;
    version: number;
    updatedAt: string;
    trigger: string;
    exactNextAction: string;
  }> = [];

  for (const fileName of entries) {
    try {
      const parsed = PersistentContextSchema.parse(
        JSON.parse(fs.readFileSync(path.join(histDir, fileName), "utf8"))
      );
      out.push({
        fileName,
        version: parsed.version,
        updatedAt: parsed.updatedAt,
        trigger: parsed.trigger,
        exactNextAction: parsed.exactNextAction,
      });
    } catch {
      // Skip unreadable/legacy entries
    }
  }
  return out;
}

export function saveCheckpoint(
  rootDir: string,
  input: Omit<PersistentContext, "version" | "updatedAt" | "checksum" | "gitSnapshot"> & {
    git?: GitStatusSummary;
  }
): PersistentContext {
  const existing = loadPersistentContext(rootDir);
  const nextVersion = (existing?.version ?? 0) + 1;
  const now = new Date().toISOString();
  const git = input.git ?? inspectGit(rootDir);

  // Merge mandatory safety constraints so they can never be accidentally cleared
  const safetySet = new Set<string>([
    ...MANDATORY_SAFETY_CONSTRAINTS,
    ...input.safetyConstraints.map((s) => s.trim()).filter(Boolean),
  ]);

  const baseObj: Omit<PersistentContext, "checksum"> = {
    schemaVersion: "1.0.0",
    version: nextVersion,
    projectId: input.projectId,
    projectName: input.projectName,
    updatedAt: now,
    trigger: input.trigger,
    activeAgent: input.activeAgent,
    currentGoal: input.currentGoal,
    activePhase: input.activePhase,
    phaseName: input.phaseName,
    completedTasks: dedupeStrings(input.completedTasks),
    unfinishedTasks: dedupeStrings(input.unfinishedTasks),
    architectureDecisions: dedupeStrings(input.architectureDecisions),
    safetyConstraints: [...safetySet],
    relevantFiles: dedupeStrings(input.relevantFiles),
    verificationResults: input.verificationResults,
    knownBlockers: dedupeStrings(input.knownBlockers),
    exactNextAction: input.exactNextAction,
    gitSnapshot: {
      branch: git.branch,
      commitShort: git.commitShort,
      isDirty: git.isDirty,
      changedCount:
        git.modifiedFiles.length + git.stagedFiles.length + git.untrackedFiles.length,
    },
  };

  const fullContext: PersistentContext = {
    ...baseObj,
    checksum: computeContextChecksum(baseObj),
  };

  const baseDir = path.join(rootDir, ".devrelay");
  const histDir = path.join(baseDir, "history");
  fs.mkdirSync(histDir, { recursive: true });

  // 1. Atomic write structured context.json
  writeFileAtomic(path.join(baseDir, "context.json"), JSON.stringify(fullContext, null, 2));

  // 2. Atomic write compact human/agent-readable checkpoint.md
  const markdown = renderCheckpointMarkdown(fullContext);
  writeFileAtomic(path.join(baseDir, "checkpoint.md"), markdown);

  // 3. Atomic write versioned snapshot in history/
  const stamp = now.replace(/[:.]/g, "-");
  const verStr = String(nextVersion).padStart(4, "0");
  writeFileAtomic(
    path.join(histDir, `checkpoint-v${verStr}-${stamp}.json`),
    JSON.stringify(fullContext, null, 2)
  );
  writeFileAtomic(path.join(histDir, `checkpoint-v${verStr}-${stamp}.md`), markdown);

  return fullContext;
}

export function renderCheckpointMarkdown(ctx: PersistentContext): string {
  const lines: string[] = [
    `# Checkpoint v${ctx.version} — ${ctx.projectName}`,
    "",
    `- **Phase**: Phase ${ctx.activePhase} — ${ctx.phaseName}`,
    `- **Updated**: ${ctx.updatedAt}`,
    `- **Trigger**: ${ctx.trigger}`,
    `- **Active Agent**: ${ctx.activeAgent ?? "unassigned"}`,
  ];

  if (ctx.gitSnapshot) {
    lines.push(
      `- **Git**: branch \`${ctx.gitSnapshot.branch ?? "none"}\` · commit \`${ctx.gitSnapshot.commitShort ?? "none"}\` · ${ctx.gitSnapshot.isDirty ? `${ctx.gitSnapshot.changedCount} uncommitted changes` : "clean"}`
    );
  }

  lines.push("", "## Current Goal", ctx.currentGoal, "");

  lines.push("## Exact Next Action", ctx.exactNextAction, "");

  if (ctx.unfinishedTasks.length > 0) {
    lines.push("## Unfinished Tasks", ...ctx.unfinishedTasks.map((t) => `- [ ] ${t}`), "");
  }

  if (ctx.completedTasks.length > 0) {
    lines.push("## Completed Tasks", ...ctx.completedTasks.map((t) => `- [x] ${t}`), "");
  }

  if (ctx.architectureDecisions.length > 0) {
    lines.push(
      "## Architecture Decisions",
      ...ctx.architectureDecisions.map((d) => `- ${d}`),
      ""
    );
  }

  if (ctx.knownBlockers.length > 0) {
    lines.push("## Known Blockers", ...ctx.knownBlockers.map((b) => `- ${b}`), "");
  }

  if (ctx.relevantFiles.length > 0) {
    lines.push("## Relevant Files", ...ctx.relevantFiles.map((f) => `- \`${f}\``), "");
  }

  if (ctx.verificationResults.length > 0) {
    lines.push(
      "## Verification Evidence",
      ...ctx.verificationResults.map(
        (v) => `- \`${v.command}\`: **${v.status.toUpperCase()}** (exit ${v.exitCode ?? "n/a"}) — ${v.summary}`
      ),
      ""
    );
  }

  lines.push(
    "## Safety Constraints (Mandatory)",
    ...ctx.safetyConstraints.map((c) => `- ${c}`),
    ""
  );

  return lines.join("\n");
}

function dedupeStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}
