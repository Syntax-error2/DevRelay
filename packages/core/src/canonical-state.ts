import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "./context-engine.js";

export const AutomationPolicySchema = z.enum(["manual", "assisted", "autonomous"]);
export type AutomationPolicy = z.infer<typeof AutomationPolicySchema>;

export const PhaseStatusSchema = z.enum([
  "ready",
  "in_progress",
  "completed",
  "verified",
  "blocked",
]);
export type PhaseStatus = z.infer<typeof PhaseStatusSchema>;

export const VerificationProvenanceSchema = z.enum([
  "executed_local",
  "reported_checkpoint",
  "agent_reported",
]);
export type VerificationProvenance = z.infer<typeof VerificationProvenanceSchema>;

export const StructuredVerificationEvidenceSchema = z.object({
  testsPassed: z.number().int().nonnegative().nullable().default(null),
  testsFailed: z.number().int().nonnegative().nullable().default(null),
  assertions: z.number().int().nonnegative().nullable().default(null),
  buildStatus: z.enum(["passed", "failed", "unknown"]).default("unknown"),
  typecheckStatus: z.enum(["passed", "failed", "unknown"]).default("unknown"),
  scope: z.enum(["full_suite", "targeted", "unknown"]).default("unknown"),
  provenance: VerificationProvenanceSchema.default("reported_checkpoint"),
  source: z.string().default("unknown"),
  timestamp: z.string(),
  summary: z.string(),
  rawEvidence: z.array(z.string()).default([]),
  uncertainFlags: z.array(z.string()).default([]),
});
export type StructuredVerificationEvidence = z.infer<
  typeof StructuredVerificationEvidenceSchema
>;

export const CanonicalProjectStateSchema = z.object({
  schemaVersion: z.string().default("2.0.0"),
  projectId: z.string(),
  projectName: z.string(),
  rootPath: z.string(),
  stackSummary: z.array(z.string()).default([]),
  isGitRepo: z.boolean().default(false),
  gitBranch: z.string().nullable().default(null),
  phaseId: z.string(), // Alphabetic, numeric, semantic, or custom: "Phase O", "Phase 5.1", "Milestone M7", "Sprint 12"
  phaseStatus: PhaseStatusSchema.default("in_progress"),
  currentGoal: z.string(),
  completedTasks: z.array(z.string()).default([]),
  pendingTasks: z.array(z.string()).default([]),
  exactNextAction: z.string(),
  verification: StructuredVerificationEvidenceSchema.nullable().default(null),
  safetyConstraints: z.array(z.string()).default([]),
  knownBlockers: z.array(z.string()).default([]),
  externalCheckpointSource: z.string().nullable().default(null),
  syncVersion: z.number().int().nonnegative().default(1),
  activeAgent: z.string().nullable().default(null),
  lastConfirmedProgress: z.string(),
  updatedAt: z.string(),
  automationPolicy: AutomationPolicySchema.default("assisted"),
  uncertainFields: z.array(z.string()).default([]),
});
export type CanonicalProjectState = z.infer<typeof CanonicalProjectStateSchema>;

export function loadCanonicalState(rootDir: string): CanonicalProjectState | null {
  const filePath = path.join(rootDir, ".devrelay", "canonical-state.json");
  if (!fs.existsSync(filePath)) return null;
  try {
    return CanonicalProjectStateSchema.parse(JSON.parse(fs.readFileSync(filePath, "utf8")));
  } catch {
    return null;
  }
}

export function saveCanonicalState(
  rootDir: string,
  state: CanonicalProjectState
): CanonicalProjectState {
  const parsed = CanonicalProjectStateSchema.parse(state);
  writeFileAtomic(
    path.join(rootDir, ".devrelay", "canonical-state.json"),
    JSON.stringify(parsed, null, 2)
  );
  return parsed;
}
