use std::collections::HashMap;
use std::path::PathBuf;

use chrono::Utc;
use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use tauri::{AppHandle, Emitter};

use crate::indexer::{is_excluded_path, normalize_rel_path};
use crate::models::FileChangeEvent;

pub struct WatcherManager {
    watchers: HashMap<String, RecommendedWatcher>,
}

impl WatcherManager {
    pub fn new() -> Self {
        Self {
            watchers: HashMap::new(),
        }
    }

    pub fn is_watching(&self, project_id: &str) -> bool {
        self.watchers.contains_key(project_id)
    }

    pub fn start_watching(
        &mut self,
        app: AppHandle,
        project_id: String,
        root_path: PathBuf,
        exclusions: Vec<String>,
    ) -> Result<(), String> {
        if self.watchers.contains_key(&project_id) {
            return Ok(());
        }

        let pid = project_id.clone();
        let root_clone = root_path.clone();

        let mut watcher = RecommendedWatcher::new(
            move |res: Result<Event, notify::Error>| {
                if let Ok(event) = res {
                    let changed: Vec<String> = event
                        .paths
                        .iter()
                        .filter_map(|p| normalize_rel_path(&root_clone, p))
                        .filter(|rel| !is_excluded_path(rel, &exclusions))
                        .collect();

                    if !changed.is_empty() {
                        let payload = FileChangeEvent {
                            project_id: pid.clone(),
                            paths: changed,
                            timestamp: Utc::now().to_rfc3339(),
                        };
                        let _ = app.emit("devrelay://files-changed", payload);
                    }
                }
            },
            Config::default(),
        )
        .map_err(|e| format!("Failed to create filesystem watcher: {e}"))?;

        watcher
            .watch(&root_path, RecursiveMode::Recursive)
            .map_err(|e| format!("Failed to watch {}: {e}", root_path.display()))?;

        self.watchers.insert(project_id, watcher);
        Ok(())
    }

    pub fn stop_watching(&mut self, project_id: &str) {
        self.watchers.remove(project_id);
    }

    pub fn stop_all(&mut self) {
        self.watchers.clear();
    }
}
