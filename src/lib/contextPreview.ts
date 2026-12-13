import type { ContextMode, ProjectRecord } from "@devrelay/core";

export interface LocalCheckpointItem {
  id: string;
  version: number;
  updatedAt: string;
  trigger: string;
  goal: string;
  nextAction: string;
  unfinishedTasks: string[];
  completedTasks: string[];
  decisions: string[];
}

const BUDGET_LIMITS: Record<ContextMode, { min: number; max: number }> = {
  ultra: { min: 300, max: 500 },
  minimal: { min: 500, max: 1000 },
  balanced: { min: 2000, max: 4000 },
  deep: { min: 6000, max: 12000 },
};

const MANDATORY_SAFETY = [
  "Never expose, log, or transmit secrets, credentials, API keys, or .env contents.",
  "Never reset, discard, stash, overwrite, or commit uncommitted user changes without explicit approval.",
  "Never fabricate verification results, test passes, or provider usage/quotas.",
];

export function estimateTokensBrowser(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const pieces = trimmed.match(/[A-Za-z0-9_]+|[^\sA-Za-z0-9_]/g) ?? [];
  return Math.max(1, Math.round((Math.ceil(trimmed.length / 4) + Math.ceil(pieces.length * 1.15)) / 2));
}

export function buildContinuationPromptPreview(params: {
  project: ProjectRecord;
  checkpoint: LocalCheckpointItem;
  mode: ContextMode;
}): {
  prompt: string;
  estimatedTokens: number;
  rawEstimatedTokens: number;
  reductionPercent: number;
  maxTokens: number;
} {
  const { project, checkpoint, mode } = params;
  const maxTokens = BUDGET_LIMITS[mode].max;

  const rawBlob = JSON.stringify({ project, checkpoint }, null, 2);
  const rawEstimatedTokens = estimateTokensBrowser(rawBlob);

  const safetyBlock = [
    "## Safety Constraints (Mandatory)",
    ...MANDATORY_SAFETY.map((s) => `- ${s}`),
  ].join("\n");

  const header = [
    `# DevRelay Continuation (${mode.toUpperCase()} · budget <= ${maxTokens} est. tokens)`,
    `Project: ${project.name} | Branch: ${project.git.branch ?? "none"} | Checkpoint v${checkpoint.version}`,
    `Goal: ${checkpoint.goal}`,
    `Next Action: ${checkpoint.nextAction}`,
  ].join("\n");

  const sections: string[] = [];
  if (checkpoint.unfinishedTasks.length > 0) {
    sections.push(
      ["## Unfinished Tasks", ...checkpoint.unfinishedTasks.map((t) => `- [ ] ${t}`)].join("\n")
    );
  }
  if (project.git.isDirty) {
    const changed = [
      ...project.git.stagedFiles,
      ...project.git.modifiedFiles,
      ...project.git.untrackedFiles,
    ].slice(0, mode === "ultra" ? 4 : 12);
    if (changed.length > 0) {
      sections.push(["## Active Working Tree Files", ...changed.map((f) => `- ${f}`)].join("\n"));
    }
  }
  if (checkpoint.decisions.length > 0) {
    sections.push(
      ["## Architecture Decisions", ...checkpoint.decisions.map((d) => `- ${d}`)].join("\n")
    );
  }
  if (project.commands.length > 0) {
    sections.push(
      [
        "## Verification Commands",
        ...project.commands
          .filter((c) => c.kind === "test" || c.kind === "build" || c.kind === "typecheck")
          .slice(0, 5)
          .map((c) => `- ${c.command}`),
      ].join("\n")
    );
  }

  const kept: string[] = [header];
  let used = estimateTokensBrowser(`${header}\n\n${safetyBlock}`);
  for (const sec of sections) {
    const cost = estimateTokensBrowser(sec);
    if (used + cost <= maxTokens) {
      kept.push(sec);
      used += cost;
    }
  }
  kept.push(safetyBlock);

  const prompt = kept.join("\n\n");
  const estimatedTokens = estimateTokensBrowser(prompt);
  const reductionPercent =
    rawEstimatedTokens > 0
      ? Math.max(0, Math.round(((rawEstimatedTokens - estimatedTokens) / rawEstimatedTokens) * 100))
      : 0;

  return { prompt, estimatedTokens, rawEstimatedTokens, reductionPercent, maxTokens };
}

export function parseImportedTranscriptBrowser(raw: string): {
  completedClaims: string[];
  unresolvedTasks: string[];
  decisions: string[];
} {
  const completedClaims: string[] = [];
  const unresolvedTasks: string[] = [];
  const decisions: string[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^[-*]\s*\[x\]\s+/i.test(line)) {
      completedClaims.push(line.replace(/^[-*]\s*\[x\]\s+/i, "").trim());
    } else if (/^[-*]\s*\[\s\]\s+/.test(line)) {
      unresolvedTasks.push(line.replace(/^[-*]\s*\[\s\]\s+/, "").trim());
    } else if (/^(TODO|NEXT|UNFINISHED)\s*[:\-]\s*/i.test(line)) {
      unresolvedTasks.push(line.replace(/^(TODO|NEXT|UNFINISHED)\s*[:\-]\s*/i, "").trim());
    } else if (/^(DECISION|ADR-\d+)\s*[:\-]\s*/i.test(line)) {
      decisions.push(line.replace(/^(DECISION|ADR-\d+)\s*[:\-]\s*/i, "").trim());
    }
  }
  return { completedClaims, unresolvedTasks, decisions };
}
