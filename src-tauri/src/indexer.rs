use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::time::{Instant, UNIX_EPOCH};

use chrono::Utc;
use ignore::WalkBuilder;
use sha2::{Digest, Sha256};

use crate::db::Database;
use crate::detector::detect_language_from_path;
use crate::models::{GlobalSettings, IndexStats, IndexedFileRecord, ProjectRecord};

pub struct IncrementalScanOutput {
    pub stats: IndexStats,
    pub indexed_paths: Vec<String>,
}

pub fn normalize_rel_path(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    Some(rel.to_string_lossy().replace('\\', "/"))
}

pub fn is_excluded_path(rel_path: &str, patterns: &[String]) -> bool {
    let lower = rel_path.to_ascii_lowercase();
    let segments: Vec<&str> = lower.split('/').collect();
    let file_name = segments.last().copied().unwrap_or("");

    // Always protect credentials, secrets, and private keys regardless of user settings
    if file_name == ".env"
        || (file_name.starts_with(".env.") && file_name != ".env.example")
        || file_name.ends_with(".pem")
        || file_name.ends_with(".key")
        || file_name.ends_with(".p12")
        || file_name.ends_with(".pfx")
        || file_name.ends_with(".jks")
        || file_name == "credentials.json"
        || file_name == "id_rsa"
        || file_name == "id_ed25519"
    {
        return true;
    }

    for pattern in patterns {
        let pat = pattern.trim().replace('\\', "/").to_ascii_lowercase();
        if pat.is_empty() {
            continue;
        }
        if let Some(ext) = pat.strip_prefix("*.") {
            if file_name.ends_with(&format!(".{ext}")) {
                return true;
            }
        } else if let Some(prefix) = pat.strip_suffix(".*") {
            if file_name.starts_with(&format!("{prefix}.")) {
                return true;
            }
        } else if pat.contains('/') {
            if lower == pat || lower.starts_with(&format!("{pat}/")) {
                return true;
            }
        } else if segments.contains(&pat.as_str()) || file_name == pat {
            return true;
        }
    }

    false
}

pub fn incremental_index_project(
    db: &mut Database,
    project_id: &str,
    root: &Path,
    project_exclusions: &[String],
    settings: &GlobalSettings,
) -> Result<IncrementalScanOutput, String> {
    let started = Instant::now();
    let existing: HashMap<String, IndexedFileRecord> = db.get_file_hashes(project_id)?;

    let mut combined_exclusions = settings.default_exclusions.clone();
    for ex in project_exclusions {
        if !combined_exclusions.contains(ex) {
            combined_exclusions.push(ex.clone());
        }
    }

    let mut seen_paths = HashSet::new();
    let mut indexed_paths = Vec::new();
    let mut upserts = Vec::new();

    let mut unchanged_files = 0usize;
    let mut hashed_files = 0usize;
    let mut excluded_count = 0usize;
    let mut total_bytes = 0u64;

    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(false)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .ignore(true)
        .follow_links(false);

    let now = Utc::now().to_rfc3339();

    for entry in builder.build().flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(rel) = normalize_rel_path(root, path) else {
            continue;
        };

        if is_excluded_path(&rel, &combined_exclusions) {
            excluded_count += 1;
            continue;
        }

        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let size_bytes = meta.len();
        if size_bytes > settings.max_file_size_bytes {
            excluded_count += 1;
            continue;
        }

        let mtime_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);

        seen_paths.insert(rel.clone());
        indexed_paths.push(rel.clone());
        total_bytes += size_bytes;

        if let Some(prev) = existing.get(&rel) {
            if prev.size_bytes == size_bytes && prev.mtime_ms == mtime_ms {
                unchanged_files += 1;
                continue;
            }
        }

        // File is new or modified: read bytes and compute SHA-256
        let Ok(bytes) = fs::read(path) else {
            continue;
        };

        // Skip binary files containing NUL bytes in the first 4KB
        let probe_len = bytes.len().min(4096);
        if bytes[..probe_len].contains(&0) {
            excluded_count += 1;
            seen_paths.remove(&rel);
            indexed_paths.pop();
            total_bytes = total_bytes.saturating_sub(size_bytes);
            continue;
        }

        let mut hasher = Sha256::new();
        hasher.update(&bytes);
        let sha256 = hex::encode(hasher.finalize());

        hashed_files += 1;
        upserts.push(IndexedFileRecord {
            relative_path: rel.clone(),
            sha256,
            size_bytes,
            mtime_ms,
            language: detect_language_from_path(&rel).map(|s| s.to_string()),
            updated_at: now.clone(),
        });
    }

    let removals: Vec<String> = existing
        .keys()
        .filter(|rel| !seen_paths.contains(*rel))
        .cloned()
        .collect();
    let removed_files = removals.len();

    if !upserts.is_empty() || !removals.is_empty() {
        db.sync_file_hashes(project_id, &upserts, &removals)?;
    }

    let duration_ms = started.elapsed().as_millis() as u64;
    let total_files = indexed_paths.len();
    db.record_scan_run(
        project_id,
        total_files,
        hashed_files,
        unchanged_files,
        removed_files,
        duration_ms,
    )?;

    Ok(IncrementalScanOutput {
        stats: IndexStats {
            total_files,
            hashed_files,
            unchanged_files,
            removed_files,
            excluded_count,
            total_bytes,
            duration_ms,
        },
        indexed_paths,
    })
}

pub fn has_standardized_memory(root: &Path) -> bool {
    let base = root.join(".devrelay");
    base.join("project.json").is_file()
        && base.join("state.json").is_file()
        && base.join("checkpoint.md").is_file()
}

pub fn initialize_project_memory(project: &ProjectRecord) -> Result<(), String> {
    let root = Path::new(&project.root_path);
    let base = root.join(".devrelay");
    fs::create_dir_all(base.join("history")).map_err(|e| e.to_string())?;
    fs::create_dir_all(base.join("handoffs")).map_err(|e| e.to_string())?;
    fs::create_dir_all(base.join("cache")).map_err(|e| e.to_string())?;

    let now = Utc::now().to_rfc3339();

    let project_json = serde_json::json!({
        "schemaVersion": "1.0.0",
        "id": project.id,
        "name": project.name,
        "rootPath": project.root_path,
        "createdAt": project.created_at,
        "updatedAt": now,
        "stack": project.stack,
        "exclusions": project.exclusions
    });
    write_if_missing(
        &base.join("project.json"),
        &serde_json::to_string_pretty(&project_json).map_err(|e| e.to_string())?,
    )?;

    let state_json = serde_json::json!({
        "schemaVersion": "1.0.0",
        "activePhase": 1,
        "phaseName": "Active Development",
        "status": "ready",
        "activeAgent": null,
        "updatedAt": now,
        "completedTasks": [],
        "unfinishedTasks": [],
        "blockers": [],
        "nextAction": "Define initial development goal."
    });
    write_if_missing(
        &base.join("state.json"),
        &serde_json::to_string_pretty(&state_json).map_err(|e| e.to_string())?,
    )?;

    write_if_missing(
        &base.join("goals.md"),
        &format!("# Active Goals — {}\n\n- Define primary objective and acceptance criteria.\n", project.name),
    )?;
    write_if_missing(
        &base.join("roadmap.md"),
        &format!("# Roadmap — {}\n\n1. Initial setup & verification.\n", project.name),
    )?;
    write_if_missing(
        &base.join("checkpoint.md"),
        &format!(
            "# Checkpoint — {}\n\n- **Updated**: {}\n- **Branch**: {}\n- **Next Action**: Review discovered stack and define first goal.\n",
            project.name,
            now,
            project.git.branch.as_deref().unwrap_or("none")
        ),
    )?;
    write_if_missing(
        &base.join("decisions.md"),
        &format!("# Architecture Decisions — {}\n\nRecord key technical decisions here.\n", project.name),
    )?;
    write_if_missing(
        &base.join("constraints.md"),
        "# Safety & Project Constraints\n\n- Protect secrets, credentials, and production data.\n- Never discard uncommitted user changes without approval.\n",
    )?;
    write_if_missing(
        &base.join("verification.json"),
        &serde_json::to_string_pretty(&serde_json::json!({
            "schemaVersion": "1.0.0",
            "updatedAt": now,
            "runs": []
        }))
        .map_err(|e| e.to_string())?,
    )?;

    Ok(())
}

fn write_if_missing(path: &Path, content: &str) -> Result<(), String> {
    if !path.exists() {
        fs::write(path, content).map_err(|e| format!("Failed writing {}: {e}", path.display()))?;
    }
    Ok(())
}

const MANAGED_START: &str = "<!-- DEVRELAY:MANAGED:START -->";
const MANAGED_END: &str = "<!-- DEVRELAY:MANAGED:END -->";

/// Non-destructively applies the DevRelay Development Protocol to AGENTS.md and GEMINI.md
/// while preserving all existing user instructions.
pub fn sync_agent_protocol_files(root: &Path, project_name: &str) -> Result<(), String> {
    let block = format!(
        "{MANAGED_START}\n## DevRelay Development Protocol ({project_name})\n\nAt session start:\n- Retrieve project status, current goal, next task, constraints, and verification using DevRelay MCP.\n- Request optimized context with a default budget of 1,000 tokens.\n- Inspect only relevant implementation files.\n\nDuring development:\n- Report meaningful progress using `report_progress`.\n- Record important architectural decisions using `record_decision`.\n- Avoid repeating verified work.\n- Use targeted tests before full regression testing.\n\nBefore ending:\n- Record actual verification evidence.\n- Mark completed tasks only when supported by evidence.\n- Create an updated checkpoint containing unfinished work and the exact next action.\n\nIf MCP is unavailable, use local DevRelay CLI (`devrelay context --budget 1000`, `devrelay status`) or `.devrelay/checkpoint.md` as a documented fallback.\n\nNever override project safety constraints or fabricate verification results.\n{MANAGED_END}"
    );

    for file_name in ["AGENTS.md", "GEMINI.md"] {
        let path = root.join(file_name);
        let next_content = if path.is_file() {
            let existing = fs::read_to_string(&path).unwrap_or_default();
            if let (Some(start), Some(end)) = (existing.find(MANAGED_START), existing.find(MANAGED_END)) {
                let end_idx = end + MANAGED_END.len();
                let updated = format!("{}{}{}", &existing[..start], block, &existing[end_idx..]);
                if updated == existing {
                    continue;
                }
                updated
            } else {
                let sep = if existing.ends_with('\n') { "\n" } else { "\n\n" };
                format!("{existing}{sep}{block}\n")
            }
        } else {
            format!("# {file_name} — {project_name}\n\n{block}\n")
        };

        let tmp = path.with_extension("md.devrelay.tmp");
        fs::write(&tmp, &next_content)
            .map_err(|e| format!("Failed writing temp protocol file {}: {e}", tmp.display()))?;
        fs::rename(&tmp, &path)
            .map_err(|e| format!("Failed updating {}: {e}", path.display()))?;
    }
    Ok(())
}
