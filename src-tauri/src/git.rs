use std::path::Path;
use std::process::Command;

use crate::models::GitStatusSummary;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

fn run_git_raw(root: &Path, args: &[&str]) -> Option<String> {
    let mut cmd = Command::new("git");
    cmd.current_dir(root).args(args);
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).trim_end().to_string())
}

fn run_git(root: &Path, args: &[&str]) -> Option<String> {
    run_git_raw(root, args).map(|s| s.trim().to_string())
}

pub fn inspect_git(root: &Path) -> GitStatusSummary {
    let is_inside = run_git(root, &["rev-parse", "--is-inside-work-tree"])
        .map(|s| s == "true")
        .unwrap_or(false);

    if !is_inside {
        return GitStatusSummary::default();
    }

    let branch = run_git(root, &["rev-parse", "--abbrev-ref", "HEAD"])
        .or_else(|| run_git(root, &["symbolic-ref", "--short", "HEAD"]));

    let commit_hash = run_git(root, &["rev-parse", "HEAD"]);
    let commit_short = run_git(root, &["rev-parse", "--short", "HEAD"]);
    let commit_message = run_git(root, &["log", "-1", "--pretty=%s"]);
    let commit_date = run_git(root, &["log", "-1", "--pretty=%cI"]);

    let mut modified_files = Vec::new();
    let mut staged_files = Vec::new();
    let mut untracked_files = Vec::new();

    if let Some(porcelain) = run_git_raw(root, &["status", "--porcelain=v1", "-uall"]) {
        for line in porcelain.lines() {
            if line.len() < 4 {
                continue;
            }
            let bytes = line.as_bytes();
            let x = bytes[0] as char;
            let y = bytes[1] as char;
            let file_path = line[3..].trim().trim_matches('"').to_string();

            if x == '?' && y == '?' {
                untracked_files.push(file_path);
            } else {
                if x != ' ' {
                    staged_files.push(file_path.clone());
                }
                if y != ' ' {
                    modified_files.push(file_path);
                }
            }
        }
    }

    let mut ahead = 0u32;
    let mut behind = 0u32;
    if let Some(counts) = run_git(
        root,
        &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"],
    ) {
        let parts: Vec<&str> = counts.split_whitespace().collect();
        if parts.len() == 2 {
            ahead = parts[0].parse().unwrap_or(0);
            behind = parts[1].parse().unwrap_or(0);
        }
    }

    let is_dirty =
        !modified_files.is_empty() || !staged_files.is_empty() || !untracked_files.is_empty();

    GitStatusSummary {
        is_git_repo: true,
        branch,
        commit_hash,
        commit_short,
        commit_message,
        commit_date,
        is_dirty,
        modified_files,
        staged_files,
        untracked_files,
        ahead,
        behind,
    }
}
