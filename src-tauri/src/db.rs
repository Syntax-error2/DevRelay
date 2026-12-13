use std::collections::HashMap;
use std::path::Path;

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};

use crate::models::{GlobalSettings, IndexedFileRecord, ProjectRecord};

pub struct Database {
    conn: Connection,
}

impl Database {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("Failed to create db dir: {e}"))?;
        }
        let conn = Connection::open(path).map_err(|e| format!("Failed to open SQLite: {e}"))?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(|e| format!("Failed to set WAL mode: {e}"))?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| format!("Failed to enable foreign keys: {e}"))?;

        let db = Self { conn };
        db.init_schema()?;
        Ok(db)
    }

    fn init_schema(&self) -> Result<(), String> {
        self.conn
            .execute_batch(
                "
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

                CREATE INDEX IF NOT EXISTS idx_file_hashes_project
                    ON file_hashes(project_id);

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
                ",
            )
            .map_err(|e| format!("Failed to initialize SQLite schema: {e}"))
    }

    pub fn get_settings(&self) -> Result<GlobalSettings, String> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT value_json FROM settings WHERE key = 'global'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to query settings: {e}"))?;

        match raw {
            Some(json) => serde_json::from_str(&json)
                .map_err(|e| format!("Failed to parse settings JSON: {e}")),
            None => {
                let defaults = GlobalSettings::default();
                self.save_settings(&defaults)?;
                Ok(defaults)
            }
        }
    }

    pub fn save_settings(&self, settings: &GlobalSettings) -> Result<(), String> {
        let json = serde_json::to_string(settings)
            .map_err(|e| format!("Failed to serialize settings: {e}"))?;
        let now = Utc::now().to_rfc3339();
        self.conn
            .execute(
                "INSERT INTO settings (key, value_json, updated_at)
                 VALUES ('global', ?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
                params![json, now],
            )
            .map_err(|e| format!("Failed to save settings: {e}"))?;
        Ok(())
    }

    pub fn upsert_project(&self, project: &ProjectRecord) -> Result<(), String> {
        let exclusions_json = serde_json::to_string(&project.exclusions).map_err(|e| e.to_string())?;
        let stack_json = serde_json::to_string(&project.stack).map_err(|e| e.to_string())?;
        let git_json = serde_json::to_string(&project.git).map_err(|e| e.to_string())?;
        let docs_json = serde_json::to_string(&project.docs).map_err(|e| e.to_string())?;
        let commands_json = serde_json::to_string(&project.commands).map_err(|e| e.to_string())?;
        let index_stats_json = serde_json::to_string(&project.index_stats).map_err(|e| e.to_string())?;

        self.conn
            .execute(
                "INSERT INTO projects (
                    id, name, root_path, created_at, updated_at, last_scanned_at,
                    exclusions_json, stack_json, git_json, docs_json, commands_json,
                    index_stats_json, memory_initialized
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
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
                    memory_initialized = excluded.memory_initialized",
                params![
                    project.id,
                    project.name,
                    project.root_path,
                    project.created_at,
                    project.updated_at,
                    project.last_scanned_at,
                    exclusions_json,
                    stack_json,
                    git_json,
                    docs_json,
                    commands_json,
                    index_stats_json,
                    if project.memory_initialized { 1 } else { 0 }
                ],
            )
            .map_err(|e| format!("Failed to upsert project: {e}"))?;
        Ok(())
    }

    pub fn list_projects(&self) -> Result<Vec<ProjectRecord>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, name, root_path, created_at, updated_at, last_scanned_at,
                        exclusions_json, stack_json, git_json, docs_json, commands_json,
                        index_stats_json, memory_initialized
                 FROM projects
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| format!("Failed to prepare list_projects: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                let exclusions_json: String = row.get(6)?;
                let stack_json: String = row.get(7)?;
                let git_json: String = row.get(8)?;
                let docs_json: String = row.get(9)?;
                let commands_json: String = row.get(10)?;
                let index_stats_json: String = row.get(11)?;
                let memory_init: i64 = row.get(12)?;

                Ok(ProjectRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    root_path: row.get(2)?,
                    created_at: row.get(3)?,
                    updated_at: row.get(4)?,
                    last_scanned_at: row.get(5)?,
                    exclusions: serde_json::from_str(&exclusions_json).unwrap_or_default(),
                    stack: serde_json::from_str(&stack_json).unwrap_or_default(),
                    git: serde_json::from_str(&git_json).unwrap_or_default(),
                    docs: serde_json::from_str(&docs_json).unwrap_or_default(),
                    commands: serde_json::from_str(&commands_json).unwrap_or_default(),
                    index_stats: serde_json::from_str(&index_stats_json).unwrap_or_default(),
                    memory_initialized: memory_init != 0,
                    watcher_active: false,
                })
            })
            .map_err(|e| format!("Failed to query projects: {e}"))?;

        let mut projects = Vec::new();
        for item in rows {
            projects.push(item.map_err(|e| format!("Failed to read project row: {e}"))?);
        }
        Ok(projects)
    }

    pub fn get_project(&self, id: &str) -> Result<Option<ProjectRecord>, String> {
        let projects = self.list_projects()?;
        Ok(projects.into_iter().find(|p| p.id == id))
    }

    pub fn get_project_by_path(&self, root_path: &str) -> Result<Option<ProjectRecord>, String> {
        let projects = self.list_projects()?;
        Ok(projects
            .into_iter()
            .find(|p| p.root_path.eq_ignore_ascii_case(root_path)))
    }

    pub fn delete_project(&self, id: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM projects WHERE id = ?1", params![id])
            .map_err(|e| format!("Failed to delete project: {e}"))?;
        Ok(())
    }

    pub fn get_file_hashes(
        &self,
        project_id: &str,
    ) -> Result<HashMap<String, IndexedFileRecord>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT relative_path, sha256, size_bytes, mtime_ms, language, updated_at
                 FROM file_hashes
                 WHERE project_id = ?1",
            )
            .map_err(|e| format!("Failed to prepare get_file_hashes: {e}"))?;

        let rows = stmt
            .query_map(params![project_id], |row| {
                Ok(IndexedFileRecord {
                    relative_path: row.get(0)?,
                    sha256: row.get(1)?,
                    size_bytes: row.get::<_, i64>(2)? as u64,
                    mtime_ms: row.get(3)?,
                    language: row.get(4)?,
                    updated_at: row.get(5)?,
                })
            })
            .map_err(|e| format!("Failed to query file_hashes: {e}"))?;

        let mut map = HashMap::new();
        for item in rows {
            let rec = item.map_err(|e| format!("Failed to read file hash row: {e}"))?;
            map.insert(rec.relative_path.clone(), rec);
        }
        Ok(map)
    }

    pub fn sync_file_hashes(
        &mut self,
        project_id: &str,
        upserts: &[IndexedFileRecord],
        removals: &[String],
    ) -> Result<(), String> {
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("Failed to begin transaction: {e}"))?;

        {
            let mut upsert_stmt = tx
                .prepare(
                    "INSERT INTO file_hashes (
                        project_id, relative_path, sha256, size_bytes, mtime_ms, language, updated_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                    ON CONFLICT(project_id, relative_path) DO UPDATE SET
                        sha256 = excluded.sha256,
                        size_bytes = excluded.size_bytes,
                        mtime_ms = excluded.mtime_ms,
                        language = excluded.language,
                        updated_at = excluded.updated_at",
                )
                .map_err(|e| format!("Failed to prepare upsert file_hashes: {e}"))?;

            for rec in upserts {
                upsert_stmt
                    .execute(params![
                        project_id,
                        rec.relative_path,
                        rec.sha256,
                        rec.size_bytes as i64,
                        rec.mtime_ms,
                        rec.language,
                        rec.updated_at
                    ])
                    .map_err(|e| format!("Failed to upsert file hash: {e}"))?;
            }
        }

        {
            let mut del_stmt = tx
                .prepare("DELETE FROM file_hashes WHERE project_id = ?1 AND relative_path = ?2")
                .map_err(|e| format!("Failed to prepare delete file_hashes: {e}"))?;
            for rel in removals {
                del_stmt
                    .execute(params![project_id, rel])
                    .map_err(|e| format!("Failed to delete stale file hash: {e}"))?;
            }
        }

        tx.commit()
            .map_err(|e| format!("Failed to commit file hash sync: {e}"))?;
        Ok(())
    }

    pub fn record_scan_run(
        &self,
        project_id: &str,
        total_files: usize,
        hashed_files: usize,
        unchanged_files: usize,
        removed_files: usize,
        duration_ms: u64,
    ) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        self.conn
            .execute(
                "INSERT INTO scan_runs (project_id, scanned_at, total_files, hashed_files, unchanged_files, removed_files, duration_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    project_id,
                    now,
                    total_files as i64,
                    hashed_files as i64,
                    unchanged_files as i64,
                    removed_files as i64,
                    duration_ms as i64
                ],
            )
            .map_err(|e| format!("Failed to record scan_run: {e}"))?;
        Ok(())
    }
}
