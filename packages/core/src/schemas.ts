import { z } from "zod";

export const ContextModeSchema = z.enum(["ultra", "minimal", "balanced", "deep"]);
export type ContextMode = z.infer<typeof ContextModeSchema>;

export const ThemeSchema = z.enum(["dark", "light", "system"]);
export type Theme = z.infer<typeof ThemeSchema>;

export const GlobalSettingsSchema = z.object({
  theme: ThemeSchema.default("dark"),
  defaultContextMode: ContextModeSchema.default("balanced"),
  defaultExclusions: z.array(z.string()).default([]),
  autoWatchEnabled: z.boolean().default(true),
  autoInitializeMemory: z.boolean().default(true),
  maxFileSizeBytes: z.number().int().positive().default(1_048_576),
});
export type GlobalSettings = z.infer<typeof GlobalSettingsSchema>;

export const DependencyInfoSchema = z.object({
  name: z.string(),
  version: z.string(),
  source: z.string(),
  dev: z.boolean(),
});
export type DependencyInfo = z.infer<typeof DependencyInfoSchema>;

export const StackProfileSchema = z.object({
  languages: z.array(z.string()).default([]),
  frameworks: z.array(z.string()).default([]),
  packageManagers: z.array(z.string()).default([]),
  dependencies: z.array(DependencyInfoSchema).default([]),
});
export type StackProfile = z.infer<typeof StackProfileSchema>;

export const GitStatusSummarySchema = z.object({
  isGitRepo: z.boolean().default(false),
  branch: z.string().nullable().default(null),
  commitHash: z.string().nullable().default(null),
  commitShort: z.string().nullable().default(null),
  commitMessage: z.string().nullable().default(null),
  commitDate: z.string().nullable().default(null),
  isDirty: z.boolean().default(false),
  modifiedFiles: z.array(z.string()).default([]),
  stagedFiles: z.array(z.string()).default([]),
  untrackedFiles: z.array(z.string()).default([]),
  ahead: z.number().int().nonnegative().default(0),
  behind: z.number().int().nonnegative().default(0),
});
export type GitStatusSummary = z.infer<typeof GitStatusSummarySchema>;

export const DocFileInfoSchema = z.object({
  path: z.string(),
  kind: z.string(),
  title: z.string(),
});
export type DocFileInfo = z.infer<typeof DocFileInfoSchema>;

export const DiscoveredCommandSchema = z.object({
  name: z.string(),
  command: z.string(),
  kind: z.string(),
  source: z.string(),
});
export type DiscoveredCommand = z.infer<typeof DiscoveredCommandSchema>;

export const IndexStatsSchema = z.object({
  totalFiles: z.number().int().nonnegative().default(0),
  hashedFiles: z.number().int().nonnegative().default(0),
  unchangedFiles: z.number().int().nonnegative().default(0),
  removedFiles: z.number().int().nonnegative().default(0),
  excludedCount: z.number().int().nonnegative().default(0),
  totalBytes: z.number().int().nonnegative().default(0),
  durationMs: z.number().int().nonnegative().default(0),
});
export type IndexStats = z.infer<typeof IndexStatsSchema>;

export const IndexedFileRecordSchema = z.object({
  relativePath: z.string(),
  sha256: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  mtimeMs: z.number().int(),
  language: z.string().nullable(),
  updatedAt: z.string(),
});
export type IndexedFileRecord = z.infer<typeof IndexedFileRecordSchema>;

export const ProjectRecordSchema = z.object({
  id: z.string(),
  name: z.string(),
  rootPath: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastScannedAt: z.string().nullable(),
  exclusions: z.array(z.string()).default([]),
  stack: StackProfileSchema,
  git: GitStatusSummarySchema,
  docs: z.array(DocFileInfoSchema).default([]),
  commands: z.array(DiscoveredCommandSchema).default([]),
  indexStats: IndexStatsSchema,
  memoryInitialized: z.boolean().default(false),
  watcherActive: z.boolean().default(false),
});
export type ProjectRecord = z.infer<typeof ProjectRecordSchema>;

export const ProjectMemoryStateSchema = z.object({
  schemaVersion: z.string().default("1.0.0"),
  activePhase: z.number().int().min(1).max(5).default(1),
  phaseName: z.string(),
  status: z.enum(["ready", "in_progress", "paused", "blocked", "completed"]).default("ready"),
  activeAgent: z.string().nullable().default(null),
  updatedAt: z.string(),
  completedTasks: z.array(z.string()).default([]),
  unfinishedTasks: z.array(z.string()).default([]),
  blockers: z.array(z.string()).default([]),
  nextAction: z.string(),
});
export type ProjectMemoryState = z.infer<typeof ProjectMemoryStateSchema>;

export const FileChangeEventSchema = z.object({
  projectId: z.string(),
  paths: z.array(z.string()),
  timestamp: z.string(),
});
export type FileChangeEvent = z.infer<typeof FileChangeEventSchema>;
