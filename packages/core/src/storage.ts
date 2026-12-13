import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { syncAgentInstructionFile } from "./agent-relay.js";
import { detectStack, discoverCommands, discoverDocs } from "./detector.js";
import { DEFAULT_EXCLUSIONS } from "./exclusions.js";
import { inspectGit } from "./git.js";
import { hasStandardizedMemory, initializeProjectMemory, scanIncremental } from "./indexer.js";
import { validateProjectDirectory } from "./path-safety.js";
import {
  type GlobalSettings,
  GlobalSettingsSchema,
  type IndexedFileRecord,
  type ProjectRecord,
  ProjectRecordSchema,
} from "./schemas.js";

export class DevRelayStore {
  private db: DatabaseSync;

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.initSchema();
  }

  close(): void {
    this.db.close();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_scanned_at TEXT,
        exclusions_json TEXT NOT NULL,
        stack_json TEXT NOT NULL,
        git_json TEXT NOT NULL,
        docs_json TEXT NOT NULL,
        commands_json TEXT NOT NULL,
        index_stats_json TEXT NOT NULL,
        memory_initialized INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS file_hashes (
        project_id TEXT NOT NULL,
        relative_path TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        mtime_ms INTEGER NOT NULL,
        language TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, relative_path),
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_file_hashes_project ON file_hashes(project_id);

      CREATE TABLE IF NOT EXISTS scan_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL,
        scanned_at TEXT NOT NULL,
        total_files INTEGER NOT NULL,
        hashed_files INTEGER NOT NULL,
        unchanged_files INTEGER NOT NULL,
        removed_files INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  getSettings(): GlobalSettings {
    const row = this.db
      .prepare("SELECT value_json FROM settings WHERE key = 'global'")
      .get() as { value_json: string } | undefined;

    if (!row) {
      const defaults = GlobalSettingsSchema.parse({
        defaultExclusions: [...DEFAULT_EXCLUSIONS],
      });
      this.saveSettings(defaults);
      return defaults;
    }
    return GlobalSettingsSchema.parse(JSON.parse(row.value_json));
  }

  saveSettings(settings: GlobalSettings): GlobalSettings {
    const parsed = GlobalSettingsSchema.parse(settings);
    this.db
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at)
         VALUES ('global', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(JSON.stringify(parsed), new Date().toISOString());
    return parsed;
  }

  listProjects(): ProjectRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, root_path, created_at, updated_at, last_scanned_at,
                exclusions_json, stack_json, git_json, docs_json, commands_json,
                index_stats_json, memory_initialized
         FROM projects ORDER BY updated_at DESC`
      )
      .all() as Array<Record<string, unknown>>;

    return rows.map((row) =>
      ProjectRecordSchema.parse({
        id: row.id,
        name: row.name,
        rootPath: row.root_path,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        lastScannedAt: row.last_scanned_at ?? null,
        exclusions: JSON.parse(String(row.exclusions_json)),
        stack: JSON.parse(String(row.stack_json)),
        git: JSON.parse(String(row.git_json)),
        docs: JSON.parse(String(row.docs_json)),
        commands: JSON.parse(String(row.commands_json)),
        indexStats: JSON.parse(String(row.index_stats_json)),
        memoryInitialized: Boolean(row.memory_initialized),
        watcherActive: false,
      })
    );
  }

  getProject(id: string): ProjectRecord | null {
    return this.listProjects().find((p) => p.id === id) ?? null;
  }

  getFileHashes(projectId: string): Map<string, IndexedFileRecord> {
    const rows = this.db
      .prepare(
        `SELECT relative_path, sha256, size_bytes, mtime_ms, language, updated_at
         FROM file_hashes WHERE project_id = ?`
      )
      .all(projectId) as Array<Record<string, unknown>>;

    const map = new Map<string, IndexedFileRecord>();
    for (const r of rows) {
      const rec: IndexedFileRecord = {
        relativePath: String(r.relative_path),
        sha256: String(r.sha256),
        sizeBytes: Number(r.size_bytes),
        mtimeMs: Number(r.mtime_ms),
        language: r.language ? String(r.language) : null,
        updatedAt: String(r.updated_at),
      };
      map.set(rec.relativePath, rec);
    }
    return map;
  }

  registerProject(folderPath: string, customName?: string): ProjectRecord {
    const safety = validateProjectDirectory(folderPath);
    if (!safety.safe) {
      throw new Error(safety.reason);
    }
    const resolved = safety.resolvedPath;

    const existing = this.listProjects().find(
      (p) => p.rootPath.toLowerCase() === resolved.toLowerCase()
    );
    if (existing) {
      return this.scanProject(existing.id);
    }

    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const project: ProjectRecord = {
      id,
      name: customName?.trim() || path.basename(resolved),
      rootPath: resolved,
      createdAt: now,
      updatedAt: now,
      lastScannedAt: null,
      exclusions: [],
      stack: { languages: [], frameworks: [], packageManagers: [], dependencies: [] },
      git: {
        isGitRepo: false,
        branch: null,
        commitHash: null,
        commitShort: null,
        commitMessage: null,
        commitDate: null,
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
      memoryInitialized: hasStandardizedMemory(resolved),
      watcherActive: false,
    };

    this.upsertProject(project);
    // Automatically apply the DevRelay Development Protocol non-destructively before initial scan
    syncAgentInstructionFile(project.rootPath, "codex", project.name);
    syncAgentInstructionFile(project.rootPath, "gemini", project.name);
    return this.scanProject(id);
  }

  scanProject(projectId: string): ProjectRecord {
    const project = this.getProject(projectId);
    if (!project) throw new Error(`Project not found: ${projectId}`);
    const settings = this.getSettings();

    const existingHashes = this.getFileHashes(projectId);
    const scan = scanIncremental(project.rootPath, existingHashes, project.exclusions, settings);

    this.syncFileHashes(projectId, scan.upserts, scan.removals);

    project.stack = detectStack(project.rootPath, scan.indexedPaths);
    project.git = inspectGit(project.rootPath);
    project.docs = discoverDocs(project.rootPath, scan.indexedPaths);
    project.commands = discoverCommands(project.rootPath);
    project.indexStats = scan.stats;
    project.memoryInitialized = hasStandardizedMemory(project.rootPath);

    if (settings.autoInitializeMemory && !project.memoryInitialized) {
      initializeProjectMemory(project);
      project.memoryInitialized = true;
    }

    const now = new Date().toISOString();
    project.lastScannedAt = now;
    project.updatedAt = now;

    this.upsertProject(project);
    this.db
      .prepare(
        `INSERT INTO scan_runs (project_id, scanned_at, total_files, hashed_files, unchanged_files, removed_files, duration_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        projectId,
        now,
        scan.stats.totalFiles,
        scan.stats.hashedFiles,
        scan.stats.unchangedFiles,
        scan.stats.removedFiles,
        scan.stats.durationMs
      );

    return project;
  }

  updateProjectExclusions(projectId: string, exclusions: string[]): ProjectRecord {
    const project = this.getProject(projectId);
    if (!project) throw new Error(`Project not found: ${projectId}`);
    project.exclusions = exclusions;
    project.updatedAt = new Date().toISOString();
    this.upsertProject(project);
    return this.scanProject(projectId);
  }

  deleteProject(projectId: string): void {
    this.db.prepare("DELETE FROM projects WHERE id = ?").run(projectId);
  }

  private upsertProject(project: ProjectRecord): void {
    this.db
      .prepare(
        `INSERT INTO projects (
          id, name, root_path, created_at, updated_at, last_scanned_at,
          exclusions_json, stack_json, git_json, docs_json, commands_json,
          index_stats_json, memory_initialized
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          root_path = excluded.root_path,
          updated_at = excluded.updated_at,
          last_scanned_at = excluded.last_scanned_at,
          exclusions_json = excluded.exclusions_json,
          stack_json = excluded.stack_json,
          git_json = excluded.git_json,
          docs_json = excluded.docs_json,
          commands_json = excluded.commands_json,
          index_stats_json = excluded.index_stats_json,
          memory_initialized = excluded.memory_initialized`
      )
      .run(
        project.id,
        project.name,
        project.rootPath,
        project.createdAt,
        project.updatedAt,
        project.lastScannedAt,
        JSON.stringify(project.exclusions),
        JSON.stringify(project.stack),
        JSON.stringify(project.git),
        JSON.stringify(project.docs),
        JSON.stringify(project.commands),
        JSON.stringify(project.indexStats),
        project.memoryInitialized ? 1 : 0
      );
  }

  private syncFileHashes(
    projectId: string,
    upserts: IndexedFileRecord[],
    removals: string[]
  ): void {
    if (upserts.length === 0 && removals.length === 0) return;
    this.db.exec("BEGIN");
    try {
      const upsertStmt = this.db.prepare(
        `INSERT INTO file_hashes (project_id, relative_path, sha256, size_bytes, mtime_ms, language, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, relative_path) DO UPDATE SET
           sha256 = excluded.sha256,
           size_bytes = excluded.size_bytes,
           mtime_ms = excluded.mtime_ms,
           language = excluded.language,
           updated_at = excluded.updated_at`
      );
      for (const rec of upserts) {
        upsertStmt.run(
          projectId,
          rec.relativePath,
          rec.sha256,
          rec.sizeBytes,
          rec.mtimeMs,
          rec.language,
          rec.updatedAt
        );
      }

      const delStmt = this.db.prepare(
        "DELETE FROM file_hashes WHERE project_id = ? AND relative_path = ?"
      );
      for (const rel of removals) {
        delStmt.run(projectId, rel);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }
}
