import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface GitWorktreeInfo {
  path: string;
  head: string | null;
  branch: string | null;
  isMain: boolean;
}

function runGit(rootDir: string, args: string[]): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync("git", args, {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    return { ok: true, stdout, stderr: "" };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: String(e.stdout ?? ""),
      stderr: String(e.stderr ?? e.message ?? ""),
    };
  }
}

export function listGitWorktrees(rootDir: string): GitWorktreeInfo[] {
  const res = runGit(rootDir, ["worktree", "list", "--porcelain"]);
  if (!res.ok) return [];

  const blocks = res.stdout.trim().split(/\r?\n\r?\n/);
  const list: GitWorktreeInfo[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i].split(/\r?\n/);
    let wtPath = "";
    let head: string | null = null;
    let branch: string | null = null;

    for (const line of lines) {
      if (line.startsWith("worktree ")) wtPath = line.slice(9).trim().replace(/\\/g, "/");
      else if (line.startsWith("HEAD ")) head = line.slice(5).trim();
      else if (line.startsWith("branch ")) {
        branch = line.slice(7).trim().replace(/^refs\/heads\//, "");
      }
    }

    if (wtPath) {
      list.push({ path: wtPath, head, branch, isMain: i === 0 });
    }
  }
  return list;
}

/**
 * Creates an isolated Git worktree for parallel AI agent execution without colliding on disk.
 */
export function createAgentWorktree(params: {
  rootDir: string;
  agentName: string;
  branchName: string;
  worktreeBaseDir?: string;
}): { ok: boolean; worktreePath: string; branch: string; message: string } {
  const safeSlug = params.branchName.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  const baseDir =
    params.worktreeBaseDir ?? path.join(path.dirname(path.resolve(params.rootDir)), ".devrelay-worktrees");
  fs.mkdirSync(baseDir, { recursive: true });
  const targetPath = path.join(baseDir, `${path.basename(params.rootDir)}-${params.agentName}-${safeSlug}`);

  // Create branch if it does not already exist
  const branchCheck = runGit(params.rootDir, ["rev-parse", "--verify", params.branchName]);
  const args = branchCheck.ok
    ? ["worktree", "add", targetPath, params.branchName]
    : ["worktree", "add", "-b", params.branchName, targetPath];

  const res = runGit(params.rootDir, args);
  if (!res.ok) {
    return {
      ok: false,
      worktreePath: targetPath.replace(/\\/g, "/"),
      branch: params.branchName,
      message: `Failed to create worktree: ${res.stderr.trim()}`,
    };
  }

  return {
    ok: true,
    worktreePath: targetPath.replace(/\\/g, "/"),
    branch: params.branchName,
    message: `Created isolated worktree for ${params.agentName} on branch "${params.branchName}".`,
  };
}

export function removeAgentWorktree(
  rootDir: string,
  worktreePath: string,
  force = false
): { ok: boolean; message: string } {
  const args = force
    ? ["worktree", "remove", "--force", worktreePath]
    : ["worktree", "remove", worktreePath];
  const res = runGit(rootDir, args);
  if (!res.ok) {
    return { ok: false, message: `Failed to remove worktree: ${res.stderr.trim()}` };
  }
  return { ok: true, message: `Removed worktree ${worktreePath}.` };
}
