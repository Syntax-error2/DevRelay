import type {
  CanonicalProjectState,
  FileChangeEvent,
  GlobalSettings,
  IndexedFileRecord,
  ProjectRecord,
} from "@devrelay/core";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

const DEFAULT_SETTINGS: GlobalSettings = {
  theme: "dark",
  defaultContextMode: "balanced",
  defaultExclusions: [
    ".git",
    "node_modules",
    "vendor",
    "target",
    "dist",
    "build",
    ".env",
    ".env.*",
    "*.pem",
    "*.key",
    ".devrelay/cache",
  ],
  autoWatchEnabled: true,
  autoInitializeMemory: true,
  maxFileSizeBytes: 1_048_576,
};

const STORAGE_PROJECTS_KEY = "devrelay.preview.projects";
const STORAGE_SETTINGS_KEY = "devrelay.preview.settings";

function readPreviewProjects(): ProjectRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_PROJECTS_KEY);
    return raw ? (JSON.parse(raw) as ProjectRecord[]) : [];
  } catch {
    return [];
  }
}

function writePreviewProjects(projects: ProjectRecord[]): void {
  localStorage.setItem(STORAGE_PROJECTS_KEY, JSON.stringify(projects));
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export async function pickProjectFolder(): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    directory: true,
    multiple: false,
    title: "Select Project Repository Folder",
  });
  return typeof selected === "string" ? selected : null;
}

export async function listProjects(): Promise<ProjectRecord[]> {
  if (isTauriRuntime()) {
    return tauriInvoke<ProjectRecord[]>("list_projects");
  }
  return readPreviewProjects();
}

export async function registerProject(
  folderPath: string,
  customName?: string
): Promise<ProjectRecord> {
  if (isTauriRuntime()) {
    return tauriInvoke<ProjectRecord>("register_project", {
      folderPath,
      customName: customName || null,
    });
  }
  const normalized = folderPath.trim().replace(/\\/g, "/");
  const name = customName?.trim() || normalized.split("/").filter(Boolean).pop() || "Project";
  const now = new Date().toISOString();
  const project: ProjectRecord = {
    id: crypto.randomUUID(),
    name,
    rootPath: normalized,
    createdAt: now,
    updatedAt: now,
    lastScannedAt: now,
    exclusions: [],
    stack: { languages: ["TypeScript"], frameworks: [], packageManagers: ["npm"], dependencies: [] },
    git: {
      isGitRepo: true,
      branch: "main",
      commitHash: null,
      commitShort: null,
      commitMessage: "Preview mode (launch Tauri desktop for native scan)",
      commitDate: now,
      isDirty: false,
      modifiedFiles: [],
      stagedFiles: [],
      untrackedFiles: [],
      ahead: 0,
      behind: 0,
    },
    docs: [],
    commands: [],
    indexStats: {
      totalFiles: 0,
      hashedFiles: 0,
      unchangedFiles: 0,
      removedFiles: 0,
      excludedCount: 0,
      totalBytes: 0,
      durationMs: 0,
    },
    memoryInitialized: true,
    watcherActive: false,
  };
  const projects = [project, ...readPreviewProjects().filter((p) => p.rootPath !== normalized)];
  writePreviewProjects(projects);
  return project;
}

export async function scanProject(projectId: string): Promise<ProjectRecord> {
  if (isTauriRuntime()) {
    return tauriInvoke<ProjectRecord>("scan_project", { projectId });
  }
  const projects = readPreviewProjects();
  const target = projects.find((p) => p.id === projectId);
  if (!target) throw new Error("Project not found");
  target.lastScannedAt = new Date().toISOString();
  target.updatedAt = target.lastScannedAt;
  writePreviewProjects(projects);
  return target;
}

export async function removeProject(projectId: string): Promise<void> {
  if (isTauriRuntime()) {
    await tauriInvoke<void>("remove_project", { projectId });
    return;
  }
  writePreviewProjects(readPreviewProjects().filter((p) => p.id !== projectId));
}

export async function updateProjectExclusions(
  projectId: string,
  exclusions: string[]
): Promise<ProjectRecord> {
  if (isTauriRuntime()) {
    return tauriInvoke<ProjectRecord>("update_project_exclusions", { projectId, exclusions });
  }
  const projects = readPreviewProjects();
  const target = projects.find((p) => p.id === projectId);
  if (!target) throw new Error("Project not found");
  target.exclusions = exclusions;
  writePreviewProjects(projects);
  return target;
}

export async function initProjectMemory(projectId: string): Promise<ProjectRecord> {
  if (isTauriRuntime()) {
    return tauriInvoke<ProjectRecord>("init_project_memory", { projectId });
  }
  const projects = readPreviewProjects();
  const target = projects.find((p) => p.id === projectId);
  if (!target) throw new Error("Project not found");
  target.memoryInitialized = true;
  writePreviewProjects(projects);
  return target;
}

export async function listIndexedFiles(projectId: string): Promise<IndexedFileRecord[]> {
  if (isTauriRuntime()) {
    return tauriInvoke<IndexedFileRecord[]>("list_indexed_files", { projectId });
  }
  return [];
}

export async function toggleProjectWatcher(
  projectId: string,
  enabled: boolean
): Promise<boolean> {
  if (isTauriRuntime()) {
    return tauriInvoke<boolean>("toggle_project_watcher", { projectId, enabled });
  }
  return enabled;
}

export async function getSettings(): Promise<GlobalSettings> {
  if (isTauriRuntime()) {
    return tauriInvoke<GlobalSettings>("get_settings");
  }
  try {
    const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
    return raw ? (JSON.parse(raw) as GlobalSettings) : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(settings: GlobalSettings): Promise<GlobalSettings> {
  if (isTauriRuntime()) {
    return tauriInvoke<GlobalSettings>("save_settings", { settings });
  }
  localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings));
  return settings;
}

export interface ExternalCheckpointStatusDto {
  placeholderDetected: boolean;
  status: string;
  trackedSource: string | null;
  candidates: Array<{
    relativePath: string;
    sha256: string;
    sizeBytes: number;
    score: number;
  }>;
  externalChanged: boolean;
}

export interface ExternalSyncOutcomeDto {
  synced: boolean;
  deduplicated: boolean;
  sourcePath: string | null;
  sourceSha256: string | null;
  phaseLabel: string | null;
  latestTestSummary: string | null;
  exactNextAction: string | null;
  message: string;
}

export async function checkExternalCheckpoints(
  projectId: string
): Promise<ExternalCheckpointStatusDto> {
  if (isTauriRuntime()) {
    return tauriInvoke<ExternalCheckpointStatusDto>("check_external_checkpoints", { projectId });
  }
  return {
    placeholderDetected: false,
    status: "no_external_found",
    trackedSource: null,
    candidates: [],
    externalChanged: false,
  };
}

export async function syncExternalCheckpoint(
  projectId: string,
  sourcePath?: string
): Promise<ExternalSyncOutcomeDto> {
  if (isTauriRuntime()) {
    return tauriInvoke<ExternalSyncOutcomeDto>("sync_external_checkpoint", {
      projectId,
      sourcePath: sourcePath ?? null,
    });
  }
  return {
    synced: false,
    deduplicated: false,
    sourcePath: null,
    sourceSha256: null,
    phaseLabel: null,
    latestTestSummary: null,
    exactNextAction: null,
    message: "Launch Tauri desktop app for native external checkpoint sync.",
  };
}

export async function getCanonicalState(
  projectId: string
): Promise<CanonicalProjectState | null> {
  if (isTauriRuntime()) {
    return tauriInvoke<CanonicalProjectState | null>("get_canonical_state", { projectId });
  }
  return null;
}

export async function subscribeFileChanges(
  handler: (event: FileChangeEvent) => void
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<FileChangeEvent>("devrelay://files-changed", (ev) => {
    handler(ev.payload);
  });
  return unlisten;
}
