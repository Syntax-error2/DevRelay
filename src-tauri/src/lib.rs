pub mod checkpoint_sync;
pub mod db;
pub mod detector;
pub mod git;
pub mod indexer;
pub mod models;
pub mod watcher;

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use chrono::Utc;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

use crate::checkpoint_sync::{
    check_external_status, sync_external_checkpoint_in_dir, ExternalCheckpointStatus,
    ExternalSyncOutcome,
};
use crate::db::Database;
use crate::detector::{detect_stack, discover_commands, discover_docs};
use crate::git::inspect_git;
use crate::indexer::{
    has_standardized_memory, incremental_index_project, initialize_project_memory,
    sync_agent_protocol_files,
};
use crate::models::{GlobalSettings, IndexedFileRecord, ProjectRecord};
use crate::watcher::WatcherManager;

pub struct AppState {
    pub db: Mutex<Database>,
    pub watchers: Mutex<WatcherManager>,
}

fn default_db_path() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("DevRelay")
        .join("devrelay.db")
}

fn canonical_root_string(path: &Path) -> Result<String, String> {
    if !path.is_dir() {
        return Err(format!("Directory does not exist: {}", path.display()));
    }
    let normalized = path
        .canonicalize()
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .replace("\\\\?\\", "")
        .replace('\\', "/");
    let trimmed = normalized.trim_end_matches('/');
    let lower = trimmed.to_ascii_lowercase();

    // Block drive roots & protected Windows/Unix system directories
    if lower.len() <= 2 && lower.ends_with(':') || lower.is_empty() || lower == "/" {
        return Err("Cannot register an entire drive root as a project workspace.".to_string());
    }
    for protected in [
        "c:/windows",
        "c:/program files",
        "c:/program files (x86)",
        "c:/programdata",
        "c:/recovery",
    ] {
        if lower == protected || lower.starts_with(&format!("{protected}/")) {
            return Err(format!("Protected system directory cannot be registered: {trimmed}"));
        }
    }
    if let Some(base) = Path::new(trimmed).file_name().and_then(|s| s.to_str()) {
        let b = base.to_ascii_lowercase();
        if matches!(b.as_str(), "node_modules" | "vendor" | "target" | ".git" | ".venv" | "system32") {
            return Err(format!("Protected or dependency directory '{base}' cannot be registered."));
        }
    }

    Ok(trimmed.to_string())
}

pub fn register_and_scan_project_in_db(
    db: &mut Database,
    folder_path: &str,
    custom_name: Option<String>,
) -> Result<ProjectRecord, String> {
    let normalized = canonical_root_string(Path::new(folder_path))?;
    let root = Path::new(&normalized);
    let settings = db.get_settings()?;

    if let Some(existing) = db.get_project_by_path(&normalized)? {
        return rescan_project_in_db(db, &existing.id);
    }

    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let name = custom_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            root.file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("Untitled Project")
                .to_string()
        });

    let mut project = ProjectRecord {
        id: id.clone(),
        name,
        root_path: normalized.clone(),
        created_at: now.clone(),
        updated_at: now.clone(),
        last_scanned_at: None,
        exclusions: Vec::new(),
        stack: Default::default(),
        git: Default::default(),
        docs: Vec::new(),
        commands: Vec::new(),
        index_stats: Default::default(),
        memory_initialized: has_standardized_memory(root),
        watcher_active: false,
    };

    // Insert first so file_hashes foreign key succeeds
    db.upsert_project(&project)?;

    // Automatically apply the DevRelay Development Protocol non-destructively before initial scan
    let _ = sync_agent_protocol_files(root, &project.name);

    let scan = incremental_index_project(db, &id, root, &project.exclusions, &settings)?;
    project.stack = detect_stack(root, &scan.indexed_paths);
    project.git = inspect_git(root);
    project.docs = discover_docs(root, &scan.indexed_paths);
    project.commands = discover_commands(root);
    project.index_stats = scan.stats;
    project.last_scanned_at = Some(Utc::now().to_rfc3339());
    project.updated_at = Utc::now().to_rfc3339();

    if settings.auto_initialize_memory && !project.memory_initialized {
        initialize_project_memory(&project)?;
        project.memory_initialized = true;
    }

    db.upsert_project(&project)?;
    Ok(project)
}

pub fn rescan_project_in_db(db: &mut Database, project_id: &str) -> Result<ProjectRecord, String> {
    let mut project = db
        .get_project(project_id)?
        .ok_or_else(|| format!("Project not found: {project_id}"))?;
    let settings = db.get_settings()?;
    let root = Path::new(&project.root_path);
    if !root.is_dir() {
        return Err(format!("Project folder no longer exists: {}", project.root_path));
    }

    let scan = incremental_index_project(db, &project.id, root, &project.exclusions, &settings)?;
    project.stack = detect_stack(root, &scan.indexed_paths);
    project.git = inspect_git(root);
    project.docs = discover_docs(root, &scan.indexed_paths);
    project.commands = discover_commands(root);
    project.index_stats = scan.stats;
    project.memory_initialized = has_standardized_memory(root);
    project.last_scanned_at = Some(Utc::now().to_rfc3339());
    project.updated_at = Utc::now().to_rfc3339();

    db.upsert_project(&project)?;
    Ok(project)
}

#[tauri::command]
fn list_projects(state: State<'_, AppState>) -> Result<Vec<ProjectRecord>, String> {
    let db = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    let watchers = state
        .watchers
        .lock()
        .map_err(|_| "Watcher lock poisoned".to_string())?;
    let mut projects = db.list_projects()?;
    for p in &mut projects {
        p.watcher_active = watchers.is_watching(&p.id);
    }
    Ok(projects)
}

#[tauri::command]
fn register_project(
    app: AppHandle,
    state: State<'_, AppState>,
    folder_path: String,
    custom_name: Option<String>,
) -> Result<ProjectRecord, String> {
    let (mut project, settings) = {
        let mut db = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let p = register_and_scan_project_in_db(&mut db, &folder_path, custom_name)?;
        let s = db.get_settings()?;
        (p, s)
    };

    if settings.auto_watch_enabled {
        let mut watchers = state
            .watchers
            .lock()
            .map_err(|_| "Watcher lock poisoned".to_string())?;
        let mut combined = settings.default_exclusions;
        combined.extend(project.exclusions.clone());
        if watchers
            .start_watching(app, project.id.clone(), PathBuf::from(&project.root_path), combined)
            .is_ok()
        {
            project.watcher_active = true;
        }
    }

    Ok(project)
}

#[tauri::command]
fn scan_project(state: State<'_, AppState>, project_id: String) -> Result<ProjectRecord, String> {
    let mut project = {
        let mut db = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        rescan_project_in_db(&mut db, &project_id)?
    };
    let watchers = state
        .watchers
        .lock()
        .map_err(|_| "Watcher lock poisoned".to_string())?;
    project.watcher_active = watchers.is_watching(&project.id);
    Ok(project)
}

#[tauri::command]
fn remove_project(state: State<'_, AppState>, project_id: String) -> Result<(), String> {
    {
        let mut watchers = state
            .watchers
            .lock()
            .map_err(|_| "Watcher lock poisoned".to_string())?;
        watchers.stop_watching(&project_id);
    }
    let db = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db.delete_project(&project_id)
}

#[tauri::command]
fn update_project_exclusions(
    state: State<'_, AppState>,
    project_id: String,
    exclusions: Vec<String>,
) -> Result<ProjectRecord, String> {
    let mut db = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    let mut project = db
        .get_project(&project_id)?
        .ok_or_else(|| format!("Project not found: {project_id}"))?;
    project.exclusions = exclusions;
    project.updated_at = Utc::now().to_rfc3339();
    db.upsert_project(&project)?;
    rescan_project_in_db(&mut db, &project_id)
}

#[tauri::command]
fn init_project_memory(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<ProjectRecord, String> {
    let mut db = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    let mut project = db
        .get_project(&project_id)?
        .ok_or_else(|| format!("Project not found: {project_id}"))?;
    initialize_project_memory(&project)?;
    project.memory_initialized = true;
    project.updated_at = Utc::now().to_rfc3339();
    db.upsert_project(&project)?;
    rescan_project_in_db(&mut db, &project_id)
}

#[tauri::command]
fn list_indexed_files(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Vec<IndexedFileRecord>, String> {
    let db = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    let mut files: Vec<IndexedFileRecord> = db.get_file_hashes(&project_id)?.into_values().collect();
    files.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    Ok(files)
}

#[tauri::command]
fn toggle_project_watcher(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    enabled: bool,
) -> Result<bool, String> {
    let (project, settings) = {
        let db = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let p = db
            .get_project(&project_id)?
            .ok_or_else(|| format!("Project not found: {project_id}"))?;
        let s = db.get_settings()?;
        (p, s)
    };

    let mut watchers = state
        .watchers
        .lock()
        .map_err(|_| "Watcher lock poisoned".to_string())?;

    if enabled {
        let mut combined = settings.default_exclusions;
        combined.extend(project.exclusions);
        watchers.start_watching(app, project_id, PathBuf::from(&project.root_path), combined)?;
        Ok(true)
    } else {
        watchers.stop_watching(&project_id);
        Ok(false)
    }
}

#[tauri::command]
fn check_external_checkpoints(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<ExternalCheckpointStatus, String> {
    let db = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    let project = db
        .get_project(&project_id)?
        .ok_or_else(|| format!("Project not found: {project_id}"))?;
    Ok(check_external_status(Path::new(&project.root_path)))
}

#[tauri::command]
fn sync_external_checkpoint(
    state: State<'_, AppState>,
    project_id: String,
    source_path: Option<String>,
) -> Result<ExternalSyncOutcome, String> {
    let db = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    let project = db
        .get_project(&project_id)?
        .ok_or_else(|| format!("Project not found: {project_id}"))?;
    sync_external_checkpoint_in_dir(
        Path::new(&project.root_path),
        &project.id,
        &project.name,
        source_path,
    )
}

#[tauri::command]
fn get_canonical_state(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Option<serde_json::Value>, String> {
    let db = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    let project = db
        .get_project(&project_id)?
        .ok_or_else(|| format!("Project not found: {project_id}"))?;
    let root = Path::new(&project.root_path);
    // Retroactively apply idempotent Development Protocol on safe registered projects
    if canonical_root_string(root).is_ok() {
        let _ = sync_agent_protocol_files(root, &project.name);
        // Automatically repair stale parser versions for already-approved external checkpoints
        if root.join(".devrelay").join("sync-state.json").is_file() {
            let _ = sync_external_checkpoint_in_dir(root, &project.id, &project.name, None);
        }
    }
    let p = root.join(".devrelay").join("canonical-state.json");
    if !p.is_file() {
        return Ok(None);
    }
    let raw = std::fs::read_to_string(p).map_err(|e| e.to_string())?;
    let parsed: serde_json::Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    Ok(Some(parsed))
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> Result<GlobalSettings, String> {
    let db = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db.get_settings()
}

#[tauri::command]
fn save_settings(
    state: State<'_, AppState>,
    settings: GlobalSettings,
) -> Result<GlobalSettings, String> {
    let db = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    db.save_settings(&settings)?;
    Ok(settings)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let db_path = default_db_path();
    let db = Database::open(&db_path).expect("Failed to initialize DevRelay SQLite database");

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            db: Mutex::new(db),
            watchers: Mutex::new(WatcherManager::new()),
        })
        .setup(|app| {
            let show_item = MenuItem::with_id(app, "show", "Open DevRelay", true, None::<&str>)?;
            let pause_item = MenuItem::with_id(app, "pause", "Pause Monitoring", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Exit DevRelay", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &pause_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("DevRelay — Autonomous Development Companion")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                    "pause" => {
                        if let Some(state) = app.try_state::<AppState>() {
                            if let Ok(mut w) = state.watchers.lock() {
                                w.stop_all();
                            }
                        }
                    }
                    "quit" => {
                        if let Some(state) = app.try_state::<AppState>() {
                            if let Ok(mut w) = state.watchers.lock() {
                                w.stop_all();
                            }
                        }
                        app.exit(0);
                    }
                    _ => {}
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _ = tray_builder.build(app);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_projects,
            register_project,
            scan_project,
            remove_project,
            update_project_exclusions,
            init_project_memory,
            list_indexed_files,
            toggle_project_watcher,
            check_external_checkpoints,
            sync_external_checkpoint,
            get_canonical_state,
            get_settings,
            save_settings
        ])
        .run(tauri::generate_context!())
        .expect("error while running DevRelay desktop application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::process::Command;
    use tempfile::TempDir;

    #[test]
    fn phase1_multi_project_stack_git_incremental_and_isolation() {
        let workspace = TempDir::new().unwrap();
        let db_path = workspace.path().join("test.db");

        // Project A: Laravel + PHP + Git
        let repo_a = workspace.path().join("laravel-api");
        fs::create_dir_all(repo_a.join("app")).unwrap();
        fs::write(
            repo_a.join("composer.json"),
            r#"{"require":{"php":"^8.3","laravel/framework":"^11.0"},"require-dev":{"pestphp/pest":"^3.0"}}"#,
        )
        .unwrap();
        fs::write(repo_a.join("artisan"), "#!/usr/bin/env php\n").unwrap();
        fs::write(repo_a.join("app/User.php"), "<?php class User {}").unwrap();
        fs::write(repo_a.join("README.md"), "# Laravel API\n").unwrap();
        fs::write(repo_a.join(".env"), "DB_PASSWORD=supersecret\n").unwrap();

        Command::new("git")
            .current_dir(&repo_a)
            .args(["init", "-b", "main"])
            .output()
            .unwrap();
        Command::new("git")
            .current_dir(&repo_a)
            .args(["config", "user.email", "test@devrelay.local"])
            .output()
            .unwrap();
        Command::new("git")
            .current_dir(&repo_a)
            .args(["config", "user.name", "DevRelay Test"])
            .output()
            .unwrap();
        Command::new("git")
            .current_dir(&repo_a)
            .args(["add", "composer.json", "artisan", "README.md"])
            .output()
            .unwrap();
        Command::new("git")
            .current_dir(&repo_a)
            .args(["commit", "-m", "Initial Laravel commit"])
            .output()
            .unwrap();

        // Project B: Next.js + TypeScript (non-git)
        let repo_b = workspace.path().join("next-web");
        fs::create_dir_all(repo_b.join("src")).unwrap();
        fs::write(
            repo_b.join("package.json"),
            r#"{"name":"next-web","scripts":{"test":"vitest run","build":"next build"},"dependencies":{"next":"15.0.0","react":"19.0.0"},"devDependencies":{"typescript":"5.8.0"}}"#,
        )
        .unwrap();
        fs::write(repo_b.join("src/index.tsx"), "export const Home = () => null;").unwrap();

        let (id_a, id_b) = {
            let mut db = Database::open(&db_path).unwrap();
            let a = register_and_scan_project_in_db(&mut db, repo_a.to_str().unwrap(), None).unwrap();
            let b = register_and_scan_project_in_db(&mut db, repo_b.to_str().unwrap(), None).unwrap();

            assert!(a.stack.languages.contains(&"PHP".to_string()));
            assert!(a.stack.frameworks.contains(&"Laravel".to_string()));
            assert!(a.git.is_git_repo);
            assert_eq!(a.git.branch.as_deref(), Some("main"));
            assert!(a.git.untracked_files.iter().any(|f| f.contains("User.php")));
            assert!(a.memory_initialized);

            // .env must never be indexed
            let files_a = db.get_file_hashes(&a.id).unwrap();
            assert!(!files_a.contains_key(".env"));

            assert!(b.stack.languages.contains(&"TypeScript".to_string()));
            assert!(b.stack.frameworks.contains(&"Next.js".to_string()));
            assert!(!b.git.is_git_repo);
            assert!(b.commands.iter().any(|c| c.command == "npm test"));

            // Incremental rescan with no changes should hash 0 files
            let a_rescan = rescan_project_in_db(&mut db, &a.id).unwrap();
            assert_eq!(a_rescan.index_stats.hashed_files, 0);
            assert!(a_rescan.index_stats.unchanged_files >= 3);

            // Modify 1 file and rescan -> only 1 file re-hashed
            std::thread::sleep(std::time::Duration::from_millis(25));
            fs::write(repo_a.join("app/User.php"), "<?php class User { public int $id; }").unwrap();
            let a_rescan2 = rescan_project_in_db(&mut db, &a.id).unwrap();
            assert_eq!(a_rescan2.index_stats.hashed_files, 1);
            assert!(a_rescan2.index_stats.unchanged_files >= 2);

            (a.id, b.id)
        };

        // Reopen DB (simulates app restart) and verify persistence + strict isolation
        let db2 = Database::open(&db_path).unwrap();
        let persisted = db2.list_projects().unwrap();
        assert_eq!(persisted.len(), 2);
        let hashes_a = db2.get_file_hashes(&id_a).unwrap();
        let hashes_b = db2.get_file_hashes(&id_b).unwrap();
        assert!(hashes_a.contains_key("app/User.php"));
        assert!(!hashes_a.contains_key("src/index.tsx"));
        assert!(hashes_b.contains_key("src/index.tsx"));
        assert!(!hashes_b.contains_key("app/User.php"));
    }
}
