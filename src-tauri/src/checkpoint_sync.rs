use std::fs;
use std::path::Path;

use chrono::Utc;
use ignore::WalkBuilder;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::indexer::{is_excluded_path, normalize_rel_path};
use crate::models::default_exclusion_patterns;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalCheckpointCandidate {
    pub relative_path: String,
    pub sha256: String,
    pub size_bytes: u64,
    pub score: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalCheckpointStatus {
    pub placeholder_detected: bool,
    pub status: String,
    pub tracked_source: Option<String>,
    pub candidates: Vec<ExternalCheckpointCandidate>,
    pub external_changed: bool,
}

pub const CURRENT_PARSER_VERSION: &str = "0.2.1";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStateFile {
    pub schema_version: String,
    #[serde(default)]
    pub parser_version: Option<String>,
    pub last_synced_at: String,
    pub source_path: String,
    pub source_sha256: String,
    pub synced_context_version: u32,
    pub synced_context_checksum: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalSyncOutcome {
    pub synced: bool,
    pub deduplicated: bool,
    pub source_path: Option<String>,
    pub source_sha256: Option<String>,
    pub phase_label: Option<String>,
    pub latest_test_summary: Option<String>,
    pub exact_next_action: Option<String>,
    pub message: String,
}

fn sha256_str(s: &str) -> String {
    let mut h = Sha256::new();
    h.update(s.as_bytes());
    hex::encode(h.finalize())
}

fn strip_bom(raw: &str) -> &str {
    raw.strip_prefix('\u{feff}').unwrap_or(raw)
}

fn write_atomic(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("devrelay.tmp");
    fs::write(&tmp, content).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn is_placeholder_checkpoint(root: &Path) -> bool {
    let cp = root.join(".devrelay").join("checkpoint.md");
    let Ok(raw) = fs::read_to_string(&cp) else {
        return true;
    };
    let clean = strip_bom(&raw).trim();
    if clean.is_empty() {
        return true;
    }
    let markers = [
        "Review discovered stack and define first goal.",
        "Review project status and define next task.",
        "Inspect .devrelay/checkpoint.md and begin work.",
        "Define initial development goal.",
    ];
    if markers.iter().any(|m| clean.contains(m)) {
        return true;
    }
    clean.len() <= 240 && !clean.contains("## ")
}

pub fn discover_external_checkpoints(root: &Path) -> Vec<ExternalCheckpointCandidate> {
    let exclusions = default_exclusion_patterns();
    let mut out = Vec::new();

    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(false)
        .git_ignore(true)
        .max_depth(Some(6))
        .follow_links(false);

    for entry in builder.build().flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(rel) = normalize_rel_path(root, path) else {
            continue;
        };
        if rel.starts_with(".devrelay/") || is_excluded_path(&rel, &exclusions) {
            continue;
        }
        let lower = rel.to_ascii_lowercase();
        if !lower.ends_with(".md") {
            continue;
        }
        let fname = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        let mut score = if fname == "development_checkpoint.md" {
            100
        } else if fname == "checkpoint.md" {
            90
        } else if fname.contains("checkpoint") {
            80
        } else if fname == "handoff.md" {
            60
        } else if fname == "progress.md" {
            50
        } else {
            0
        };

        if score == 0 {
            continue;
        }
        if lower.starts_with("docs/qa/") {
            score += 20;
        } else if lower.starts_with("docs/") {
            score += 10;
        }

        if let Ok(raw) = fs::read_to_string(path) {
            let clean = strip_bom(&raw);
            out.push(ExternalCheckpointCandidate {
                relative_path: rel,
                sha256: sha256_str(clean),
                size_bytes: raw.len() as u64,
                score,
            });
        }
    }

    out.sort_by(|a, b| b.score.cmp(&a.score).then(a.relative_path.cmp(&b.relative_path)));
    out
}

fn read_sync_state(root: &Path) -> Option<SyncStateFile> {
    let p = root.join(".devrelay").join("sync-state.json");
    let raw = fs::read_to_string(p).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn check_external_status(root: &Path) -> ExternalCheckpointStatus {
    let placeholder_detected = is_placeholder_checkpoint(root);
    let candidates = discover_external_checkpoints(root);
    let sync_state = read_sync_state(root);

    if candidates.is_empty() {
        return ExternalCheckpointStatus {
            placeholder_detected,
            status: "no_external_found".to_string(),
            tracked_source: sync_state.map(|s| s.source_path),
            candidates,
            external_changed: false,
        };
    }

    let primary = sync_state
        .as_ref()
        .and_then(|s| candidates.iter().find(|c| c.relative_path == s.source_path))
        .unwrap_or(&candidates[0]);

    match sync_state {
        None => ExternalCheckpointStatus {
            placeholder_detected,
            status: if placeholder_detected {
                "placeholder_needs_import".to_string()
            } else {
                "external_updated".to_string()
            },
            tracked_source: Some(primary.relative_path.clone()),
            candidates,
            external_changed: true,
        },
        Some(st) => {
            let changed = primary.sha256 != st.source_sha256;
            ExternalCheckpointStatus {
                placeholder_detected,
                status: if changed {
                    "external_updated".to_string()
                } else {
                    "in_sync".to_string()
                },
                tracked_source: Some(primary.relative_path.clone()),
                candidates,
                external_changed: changed,
            }
        }
    }
}

pub fn sync_external_checkpoint_in_dir(
    root: &Path,
    project_id: &str,
    project_name: &str,
    source_path: Option<String>,
) -> Result<ExternalSyncOutcome, String> {
    let candidates = discover_external_checkpoints(root);
    let chosen = match source_path {
        Some(p) if !p.trim().is_empty() => p.replace('\\', "/"),
        _ => candidates
            .first()
            .map(|c| c.relative_path.clone())
            .ok_or_else(|| "No external checkpoint document discovered.".to_string())?,
    };

    let full = root.join(&chosen);
    let raw = fs::read_to_string(&full)
        .map_err(|e| format!("Failed reading external checkpoint {chosen}: {e}"))?;
    let clean = strip_bom(&raw);
    let hash = sha256_str(clean);

    let placeholder = is_placeholder_checkpoint(root);
    let canonical_exists = root.join(".devrelay").join("canonical-state.json").is_file();
    if let Some(st) = read_sync_state(root) {
        let parser_current = st.parser_version.as_deref() == Some(CURRENT_PARSER_VERSION);
        if st.source_path == chosen && st.source_sha256 == hash && !placeholder && canonical_exists && parser_current {
            return Ok(ExternalSyncOutcome {
                synced: false,
                deduplicated: true,
                source_path: Some(chosen.clone()),
                source_sha256: Some(hash.clone()),
                phase_label: None,
                latest_test_summary: None,
                exact_next_action: None,
                message: format!(
                    "Already in sync with {} (SHA-256 {} unchanged, parser v{}).",
                    chosen,
                    &hash[..12],
                    CURRENT_PARSER_VERSION
                ),
            });
        }
    }

    // Parse key fields from UTF-8 markdown (supporting alphabetic/custom phase IDs, structured verification, explicit next action)
    let mut phase_id = "Active Development".to_string();
    let mut phase_status = "in_progress".to_string();
    let mut phase_label = "Active Development".to_string();
    let mut phase_priority: u8 = 0;
    let mut latest_full_test: Option<String> = None;
    let mut latest_any_test: Option<String> = None;
    let mut tests_passed: Option<u64> = None;
    let mut assertions_count: Option<u64> = None;
    let mut build_status = "unknown".to_string();
    let mut typecheck_status = "unknown".to_string();
    let mut raw_verification: Vec<String> = Vec::new();
    let mut next_action = String::new();
    let mut current_section = String::new();
    let mut constraints: Vec<String> = vec![
        "Never expose, log, or transmit secrets, credentials, API keys, or .env contents."
            .to_string(),
        "Never reset, discard, stash, overwrite, or commit uncommitted user changes without explicit approval.".to_string(),
        "Never fabricate verification results, test passes, or provider usage/quotas.".to_string(),
    ];
    let mut blockers: Vec<String> = Vec::new();

    for raw_line in clean.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('#') {
            current_section = line.trim_start_matches('#').trim().to_ascii_lowercase();
            continue;
        }
        let lower = line.to_ascii_lowercase();
        let cleaned = line.trim_start_matches(['-', '*', ' ']).replace("**", "").trim().to_string();

        if let Some(pid) = extract_phase_identifier(&cleaned) {
            let line_priority: u8 = if current_section.contains("current")
                || current_section.contains("status")
                || current_section.contains("overview")
            {
                3
            } else if current_section.contains("history")
                || current_section.contains("historical")
                || current_section.contains("verification")
                || lower.contains("baseline")
            {
                1
            } else {
                2
            };
            if line_priority >= phase_priority {
                phase_priority = line_priority;
                phase_id = pid;
                phase_status = if lower.contains("completed") || lower.contains("complete") {
                    "completed".to_string()
                } else if lower.contains("verified") {
                    "verified".to_string()
                } else if lower.contains("blocked") {
                    "blocked".to_string()
                } else {
                    "in_progress".to_string()
                };
                phase_label = cleaned.clone();
            }
        }

        if lower.contains("build") && (lower.contains("pass") || lower.contains("succeed") || lower.contains("ok")) {
            build_status = "passed".to_string();
            raw_verification.push(cleaned.clone());
        } else if lower.contains("build") && (lower.contains("fail") || lower.contains("error")) {
            build_status = "failed".to_string();
            raw_verification.push(cleaned.clone());
        }

        if (lower.contains("typecheck") || lower.contains("type-check") || lower.contains("tsc"))
            && (lower.contains("pass") || lower.contains("clean") || lower.contains("0 errors"))
        {
            typecheck_status = "passed".to_string();
            raw_verification.push(cleaned.clone());
        } else if (lower.contains("typecheck") || lower.contains("tsc"))
            && (lower.contains("fail") || lower.contains("error"))
        {
            typecheck_status = "failed".to_string();
            raw_verification.push(cleaned.clone());
        }

        if lower.contains("passing test") || lower.contains("passed test") || (lower.contains("tests") && lower.contains("assertion")) {
            let is_targeted = lower.contains("targeted")
                || lower.contains("subset")
                || lower.contains("partial")
                || lower.contains("focused");
            raw_verification.push(cleaned.clone());
            if !is_targeted {
                latest_full_test = Some(cleaned.clone());
                let (tp, ac) = extract_test_and_assertion_counts(&cleaned);
                if tp.is_some() {
                    tests_passed = tp;
                }
                if ac.is_some() {
                    assertions_count = ac;
                }
            }
            latest_any_test = Some(cleaned.clone());
        }

        if lower.contains("next task:")
            || lower.contains("next action:")
            || lower.contains("exact next action:")
            || lower.starts_with("- next ·")
            || lower.starts_with("- next:")
            || lower.starts_with("next ·")
            || lower.starts_with("next:")
        {
            let rhs = line
                .split_once('·')
                .or_else(|| line.split_once(':'))
                .map(|(_, r)| r)
                .unwrap_or("");
            let trimmed_rhs = rhs.replace("**", "").trim().to_string();
            if !trimmed_rhs.is_empty() {
                next_action = trimmed_rhs;
            }
        } else if (current_section.contains("next action") || current_section.contains("next task") || current_section.contains("next step"))
            && !cleaned.is_empty()
        {
            next_action = cleaned.clone();
        }

        if lower.contains("synthetic qa") || lower.contains("non-git") || lower.contains("read-only") {
            if !constraints.contains(&cleaned) {
                constraints.push(cleaned.clone());
            }
        }
        if lower.starts_with("blocker:") || lower.starts_with("- blocker:") {
            if let Some((_, rhs)) = line.split_once(':') {
                let b = rhs.trim().to_string();
                if !b.is_empty() && !b.to_ascii_lowercase().starts_with("none") {
                    blockers.push(b);
                }
            }
        }
    }

    let test_summary = latest_full_test.or(latest_any_test);
    if next_action.is_empty() {
        next_action = format!("Continue {phase_id}");
    }

    let now = Utc::now().to_rfc3339();
    let prev_ver = read_sync_state(root).map(|s| s.synced_context_version).unwrap_or(0);
    let next_ver = prev_ver + 1;

    let mut md = format!(
        "# Checkpoint v{next_ver} — {project_name}\n\n- **Source**: `{chosen}` (SHA-256 `{}`)\n- **Phase**: {phase_label}\n- **Updated**: {now}\n\n## Exact Next Action\n{next_action}\n",
        &hash[..12]
    );
    if let Some(ref ts) = test_summary {
        md.push_str(&format!("\n## Verification Evidence\n- {ts}\n"));
    }
    if !blockers.is_empty() {
        md.push_str("\n## Known Blockers\n");
        for b in &blockers {
            md.push_str(&format!("- {b}\n"));
        }
    }
    md.push_str("\n## Safety Constraints (Mandatory)\n");
    for c in &constraints {
        md.push_str(&format!("- {c}\n"));
    }

    let base = root.join(".devrelay");
    fs::create_dir_all(base.join("history")).map_err(|e| e.to_string())?;
    write_atomic(&base.join("checkpoint.md"), &md)?;

    let ctx_json = serde_json::json!({
        "schemaVersion": "1.0.0",
        "version": next_ver,
        "projectId": project_id,
        "projectName": project_name,
        "updatedAt": now,
        "trigger": "manual",
        "activeAgent": null,
        "currentGoal": format!("{phase_label} — Next: {next_action}"),
        "activePhase": 1,
        "phaseName": phase_label,
        "completedTasks": [],
        "unfinishedTasks": [next_action],
        "architectureDecisions": [],
        "safetyConstraints": constraints,
        "relevantFiles": [chosen],
        "verificationResults": test_summary.as_ref().map(|s| vec![serde_json::json!({
            "command": format!("imported:{chosen}"),
            "status": "passed",
            "exitCode": 0,
            "timestamp": now,
            "summary": s
        })]).unwrap_or_default(),
        "knownBlockers": blockers,
        "exactNextAction": next_action
    });
    let ctx_str = serde_json::to_string_pretty(&ctx_json).map_err(|e| e.to_string())?;
    let ctx_checksum = sha256_str(&ctx_str);
    write_atomic(&base.join("context.json"), &ctx_str)?;

    let verification_summary_combined = {
        let mut parts: Vec<String> = Vec::new();
        if let Some(ref ts) = test_summary {
            parts.push(ts.clone());
        }
        if build_status != "unknown" {
            parts.push(format!("build {build_status}"));
        }
        if typecheck_status != "unknown" {
            parts.push(format!("typecheck {typecheck_status}"));
        }
        parts.join(" · ")
    };

    let canonical_json = serde_json::json!({
        "schemaVersion": "2.0.0",
        "projectId": project_id,
        "projectName": project_name,
        "rootPath": root.to_string_lossy().replace('\\', "/"),
        "stackSummary": [],
        "isGitRepo": root.join(".git").exists(),
        "gitBranch": null,
        "phaseId": phase_id,
        "phaseStatus": phase_status,
        "currentGoal": format!("{phase_label} — Next: {next_action}"),
        "completedTasks": [],
        "pendingTasks": [next_action],
        "exactNextAction": next_action,
        "verification": if test_summary.is_some() || build_status != "unknown" || typecheck_status != "unknown" {
            serde_json::json!({
                "testsPassed": tests_passed,
                "testsFailed": 0,
                "assertions": assertions_count,
                "buildStatus": build_status,
                "typecheckStatus": typecheck_status,
                "scope": "full_suite",
                "provenance": "reported_checkpoint",
                "source": chosen,
                "timestamp": now,
                "summary": verification_summary_combined,
                "rawEvidence": raw_verification,
                "uncertainFlags": []
            })
        } else {
            serde_json::Value::Null
        },
        "safetyConstraints": constraints,
        "knownBlockers": blockers,
        "externalCheckpointSource": chosen,
        "syncVersion": next_ver,
        "activeAgent": null,
        "lastConfirmedProgress": phase_label,
        "updatedAt": now,
        "automationPolicy": "assisted",
        "uncertainFields": []
    });
    write_atomic(
        &base.join("canonical-state.json"),
        &serde_json::to_string_pretty(&canonical_json).map_err(|e| e.to_string())?,
    )?;

    let state_json = serde_json::json!({
        "schemaVersion": "2.0.0",
        "activePhase": 1,
        "phaseId": phase_id,
        "phaseName": phase_label,
        "phaseStatus": phase_status,
        "status": phase_status,
        "activeAgent": null,
        "updatedAt": now,
        "completedTasks": [],
        "unfinishedTasks": [next_action],
        "blockers": blockers,
        "nextAction": next_action,
        "externalCheckpointSource": chosen
    });
    write_atomic(
        &base.join("state.json"),
        &serde_json::to_string_pretty(&state_json).map_err(|e| e.to_string())?,
    )?;

    let sync_state = SyncStateFile {
        schema_version: "2.0.0".to_string(),
        parser_version: Some(CURRENT_PARSER_VERSION.to_string()),
        last_synced_at: now,
        source_path: chosen.clone(),
        source_sha256: hash.clone(),
        synced_context_version: next_ver,
        synced_context_checksum: ctx_checksum,
    };
    write_atomic(
        &base.join("sync-state.json"),
        &serde_json::to_string_pretty(&sync_state).map_err(|e| e.to_string())?,
    )?;

    Ok(ExternalSyncOutcome {
        synced: true,
        deduplicated: false,
        source_path: Some(chosen.clone()),
        source_sha256: Some(hash),
        phase_label: Some(phase_id),
        latest_test_summary: test_summary,
        exact_next_action: Some(next_action),
        message: format!("Synchronized {chosen} into .devrelay/ (v{next_ver}) without modifying original document."),
    })
}

fn extract_phase_identifier(line: &str) -> Option<String> {
    let words: Vec<&str> = line.split_whitespace().collect();
    for (i, w) in words.iter().enumerate() {
        let lower = w.to_ascii_lowercase();
        if (lower == "phase" || lower == "milestone" || lower == "sprint") && i + 1 < words.len() {
            let next = words[i + 1].trim_matches(|c: char| !c.is_alphanumeric() && c != '.' && c != '-' && c != '_');
            if !next.is_empty() {
                return Some(format!("{} {}", w, next));
            }
        }
    }
    if line.to_ascii_lowercase().contains("production readiness") {
        return Some("Production readiness".to_string());
    }
    None
}

fn extract_test_and_assertion_counts(line: &str) -> (Option<u64>, Option<u64>) {
    let tokens: Vec<String> = line
        .split(|c: char| !c.is_ascii_alphanumeric() && c != ',')
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .collect();
    let mut tests = None;
    let mut assertions = None;
    for i in 0..tokens.len() {
        let cleaned_num = tokens[i].replace(',', "");
        if let Ok(val) = cleaned_num.parse::<u64>() {
            let next1 = tokens.get(i + 1).map(|s| s.to_ascii_lowercase()).unwrap_or_default();
            let next2 = tokens.get(i + 2).map(|s| s.to_ascii_lowercase()).unwrap_or_default();
            if next1.starts_with("test") || next2.starts_with("test") {
                tests = Some(val);
            } else if next1.starts_with("assertion") || next2.starts_with("assertion") {
                assertions = Some(val);
            }
        }
    }
    (tests, assertions)
}
