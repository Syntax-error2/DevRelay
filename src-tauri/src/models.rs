use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalSettings {
    pub theme: String,
    pub default_context_mode: String,
    pub default_exclusions: Vec<String>,
    pub auto_watch_enabled: bool,
    pub auto_initialize_memory: bool,
    pub max_file_size_bytes: u64,
}

impl Default for GlobalSettings {
    fn default() -> Self {
        Self {
            theme: "dark".to_string(),
            default_context_mode: "balanced".to_string(),
            default_exclusions: default_exclusion_patterns(),
            auto_watch_enabled: true,
            auto_initialize_memory: true,
            max_file_size_bytes: 1_048_576,
        }
    }
}

pub fn default_exclusion_patterns() -> Vec<String> {
    vec![
        ".git".into(),
        "node_modules".into(),
        "vendor".into(),
        "target".into(),
        "dist".into(),
        "build".into(),
        ".next".into(),
        ".nuxt".into(),
        ".venv".into(),
        "venv".into(),
        "__pycache__".into(),
        ".gradle".into(),
        ".idea".into(),
        ".vscode".into(),
        ".devrelay".into(),
        ".env".into(),
        ".env.*".into(),
        "*.pem".into(),
        "*.key".into(),
        "*.p12".into(),
        "*.pfx".into(),
        "*.jks".into(),
        "credentials.json".into(),
        "secrets".into(),
        "*.exe".into(),
        "*.dll".into(),
        "*.so".into(),
        "*.dylib".into(),
        "*.zip".into(),
        "*.tar.gz".into(),
        "*.png".into(),
        "*.jpg".into(),
        "*.jpeg".into(),
        "*.gif".into(),
        "*.ico".into(),
        "*.pdf".into(),
        "*.mp4".into(),
        "*.sqlite".into(),
        "*.db".into(),
    ]
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DependencyInfo {
    pub name: String,
    pub version: String,
    pub source: String,
    pub dev: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StackProfile {
    pub languages: Vec<String>,
    pub frameworks: Vec<String>,
    pub package_managers: Vec<String>,
    pub dependencies: Vec<DependencyInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusSummary {
    pub is_git_repo: bool,
    pub branch: Option<String>,
    pub commit_hash: Option<String>,
    pub commit_short: Option<String>,
    pub commit_message: Option<String>,
    pub commit_date: Option<String>,
    pub is_dirty: bool,
    pub modified_files: Vec<String>,
    pub staged_files: Vec<String>,
    pub untracked_files: Vec<String>,
    pub ahead: u32,
    pub behind: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocFileInfo {
    pub path: String,
    pub kind: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredCommand {
    pub name: String,
    pub command: String,
    pub kind: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct IndexStats {
    pub total_files: usize,
    pub hashed_files: usize,
    pub unchanged_files: usize,
    pub removed_files: usize,
    pub excluded_count: usize,
    pub total_bytes: u64,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexedFileRecord {
    pub relative_path: String,
    pub sha256: String,
    pub size_bytes: u64,
    pub mtime_ms: i64,
    pub language: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRecord {
    pub id: String,
    pub name: String,
    pub root_path: String,
    pub created_at: String,
    pub updated_at: String,
    pub last_scanned_at: Option<String>,
    pub exclusions: Vec<String>,
    pub stack: StackProfile,
    pub git: GitStatusSummary,
    pub docs: Vec<DocFileInfo>,
    pub commands: Vec<DiscoveredCommand>,
    pub index_stats: IndexStats,
    pub memory_initialized: bool,
    pub watcher_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChangeEvent {
    pub project_id: String,
    pub paths: Vec<String>,
    pub timestamp: String,
}
