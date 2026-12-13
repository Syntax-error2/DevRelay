import fs from "node:fs";
import path from "node:path";
import { loadCanonicalState } from "./canonical-state.js";
import type { PersistentContext } from "./context-engine.js";
import type { DiscoveredCommand } from "./schemas.js";

export interface GoalAnomaly {
  kind: "unfinished_phase" | "roadmap_drift" | "conflicting_status" | "skipped_requirement";
  severity: "warning" | "error";
  message: string;
}

export interface GeneratedGoal {
  objective: string;
  scope: string;
  currentProgress: string[];
  nextUnfinishedTasks: string[];
  acceptanceCriteria: string[];
  relevantFiles: string[];
  requiredTests: string[];
  safetyRequirements: string[];
  completionConditions: string[];
  anomalies: GoalAnomaly[];
  markdown: string;
}

export function generateNextGoal(params: {
  rootDir: string;
  context: PersistentContext;
  discoveredCommands: DiscoveredCommand[];
}): GeneratedGoal {
  const { rootDir, context, discoveredCommands } = params;
  const canonical = loadCanonicalState(rootDir);
  const anomalies = detectGoalAnomalies(rootDir, context);

  // Prioritize explicit canonical checkpoint next action when present; otherwise unfinished tasks first
  const canonicalNext = canonical?.exactNextAction?.trim() ?? "";
  const isGenericCanonical =
    !canonicalNext ||
    /^(review discovered stack|define initial|inspect \.devrelay|review project status)/i.test(
      canonicalNext
    );

  const nextTasks =
    !isGenericCanonical
      ? [
          canonicalNext,
          ...context.unfinishedTasks.filter(
            (t) => t.trim().toLowerCase() !== canonicalNext.toLowerCase()
          ),
        ]
      : context.unfinishedTasks.length > 0
        ? context.unfinishedTasks
        : [context.exactNextAction || "Verify current milestone and prepare next phase."];

  const primaryTask = nextTasks[0] ?? "Verify current milestone and prepare next phase.";
  const displayPhase = canonical?.phaseId ?? `Phase ${context.activePhase}`;
  const displayPhaseLabel = canonical
    ? `${canonical.phaseId} (${canonical.phaseStatus})`
    : `Phase ${context.activePhase}: ${context.phaseName}`;
  const objective = `${displayPhaseLabel} — ${primaryTask}`;
  const scope = `Project ${context.projectName} — focused on ${nextTasks.length} remaining task(s) following ${displayPhase}.`;

  const requiredTests = discoveredCommands
    .filter((c) => c.kind === "test" || c.kind === "typecheck" || c.kind === "build")
    .map((c) => c.command);

  if (requiredTests.length === 0) {
    requiredTests.push("Run project test and build verification suite before marking complete.");
  }

  const acceptanceCriteria = [
    ...nextTasks.slice(0, 5).map((t) => `Implemented and verified: ${t}`),
    "No regressions in existing tests or builds.",
    "Persistent memory (.devrelay/checkpoint.md, state.json, verification.json) updated with verified evidence.",
  ];

  const completionConditions = [
    "All listed unfinished tasks completed or explicitly documented as blocked.",
    `Verification commands pass: ${requiredTests.join("; ")}`,
    "Atomic checkpoint created in .devrelay/history/ with exact next action.",
  ];

  const mdLines: string[] = [
    `# Development Goal — Phase ${context.activePhase}: ${context.phaseName}`,
    "",
    "## Objective",
    objective,
    "",
    "## Scope",
    scope,
    "",
    "## Current Progress",
    ...(context.completedTasks.length > 0
      ? context.completedTasks.map((t) => `- [x] ${t}`)
      : ["- No completed tasks recorded yet."]),
    "",
    "## Next Unfinished Tasks",
    ...nextTasks.map((t) => `- [ ] ${t}`),
    "",
    "## Acceptance Criteria",
    ...acceptanceCriteria.map((a) => `- ${a}`),
    "",
    "## Relevant Files",
    ...(context.relevantFiles.length > 0
      ? context.relevantFiles.map((f) => `- \`${f}\``)
      : ["- Inspect discovered project entry points."]),
    "",
    "## Required Tests",
    ...requiredTests.map((t) => `- \`${t}\``),
    "",
    "## Safety Requirements",
    ...context.safetyConstraints.map((s) => `- ${s}`),
    "",
    "## Completion Conditions",
    ...completionConditions.map((c) => `- ${c}`),
  ];

  if (anomalies.length > 0) {
    mdLines.push(
      "",
      "## Detected Anomalies & Drift",
      ...anomalies.map((a) => `- **[${a.kind}]** ${a.message}`)
    );
  }

  return {
    objective,
    scope,
    currentProgress: context.completedTasks,
    nextUnfinishedTasks: nextTasks,
    acceptanceCriteria,
    relevantFiles: context.relevantFiles,
    requiredTests,
    safetyRequirements: context.safetyConstraints,
    completionConditions,
    anomalies,
    markdown: mdLines.join("\n"),
  };
}

export function detectGoalAnomalies(rootDir: string, context: PersistentContext): GoalAnomaly[] {
  const anomalies: GoalAnomaly[] = [];

  // 1. Conflicting task statuses (task appears in both completed and unfinished)
  const completedLower = new Set(context.completedTasks.map((t) => t.trim().toLowerCase()));
  for (const unfinished of context.unfinishedTasks) {
    if (completedLower.has(unfinished.trim().toLowerCase())) {
      anomalies.push({
        kind: "conflicting_status",
        severity: "error",
        message: `Task appears in both completed and unfinished lists: "${unfinished}"`,
      });
    }
  }

  // 2. Previously skipped requirements
  const skippedRegex = /\b(skipped|deferred|todo_later|postponed)\b/i;
  for (const item of [...context.completedTasks, ...context.unfinishedTasks]) {
    if (skippedRegex.test(item)) {
      anomalies.push({
        kind: "skipped_requirement",
        severity: "warning",
        message: `Previously skipped/deferred requirement detected: "${item}"`,
      });
    }
  }

  // 3. Roadmap drift & unfinished prior phases
  const roadmapPath = path.join(rootDir, ".devrelay", "roadmap.md");
  if (fs.existsSync(roadmapPath)) {
    const raw = fs.readFileSync(roadmapPath, "utf8");
    const phaseRegex = /Phase\s+(\d+)[^\n]*\(`(completed|in_progress|pending|skipped)`\)/gi;
    let m: RegExpExecArray | null;
    while ((m = phaseRegex.exec(raw)) !== null) {
      const phaseNum = Number.parseInt(m[1], 10);
      const status = m[2].toLowerCase();

      if (phaseNum < context.activePhase && status !== "completed") {
        anomalies.push({
          kind: "unfinished_phase",
          severity: "error",
          message: `Phase ${phaseNum} is marked "${status}" in roadmap.md while active phase is Phase ${context.activePhase}.`,
        });
      }
      if (phaseNum === context.activePhase && status === "completed") {
        anomalies.push({
          kind: "roadmap_drift",
          severity: "warning",
          message: `Roadmap marks Phase ${phaseNum} as completed, but active context still has ${context.unfinishedTasks.length} unfinished task(s).`,
        });
      }
      if (status === "skipped") {
        anomalies.push({
          kind: "skipped_requirement",
          severity: "warning",
          message: `Phase ${phaseNum} is marked "skipped" in roadmap.md.`,
        });
      }
    }
  }

  return anomalies;
}
