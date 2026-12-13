import { execFileSync } from "node:child_process";
import type { GitStatusSummary } from "./schemas.js";

function runGit(rootDir: string, args: string[], trimStart = true): string | null {
  try {
    const raw = execFileSync("git", args, {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    return trimStart ? raw.trim() : raw.trimEnd();
  } catch {
    return null;
  }
}

export function inspectGit(rootDir: string): GitStatusSummary {
  const isInside = runGit(rootDir, ["rev-parse", "--is-inside-work-tree"]);
  if (isInside !== "true") {
    return {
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
    };
  }

  const branch =
    runGit(rootDir, ["rev-parse", "--abbrev-ref", "HEAD"]) ??
    runGit(rootDir, ["symbolic-ref", "--short", "HEAD"]);
  const commitHash = runGit(rootDir, ["rev-parse", "HEAD"]);
  const commitShort = runGit(rootDir, ["rev-parse", "--short", "HEAD"]);
  const commitMessage = runGit(rootDir, ["log", "-1", "--pretty=%s"]);
  const commitDate = runGit(rootDir, ["log", "-1", "--pretty=%cI"]);

  const modifiedFiles: string[] = [];
  const stagedFiles: string[] = [];
  const untrackedFiles: string[] = [];

  const porcelain = runGit(rootDir, ["status", "--porcelain=v1", "-uall"], false);
  if (porcelain) {
    for (const line of porcelain.split(/\r?\n/)) {
      if (line.length < 4) continue;
      const x = line[0];
      const y = line[1];
      const filePath = line.slice(3).trim().replace(/^"|"$/g, "");
      if (x === "?" && y === "?") {
        untrackedFiles.push(filePath);
      } else {
        if (x !== " ") stagedFiles.push(filePath);
        if (y !== " ") modifiedFiles.push(filePath);
      }
    }
  }

  let ahead = 0;
  let behind = 0;
  const counts = runGit(rootDir, ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]);
  if (counts) {
    const parts = counts.split(/\s+/);
    if (parts.length === 2) {
      ahead = Number.parseInt(parts[0], 10) || 0;
      behind = Number.parseInt(parts[1], 10) || 0;
    }
  }

  return {
    isGitRepo: true,
    branch,
    commitHash,
    commitShort,
    commitMessage,
    commitDate,
    isDirty: modifiedFiles.length > 0 || stagedFiles.length > 0 || untrackedFiles.length > 0,
    modifiedFiles,
    stagedFiles,
    untrackedFiles,
    ahead,
    behind,
  };
}
