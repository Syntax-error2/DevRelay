import type { IndexedFileRecord, ProjectRecord } from "@devrelay/core";
import {
  BookOpen,
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  FileCode2,
  FolderGit2,
  GitBranch,
  HardDrive,
  Play,
  Plus,
  RefreshCw,
  Shield,
  Sparkles,
  Terminal,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ContextContinuityPanel } from "@/components/ContextContinuityPanel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  checkExternalCheckpoints,
  createGitWorktree,
  type ExternalCheckpointStatusDto,
  type GitWorktreeDto,
  listGitWorktrees,
  listIndexedFiles,
  runApprovedVerification,
  syncExternalCheckpoint,
  type VerificationRunDto,
} from "@/lib/backend";
import { cn, formatBytes, formatRelativeTime } from "@/lib/utils";

interface ProjectWorkspaceProps {
  project: ProjectRecord;
  scanning: boolean;
  onScan: () => void;
  onRemove: () => void;
  onToggleWatcher: (enabled: boolean) => void;
  onInitMemory: () => void;
  onSaveExclusions: (exclusions: string[]) => Promise<void>;
}

type WorkspaceTab = "stack" | "context" | "git" | "docs" | "files";

export function ProjectWorkspace({
  project,
  scanning,
  onScan,
  onRemove,
  onToggleWatcher,
  onInitMemory,
  onSaveExclusions,
}: ProjectWorkspaceProps) {
  const [tab, setTab] = useState<WorkspaceTab>("stack");
  const [files, setFiles] = useState<IndexedFileRecord[]>([]);
  const [fileFilter, setFileFilter] = useState("");
  const [exclusionsDraft, setExclusionsDraft] = useState(project.exclusions.join("\n"));
  const [savingExclusions, setSavingExclusions] = useState(false);
  const [extStatus, setExtStatus] = useState<ExternalCheckpointStatusDto | null>(null);
  const [syncingExt, setSyncingExt] = useState(false);
  const [syncBannerMsg, setSyncBannerMsg] = useState<string | null>(null);
  const [worktrees, setWorktrees] = useState<GitWorktreeDto[]>([]);
  const [newWtAgent, setNewWtAgent] = useState("gemini");
  const [wtMessage, setWtMessage] = useState<string | null>(null);
  const [runningCmd, setRunningCmd] = useState<string | null>(null);
  const [lastVerifyRun, setLastVerifyRun] = useState<VerificationRunDto | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  useEffect(() => {
    if (!project.git.isGitRepo) {
      setWorktrees([]);
      return;
    }
    let cancelled = false;
    listGitWorktrees(project.id)
      .then((list) => {
        if (!cancelled) setWorktrees(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [project.id, project.git.isGitRepo]);

  async function handleCreateWorktree() {
    setWtMessage(null);
    try {
      const res = await createGitWorktree(project.id, newWtAgent);
      setWtMessage(`Created worktree for ${res.agent} on branch ${res.branch}`);
      setWorktrees(await listGitWorktrees(project.id));
    } catch (err) {
      setWtMessage(String(err));
    }
  }

  async function handleRunVerification(cmd: string) {
    setRunningCmd(cmd);
    setVerifyError(null);
    try {
      const run = await runApprovedVerification(project.id, cmd);
      setLastVerifyRun(run);
    } catch (err) {
      setVerifyError(String(err));
    } finally {
      setRunningCmd(null);
    }
  }

  useEffect(() => {
    let cancelled = false;
    checkExternalCheckpoints(project.id)
      .then((st) => {
        if (!cancelled) setExtStatus(st);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [project.id, project.lastScannedAt]);

  async function handleOneClickExternalSync() {
    setSyncingExt(true);
    setSyncBannerMsg(null);
    try {
      const res = await syncExternalCheckpoint(project.id, extStatus?.trackedSource ?? undefined);
      setSyncBannerMsg(res.message);
      const refreshed = await checkExternalCheckpoints(project.id);
      setExtStatus(refreshed);
    } catch (err) {
      setSyncBannerMsg(String(err));
    } finally {
      setSyncingExt(false);
    }
  }

  useEffect(() => {
    setExclusionsDraft(project.exclusions.join("\n"));
  }, [project.id, project.exclusions]);

  useEffect(() => {
    let cancelled = false;
    listIndexedFiles(project.id)
      .then((rows) => {
        if (!cancelled) setFiles(rows);
      })
      .catch(() => {
        if (!cancelled) setFiles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, project.lastScannedAt]);

  const filteredFiles = useMemo(() => {
    const q = fileFilter.trim().toLowerCase();
    if (!q) return files.slice(0, 200);
    return files.filter((f) => f.relativePath.toLowerCase().includes(q)).slice(0, 200);
  }, [files, fileFilter]);

  const gitChangeCount =
    project.git.modifiedFiles.length +
    project.git.stagedFiles.length +
    project.git.untrackedFiles.length;

  async function handleSaveExclusions() {
    setSavingExclusions(true);
    try {
      const parsed = exclusionsDraft
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      await onSaveExclusions(parsed);
    } finally {
      setSavingExclusions(false);
    }
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Header */}
      <header className="flex items-center justify-between gap-4 border-b border-subtle bg-surface px-5 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-sm font-semibold tracking-tight">{project.name}</h1>
            {project.git.isGitRepo ? (
              <Badge tone={project.git.isDirty ? "amber" : "green"}>
                <GitBranch className="h-3 w-3" />
                {project.git.branch ?? "HEAD"}
                {project.git.commitShort ? ` · ${project.git.commitShort}` : ""}
              </Badge>
            ) : (
              <Badge tone="neutral">Non-Git Folder</Badge>
            )}
            {project.memoryInitialized ? (
              <Badge tone="blue">
                <CheckCircle2 className="h-3 w-3" />
                .devrelay ready
              </Badge>
            ) : (
              <Button variant="secondary" size="sm" onClick={onInitMemory}>
                Init .devrelay
              </Button>
            )}
          </div>
          <p className="mt-0.5 truncate font-mono text-[11px] text-muted">{project.rootPath}</p>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onToggleWatcher(!project.watcherActive)}
            title="Toggle filesystem watcher"
          >
            {project.watcherActive ? (
              <>
                <Eye className="h-3.5 w-3.5 text-emerald-500" />
                Watching
              </>
            ) : (
              <>
                <EyeOff className="h-3.5 w-3.5 text-muted" />
                Watch Off
              </>
            )}
          </Button>
          <Button variant="default" size="sm" onClick={onScan} disabled={scanning}>
            <RefreshCw className={cn("h-3.5 w-3.5", scanning && "animate-spin")} />
            {scanning ? "Scanning..." : "Incremental Scan"}
          </Button>
          <Button variant="ghost" size="icon" onClick={onRemove} title="Remove project">
            <Trash2 className="h-3.5 w-3.5 text-muted hover:text-red-500" />
          </Button>
        </div>
      </header>

      {/* External Checkpoint Recovery Banner (One-Click User-Approved Sync) */}
      {(extStatus?.trackedSource || syncBannerMsg) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-subtle bg-blue-500/5 px-5 py-2 text-xs">
          <div className="min-w-0">
            <span className="font-medium text-foreground">
              {extStatus?.status === "placeholder_needs_import"
                ? "Placeholder .devrelay/checkpoint.md detected"
                : extStatus?.status === "external_updated"
                  ? "External checkpoint updated"
                  : "External checkpoint linked"}
              :
            </span>{" "}
            <span className="font-mono text-[11px] text-muted">
              {extStatus?.trackedSource ?? "none"}
            </span>
            {syncBannerMsg && <span className="ml-2 text-emerald-500">· {syncBannerMsg}</span>}
          </div>
          <Button
            variant="default"
            size="sm"
            onClick={handleOneClickExternalSync}
            disabled={syncingExt}
          >
            {syncingExt
              ? "Syncing..."
              : extStatus?.status === "in_sync"
                ? "Re-check Sync"
                : "Approve & Sync Checkpoint"}
          </Button>
        </div>
      )}

      {/* Metrics Strip */}
      <section className="grid grid-cols-4 gap-3 border-b border-subtle bg-background px-5 py-3">
        <div className="rounded-md border border-subtle bg-surface px-3 py-2">
          <div className="flex items-center justify-between text-[11px] text-muted">
            <span>Indexed Files</span>
            <HardDrive className="h-3.5 w-3.5" />
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-base font-semibold">{project.indexStats.totalFiles}</span>
            <span className="text-[11px] text-muted">
              {formatBytes(project.indexStats.totalBytes)}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-muted">
            {project.indexStats.hashedFiles} hashed · {project.indexStats.unchangedFiles} cached ·{" "}
            {project.indexStats.durationMs}ms
          </div>
        </div>

        <div className="rounded-md border border-subtle bg-surface px-3 py-2">
          <div className="flex items-center justify-between text-[11px] text-muted">
            <span>Working Tree</span>
            <FolderGit2 className="h-3.5 w-3.5" />
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-base font-semibold">
              {project.git.isGitRepo ? gitChangeCount : "—"}
            </span>
            <span className="text-[11px] text-muted">
              {project.git.isGitRepo
                ? project.git.isDirty
                  ? "uncommitted changes"
                  : "clean"
                : "not a git repo"}
            </span>
          </div>
          <div className="mt-0.5 truncate text-[11px] text-muted">
            {project.git.commitMessage ?? `Last scan: ${formatRelativeTime(project.lastScannedAt)}`}
          </div>
        </div>

        <div className="rounded-md border border-subtle bg-surface px-3 py-2">
          <div className="flex items-center justify-between text-[11px] text-muted">
            <span>Detected Stack</span>
            <Cpu className="h-3.5 w-3.5" />
          </div>
          <div className="mt-1 flex flex-wrap gap-1">
            {project.stack.frameworks.length > 0 ? (
              project.stack.frameworks.slice(0, 3).map((fw) => (
                <Badge key={fw} tone="blue">
                  {fw}
                </Badge>
              ))
            ) : project.stack.languages.length > 0 ? (
              project.stack.languages.slice(0, 3).map((lang) => (
                <Badge key={lang} tone="neutral">
                  {lang}
                </Badge>
              ))
            ) : (
              <span className="text-xs text-muted">Generic repository</span>
            )}
          </div>
          <div className="mt-1 text-[11px] text-muted">
            {project.stack.dependencies.length} dependencies ·{" "}
            {project.stack.packageManagers.join(", ") || "no pkg manager"}
          </div>
        </div>

        <div className="rounded-md border border-subtle bg-surface px-3 py-2">
          <div className="flex items-center justify-between text-[11px] text-muted">
            <span>Docs & Commands</span>
            <Terminal className="h-3.5 w-3.5" />
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-base font-semibold">{project.docs.length}</span>
            <span className="text-[11px] text-muted">docs</span>
            <span className="text-base font-semibold">{project.commands.length}</span>
            <span className="text-[11px] text-muted">commands</span>
          </div>
          <div className="mt-0.5 text-[11px] text-muted">
            {project.indexStats.excludedCount} excluded paths protected
          </div>
        </div>
      </section>

      {/* Tabs */}
      <nav className="flex items-center gap-1 border-b border-subtle bg-surface px-5 pt-2">
        {(
          [
            { id: "stack", label: "Stack & Dependencies", icon: Cpu },
            { id: "context", label: "Context & Checkpoints", icon: Sparkles },
            { id: "git", label: `Git Status (${gitChangeCount})`, icon: GitBranch },
            { id: "docs", label: "Docs & Commands", icon: BookOpen },
            { id: "files", label: "Indexed Files & Exclusions", icon: FileCode2 },
          ] as const
        ).map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={cn(
              "flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition-colors cursor-pointer",
              tab === id
                ? "border-blue-500 text-foreground"
                : "border-transparent text-muted hover:text-foreground"
            )}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </nav>

      {/* Tab Body */}
      <div className="flex-1 overflow-auto p-5">
        {tab === "stack" && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="space-y-4">
              <div className="rounded-md border border-subtle bg-surface p-3.5">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Languages
                </h2>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {project.stack.languages.length > 0 ? (
                    project.stack.languages.map((l) => <Badge key={l}>{l}</Badge>)
                  ) : (
                    <span className="text-xs text-muted">None detected</span>
                  )}
                </div>
              </div>
              <div className="rounded-md border border-subtle bg-surface p-3.5">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Frameworks & Tooling
                </h2>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {project.stack.frameworks.length > 0 ? (
                    project.stack.frameworks.map((f) => (
                      <Badge key={f} tone="blue">
                        {f}
                      </Badge>
                    ))
                  ) : (
                    <span className="text-xs text-muted">None detected</span>
                  )}
                </div>
              </div>
            </div>

            <div className="rounded-md border border-subtle bg-surface p-3.5 lg:col-span-2">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Dependencies ({project.stack.dependencies.length})
                </h2>
              </div>
              {project.stack.dependencies.length === 0 ? (
                <p className="mt-3 text-xs text-muted">No dependency manifest entries detected.</p>
              ) : (
                <div className="mt-2 max-h-[380px] overflow-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-surface text-[11px] text-muted">
                      <tr className="border-b border-subtle">
                        <th className="py-1.5 pr-3 font-medium">Package</th>
                        <th className="py-1.5 pr-3 font-medium">Version</th>
                        <th className="py-1.5 pr-3 font-medium">Source</th>
                        <th className="py-1.5 font-medium">Scope</th>
                      </tr>
                    </thead>
                    <tbody>
                      {project.stack.dependencies.slice(0, 120).map((dep) => (
                        <tr
                          key={`${dep.source}:${dep.name}`}
                          className="border-b border-subtle/50 last:border-0"
                        >
                          <td className="py-1.5 pr-3 font-mono text-[11px]">{dep.name}</td>
                          <td className="py-1.5 pr-3 font-mono text-[11px] text-muted">
                            {dep.version}
                          </td>
                          <td className="py-1.5 pr-3 text-[11px] text-muted">{dep.source}</td>
                          <td className="py-1.5">
                            <Badge tone={dep.dev ? "neutral" : "green"}>
                              {dep.dev ? "dev" : "runtime"}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "context" && <ContextContinuityPanel project={project} />}

        {tab === "git" && (
          <div className="space-y-4">
            {!project.git.isGitRepo ? (
              <div className="rounded-md border border-subtle bg-surface p-5 text-xs text-muted">
                This folder is not a Git repository. DevRelay still indexes files, detects stack,
                and maintains <code>.devrelay/</code> memory.
              </div>
            ) : (
              <>
                <div className="rounded-md border border-subtle bg-surface p-3.5">
                  <div className="flex flex-wrap items-center gap-4 text-xs">
                    <div>
                      <span className="text-muted">Branch: </span>
                      <span className="font-mono font-medium">{project.git.branch ?? "HEAD"}</span>
                    </div>
                    <div>
                      <span className="text-muted">Commit: </span>
                      <span className="font-mono">{project.git.commitShort ?? "unborn"}</span>
                    </div>
                    <div>
                      <span className="text-muted">Sync: </span>
                      <span>
                        ↑{project.git.ahead} / ↓{project.git.behind}
                      </span>
                    </div>
                  </div>
                  {project.git.commitMessage && (
                    <p className="mt-2 text-xs text-muted">{project.git.commitMessage}</p>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  {[
                    { title: "Staged", list: project.git.stagedFiles, tone: "green" as const },
                    { title: "Modified", list: project.git.modifiedFiles, tone: "amber" as const },
                    { title: "Untracked", list: project.git.untrackedFiles, tone: "blue" as const },
                  ].map((group) => (
                    <div
                      key={group.title}
                      className="rounded-md border border-subtle bg-surface p-3.5"
                    >
                      <div className="flex items-center justify-between">
                        <h3 className="text-xs font-semibold">{group.title}</h3>
                        <Badge tone={group.tone}>{group.list.length}</Badge>
                      </div>
                      <ul className="mt-2 max-h-64 space-y-1 overflow-auto font-mono text-[11px] text-muted">
                        {group.list.length === 0 ? (
                          <li>None</li>
                        ) : (
                          group.list.map((f) => (
                            <li key={f} className="truncate">
                              {f}
                            </li>
                          ))
                        )}
                      </ul>
                    </div>
                  ))}
                </div>

                {/* Managed Git Worktrees for Parallel Agents */}
                <div className="rounded-md border border-subtle bg-surface p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                        Managed Git Worktrees ({worktrees.length})
                      </h3>
                      <p className="text-[11px] text-muted">
                        Isolate parallel AI agents on separate branches without file lock conflicts.
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <select
                        value={newWtAgent}
                        onChange={(e) => setNewWtAgent(e.target.value)}
                        className="h-7 rounded border border-subtle bg-background px-2 text-xs"
                      >
                        <option value="codex">codex</option>
                        <option value="gemini">gemini</option>
                        <option value="claude">claude</option>
                      </select>
                      <Button variant="secondary" size="sm" onClick={handleCreateWorktree}>
                        <Plus className="h-3.5 w-3.5" />
                        Create Worktree
                      </Button>
                    </div>
                  </div>
                  {wtMessage && <div className="text-[11px] text-emerald-500">{wtMessage}</div>}
                  {worktrees.length > 0 && (
                    <div className="space-y-1">
                      {worktrees.map((wt) => (
                        <div
                          key={wt.path}
                          className="flex items-center justify-between gap-2 rounded border border-subtle/60 bg-background px-2.5 py-1.5 text-[11px]"
                        >
                          <div className="min-w-0 truncate font-mono">{wt.path}</div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Badge tone={wt.isMain ? "blue" : "green"}>
                              {wt.branch ?? "detached"}
                            </Badge>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {tab === "docs" && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-md border border-subtle bg-surface p-3.5">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
                Discovered Documentation ({project.docs.length})
              </h2>
              <div className="mt-2 space-y-1.5">
                {project.docs.length === 0 ? (
                  <p className="text-xs text-muted">No documentation files detected.</p>
                ) : (
                  project.docs.map((doc) => (
                    <div
                      key={doc.path}
                      className="flex items-center justify-between gap-2 rounded border border-subtle/60 bg-background px-2.5 py-1.5"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium">{doc.title}</div>
                        <div className="truncate font-mono text-[11px] text-muted">{doc.path}</div>
                      </div>
                      <Badge tone={doc.kind === "agent-instructions" ? "blue" : "neutral"}>
                        {doc.kind}
                      </Badge>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="rounded-md border border-subtle bg-surface p-3.5">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
                Discovered Test & Build Commands ({project.commands.length})
              </h2>
              <div className="mt-2 space-y-1.5">
                {project.commands.length === 0 ? (
                  <p className="text-xs text-muted">No runnable build/test commands detected.</p>
                ) : (
                  project.commands.map((cmd) => (
                    <div
                      key={`${cmd.source}:${cmd.name}`}
                      className="flex items-center justify-between gap-2 rounded border border-subtle/60 bg-background px-2.5 py-1.5"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-mono text-xs">{cmd.command}</div>
                        <div className="text-[11px] text-muted">
                          {cmd.name} · from {cmd.source}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Badge tone={cmd.kind === "test" ? "green" : "neutral"}>{cmd.kind}</Badge>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={runningCmd !== null}
                          onClick={() => handleRunVerification(cmd.command)}
                          title="Run approved command and record evidence"
                        >
                          <Play className="h-3 w-3" />
                          {runningCmd === cmd.command ? "Running..." : "Run"}
                        </Button>
                      </div>
                    </div>
                  ))
                )}
              </div>
              {verifyError && (
                <div className="mt-2 rounded border border-red-500/40 bg-red-500/10 p-2 text-[11px] text-red-400">
                  {verifyError}
                </div>
              )}
              {lastVerifyRun && (
                <div className="mt-3 rounded border border-subtle bg-background p-2.5 text-[11px] space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-medium">{lastVerifyRun.command}</span>
                    <Badge tone={lastVerifyRun.status === "passed" ? "green" : "red"}>
                      {lastVerifyRun.status} (exit {lastVerifyRun.exitCode} · {lastVerifyRun.durationMs}ms)
                    </Badge>
                  </div>
                  <pre className="max-h-36 overflow-auto font-mono text-[10px] text-muted whitespace-pre-wrap">
                    {lastVerifyRun.outputExcerpt}
                  </pre>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "files" && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="rounded-md border border-subtle bg-surface p-3.5 lg:col-span-2">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Hash-Cached Files ({files.length})
                </h2>
                <input
                  value={fileFilter}
                  onChange={(e) => setFileFilter(e.target.value)}
                  placeholder="Filter path..."
                  className="h-7 w-56 rounded border border-subtle bg-background px-2 text-xs outline-none focus:border-blue-500"
                />
              </div>
              <div className="mt-2 max-h-[380px] overflow-auto">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-surface text-[11px] text-muted">
                    <tr className="border-b border-subtle">
                      <th className="py-1.5 pr-3 font-medium">Path</th>
                      <th className="py-1.5 pr-3 font-medium">Lang</th>
                      <th className="py-1.5 pr-3 font-medium">Size</th>
                      <th className="py-1.5 font-medium">SHA-256</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredFiles.map((f) => (
                      <tr key={f.relativePath} className="border-b border-subtle/40 last:border-0">
                        <td className="py-1 pr-3 font-mono text-[11px]">{f.relativePath}</td>
                        <td className="py-1 pr-3 text-[11px] text-muted">{f.language ?? "—"}</td>
                        <td className="py-1 pr-3 text-[11px] text-muted">
                          {formatBytes(f.sizeBytes)}
                        </td>
                        <td className="py-1 font-mono text-[11px] text-muted">
                          {f.sha256.slice(0, 12)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-md border border-subtle bg-surface p-3.5">
              <div className="flex items-center gap-1.5">
                <Shield className="h-3.5 w-3.5 text-blue-500" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Project Exclusions
                </h2>
              </div>
              <p className="mt-1 text-[11px] text-muted">
                One pattern per line. Global exclusions, <code>.gitignore</code>, and secret files (
                <code>.env*</code>, keys) are always enforced.
              </p>
              <textarea
                value={exclusionsDraft}
                onChange={(e) => setExclusionsDraft(e.target.value)}
                rows={10}
                placeholder={"generated/\n*.snap\nfixtures/large"}
                className="mt-2 w-full rounded border border-subtle bg-background p-2 font-mono text-xs outline-none focus:border-blue-500"
              />
              <Button
                className="mt-2 w-full"
                variant="default"
                size="sm"
                disabled={savingExclusions}
                onClick={handleSaveExclusions}
              >
                {savingExclusions ? "Applying & Reindexing..." : "Save & Reindex"}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
