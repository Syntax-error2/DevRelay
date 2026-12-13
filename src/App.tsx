import type {
  AutomationPolicy,
  CanonicalProjectState,
  GlobalSettings,
  ProjectRecord,
} from "@devrelay/core";
import {
  Activity,
  Command,
  Cpu,
  FolderKanban,
  FolderPlus,
  GitBranch,
  LayoutDashboard,
  Layers,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Settings,
  Sparkles,
  Sun,
  Target,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AgentRelayView } from "@/components/AgentRelayView";
import { AnalyticsView, type LocalAnalyticsSnapshot } from "@/components/AnalyticsView";
import {
  type ActivityFeedItem,
  AutomationCenterView,
} from "@/components/AutomationCenterView";
import { CommandPalette, type PaletteCommand } from "@/components/CommandPalette";
import { ContextContinuityPanel } from "@/components/ContextContinuityPanel";
import { ProjectOverview } from "@/components/ProjectOverview";
import { ProjectWorkspace } from "@/components/ProjectWorkspace";
import { RightInspector } from "@/components/RightInspector";
import { SettingsView } from "@/components/SettingsView";
import { StatusBar } from "@/components/StatusBar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  checkExternalCheckpoints,
  type ExternalCheckpointStatusDto,
  getCanonicalState,
  getSettings,
  initProjectMemory,
  isTauriRuntime,
  listProjects,
  pickProjectFolder,
  registerProject,
  removeProject,
  saveSettings,
  scanProject,
  subscribeFileChanges,
  syncExternalCheckpoint,
  toggleProjectWatcher,
  updateProjectExclusions,
} from "@/lib/backend";
import { cn } from "@/lib/utils";

type NavSection =
  | "overview"
  | "projects"
  | "goals"
  | "automation"
  | "context"
  | "activity"
  | "settings";

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: typeof LayoutDashboard }> = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "projects", label: "Projects", icon: FolderKanban },
  { id: "goals", label: "Goals", icon: Target },
  { id: "automation", label: "Automation", icon: Cpu },
  { id: "context", label: "Context", icon: Sparkles },
  { id: "activity", label: "Activity", icon: Activity },
  { id: "settings", label: "Settings", icon: Settings },
];

const LAYOUT_KEY = "devrelay.layout.v2";

function loadLayoutPrefs(): { leftOpen: boolean; rightOpen: boolean; leftWidth: number; rightWidth: number } {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // ignore
  }
  return { leftOpen: true, rightOpen: true, leftWidth: 244, rightWidth: 284 };
}

export function App() {
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [nav, setNav] = useState<NavSection>("overview");
  const [contextTab, setContextTab] = useState<"optimizer" | "relay">("optimizer");
  const [settings, setSettings] = useState<GlobalSettings | null>(null);
  const [canonical, setCanonical] = useState<CanonicalProjectState | null>(null);
  const [extStatus, setExtStatus] = useState<ExternalCheckpointStatusDto | null>(null);
  const [scanningId, setScanningId] = useState<string | null>(null);
  const [syncingExt, setSyncingExt] = useState(false);
  const [manualPath, setManualPath] = useState("");
  const [showManualInput, setShowManualInput] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [activeAgent, setActiveAgent] = useState("codex");
  const [automationPolicy, setAutomationPolicy] = useState<AutomationPolicy>("assisted");
  const [automationPaused, setAutomationPaused] = useState(false);
  const [layout, setLayout] = useState(loadLayoutPrefs);
  const [activityFeed, setActivityFeed] = useState<ActivityFeedItem[]>([
    {
      id: "boot",
      timestamp: new Date().toISOString(),
      message: "DevRelay v0.2.1 initialized in Assisted automation mode",
      tone: "info",
    },
  ]);
  const [metrics, setMetrics] = useState<LocalAnalyticsSnapshot>({
    sessions: 1,
    estimatedContextTokens: 420,
    estimatedReductionPercent: 68,
    checkpoints: 1,
    completedTasks: 0,
    failedTests: 0,
    interruptions: 0,
    handoffs: 0,
    repeatedScans: 0,
    redundantWorkDetected: 0,
  });
  const [error, setError] = useState<string | null>(null);

  const pushActivity = useCallback((message: string, tone: ActivityFeedItem["tone"] = "info") => {
    setActivityFeed((prev) => [
      { id: crypto.randomUUID(), timestamp: new Date().toISOString(), message, tone },
      ...prev.slice(0, 40),
    ]);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
    } catch {
      // ignore
    }
  }, [layout]);

  const applyTheme = useCallback((theme: GlobalSettings["theme"]) => {
    const root = document.documentElement;
    if (theme === "light") {
      root.classList.remove("dark");
    } else if (theme === "dark") {
      root.classList.add("dark");
    } else {
      const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      root.classList.toggle("dark", prefersDark);
    }
  }, []);

  useEffect(() => {
    Promise.all([listProjects(), getSettings()])
      .then(([loadedProjects, loadedSettings]) => {
        setProjects(loadedProjects);
        if (loadedProjects.length > 0) setSelectedId(loadedProjects[0].id);
        setSettings(loadedSettings);
        applyTheme(loadedSettings.theme);
      })
      .catch((err) => setError(String(err)));
  }, [applyTheme]);

  const refreshCanonicalAndExternal = useCallback(async (projectId: string) => {
    const [can, ext] = await Promise.all([
      getCanonicalState(projectId).catch(() => null),
      checkExternalCheckpoints(projectId).catch(() => null),
    ]);
    setCanonical(can);
    setExtStatus(ext);
  }, []);

  useEffect(() => {
    if (!selectedId) {
      setCanonical(null);
      setExtStatus(null);
      return;
    }
    refreshCanonicalAndExternal(selectedId);
  }, [selectedId, refreshCanonicalAndExternal]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    subscribeFileChanges((event) => {
      if (automationPaused || automationPolicy === "manual") return;
      scanProject(event.projectId)
        .then((updated) => {
          setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
          pushActivity(`Incremental scan completed for ${updated.name}`, "info");
          if (event.projectId === selectedId) {
            refreshCanonicalAndExternal(event.projectId);
          }
        })
        .catch(() => {});
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [automationPaused, automationPolicy, selectedId, pushActivity, refreshCanonicalAndExternal]);

  const selectedProject = projects.find((p) => p.id === selectedId) ?? null;

  async function handleAddFolder() {
    setError(null);
    if (isTauriRuntime()) {
      const picked = await pickProjectFolder();
      if (!picked) return;
      await handleRegisterPath(picked);
    } else {
      setShowManualInput((v) => !v);
    }
  }

  async function handleRegisterPath(folderPath: string) {
    if (!folderPath.trim()) return;
    setError(null);
    try {
      const created = await registerProject(folderPath.trim());
      setProjects((prev) => [created, ...prev.filter((p) => p.id !== created.id)]);
      setSelectedId(created.id);
      setNav("overview");
      setManualPath("");
      setShowManualInput(false);
      pushActivity(`Registered project ${created.name}`, "success");
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleScan(id: string) {
    setError(null);
    setScanningId(id);
    try {
      const updated = await scanProject(id);
      setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      setMetrics((m) => ({ ...m, repeatedScans: m.repeatedScans + 1 }));
      await refreshCanonicalAndExternal(id);
      pushActivity(
        `Scanned ${updated.name}: ${updated.indexStats.hashedFiles} hashed, ${updated.indexStats.unchangedFiles} cached`,
        "info"
      );
    } catch (err) {
      setError(String(err));
    } finally {
      setScanningId(null);
    }
  }

  async function handleSyncExternal() {
    if (!selectedProject) return;
    setSyncingExt(true);
    setError(null);
    try {
      const res = await syncExternalCheckpoint(
        selectedProject.id,
        extStatus?.trackedSource ?? undefined
      );
      await refreshCanonicalAndExternal(selectedProject.id);
      pushActivity(res.message, res.synced ? "success" : "info");
    } catch (err) {
      setError(String(err));
    } finally {
      setSyncingExt(false);
    }
  }

  async function handleRemove(id: string) {
    setError(null);
    try {
      await removeProject(id);
      setProjects((prev) => {
        const next = prev.filter((p) => p.id !== id);
        if (selectedId === id) setSelectedId(next[0]?.id ?? null);
        return next;
      });
      pushActivity("Unregistered workspace (project files preserved on disk)", "info");
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleToggleWatcher(id: string, enabled: boolean) {
    const active = await toggleProjectWatcher(id, enabled);
    setProjects((prev) => prev.map((p) => (p.id === id ? { ...p, watcherActive: active } : p)));
  }

  async function handleInitMemory(id: string) {
    const updated = await initProjectMemory(id);
    setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
  }

  async function handleSaveExclusions(id: string, exclusions: string[]) {
    const updated = await updateProjectExclusions(id, exclusions);
    setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
  }

  async function handleSaveSettings(next: GlobalSettings) {
    const saved = await saveSettings(next);
    setSettings(saved);
    applyTheme(saved.theme);
  }

  function quickToggleTheme() {
    if (!settings) return;
    handleSaveSettings({ ...settings, theme: settings.theme === "dark" ? "light" : "dark" });
  }

  const contextBudgetLabel =
    settings?.defaultContextMode === "ultra"
      ? "Ultra (300–500)"
      : settings?.defaultContextMode === "minimal"
        ? "Minimal (500–1k)"
        : settings?.defaultContextMode === "deep"
          ? "Deep (6k–12k)"
          : "Balanced (2k–4k)";

  const paletteCommands = useMemo<PaletteCommand[]>(
    () => [
      ...NAV_ITEMS.map((item) => ({
        id: `nav-${item.id}`,
        label: `Go to ${item.label}`,
        group: "Navigate",
        onSelect: () => setNav(item.id),
      })),
      {
        id: "action-add-project",
        label: "Register Project Folder",
        group: "Project",
        onSelect: () => handleAddFolder(),
      },
      {
        id: "action-theme",
        label: "Toggle Light / Dark Theme",
        group: "UI",
        onSelect: () => quickToggleTheme(),
      },
      {
        id: "action-toggle-inspector",
        label: "Toggle Right Inspector Panel",
        group: "Layout",
        onSelect: () => setLayout((l) => ({ ...l, rightOpen: !l.rightOpen })),
      },
      ...(selectedProject
        ? [
            {
              id: "action-scan",
              label: `Incremental Scan (${selectedProject.name})`,
              group: "Project",
              onSelect: () => handleScan(selectedProject.id),
            },
          ]
        : []),
    ],
    [selectedProject, settings]
  );

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-app text-foreground">
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        commands={paletteCommands}
      />

      {/* Three-Panel Workspace */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Left Sidebar */}
        {layout.leftOpen && (
          <aside
            style={{ width: layout.leftWidth }}
            className="flex shrink-0 flex-col border-r border-subtle bg-sidebar"
          >
            <div className="flex items-center justify-between border-b border-subtle px-3.5 py-3">
              <div className="flex items-center gap-2 min-w-0">
                <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-[#528BFF]/15 text-accent">
                  <Layers className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-semibold leading-none text-foreground">
                    DevRelay
                  </div>
                  <div className="mt-0.5 font-mono text-[10px] text-muted">v0.3.0</div>
                </div>
              </div>

              <div className="flex items-center gap-0.5">
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setPaletteOpen(true)}
                  title="Command Palette (Ctrl+K)"
                >
                  <Command className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={quickToggleTheme}
                  title="Toggle light/dark theme"
                >
                  {settings?.theme === "light" ? (
                    <Moon className="h-3.5 w-3.5" />
                  ) : (
                    <Sun className="h-3.5 w-3.5" />
                  )}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setLayout((l) => ({ ...l, leftOpen: false }))}
                  title="Collapse sidebar"
                >
                  <PanelLeftClose className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>

            {/* Simplified 7-Item Navigation */}
            <nav className="border-b border-subtle p-2 space-y-0.5">
              {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  onClick={() => setNav(id)}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded px-2.5 py-1.5 text-[13px] transition-colors cursor-pointer",
                    nav === id
                      ? "bg-elevated text-foreground font-medium"
                      : "text-secondary hover:bg-elevated/60 hover:text-foreground"
                  )}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{label}</span>
                </button>
              ))}
            </nav>

            {/* Registered Projects */}
            <div className="flex items-center justify-between px-3.5 pt-3 pb-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                Workspaces ({projects.length})
              </span>
              <button
                onClick={handleAddFolder}
                className="text-[12px] font-medium text-accent hover:underline cursor-pointer"
              >
                + Add
              </button>
            </div>

            {showManualInput && (
              <form
                className="px-2.5 pb-2 space-y-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  handleRegisterPath(manualPath);
                }}
              >
                <input
                  value={manualPath}
                  onChange={(e) => setManualPath(e.target.value)}
                  placeholder="C:/path/to/repo"
                  className="h-7 w-full rounded border border-subtle bg-panel px-2 font-mono text-[12px] outline-none focus:border-[#528BFF]"
                />
                <Button type="submit" size="sm" variant="default" className="w-full">
                  Register Path
                </Button>
              </form>
            )}

            <div className="flex-1 overflow-auto px-2 pb-2 space-y-0.5">
              {projects.map((project) => {
                const active = selectedId === project.id;
                return (
                  <button
                    key={project.id}
                    onClick={() => {
                      setSelectedId(project.id);
                      if (nav === "settings" || nav === "activity") setNav("overview");
                    }}
                    className={cn(
                      "w-full rounded px-2.5 py-2 text-left transition-colors cursor-pointer",
                      active
                        ? "bg-elevated text-foreground border border-subtle"
                        : "text-secondary hover:bg-elevated/50 hover:text-foreground border border-transparent"
                    )}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-[13px] font-medium text-foreground">
                        {project.name}
                      </span>
                      {project.git.isDirty && (
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#D29922]" />
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted">
                      {project.git.isGitRepo ? (
                        <span className="inline-flex items-center gap-0.5 font-mono">
                          <GitBranch className="h-2.5 w-2.5" />
                          {project.git.branch ?? "HEAD"}
                        </span>
                      ) : (
                        <span className="font-mono">non-git</span>
                      )}
                      <span className="truncate">
                        · {project.stack.frameworks[0] ?? project.stack.languages[0] ?? "Generic"}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>
        )}

        {/* Main Center Panel */}
        <main className="flex flex-1 min-w-0 flex-col overflow-hidden bg-app">
          {/* Compact Top Utility Strip when panels are collapsed or errors occur */}
          {(!layout.leftOpen || !layout.rightOpen) && (
            <div className="flex items-center justify-between border-b border-subtle bg-sidebar px-3 py-1.5">
              <div className="flex items-center gap-1.5">
                {!layout.leftOpen && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setLayout((l) => ({ ...l, leftOpen: true }))}
                  >
                    <PanelLeftOpen className="h-3.5 w-3.5" />
                    Sidebar
                  </Button>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                {!layout.rightOpen && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setLayout((l) => ({ ...l, rightOpen: true }))}
                  >
                    <PanelRightOpen className="h-3.5 w-3.5" />
                    Inspector
                  </Button>
                )}
              </div>
            </div>
          )}

          {error && (
            <div className="flex items-center justify-between border-b border-[#F85149]/30 bg-[#F85149]/10 px-4 py-2 text-[12px] text-error">
              <span className="truncate">{error}</span>
              <button onClick={() => setError(null)} className="ml-3 underline cursor-pointer">
                Dismiss
              </button>
            </div>
          )}

          {nav === "settings" && settings ? (
            <SettingsView settings={settings} onSave={handleSaveSettings} />
          ) : nav === "automation" ? (
            <AutomationCenterView
              policy={automationPolicy}
              paused={automationPaused}
              onChangePolicy={(p) => {
                setAutomationPolicy(p);
                pushActivity(`Automation policy switched to ${p}`, "info");
              }}
              onTogglePause={() => {
                setAutomationPaused((v) => {
                  pushActivity(v ? "Automation resumed" : "All automation paused", "warning");
                  return !v;
                });
              }}
              activityFeed={activityFeed}
            />
          ) : nav === "activity" ? (
            <AnalyticsView projects={projects} selectedProject={selectedProject} metrics={metrics} />
          ) : nav === "context" ? (
            selectedProject ? (
              <div className="flex h-full flex-col overflow-hidden">
                <header className="flex items-center justify-between border-b border-subtle bg-panel px-6 py-3.5">
                  <div>
                    <h1 className="text-[20px] font-semibold text-foreground">
                      Context & Agent Relay
                    </h1>
                    <p className="text-[12px] text-secondary">
                      Deterministic token optimization and cross-agent handoffs for{" "}
                      {selectedProject.name}.
                    </p>
                  </div>
                  <div className="flex items-center gap-1 rounded-md border border-subtle bg-app p-0.5">
                    <button
                      onClick={() => setContextTab("optimizer")}
                      className={`rounded px-2.5 py-1 text-[12px] font-medium cursor-pointer ${
                        contextTab === "optimizer"
                          ? "bg-elevated text-foreground"
                          : "text-muted hover:text-foreground"
                      }`}
                    >
                      Context Optimizer
                    </button>
                    <button
                      onClick={() => setContextTab("relay")}
                      className={`rounded px-2.5 py-1 text-[12px] font-medium cursor-pointer ${
                        contextTab === "relay"
                          ? "bg-elevated text-foreground"
                          : "text-muted hover:text-foreground"
                      }`}
                    >
                      Agent Relay
                    </button>
                  </div>
                </header>
                <div className="flex-1 overflow-auto p-6">
                  {contextTab === "optimizer" ? (
                    <ContextContinuityPanel project={selectedProject} />
                  ) : (
                    <AgentRelayView
                      project={selectedProject}
                      activeAgent={activeAgent}
                      onSwitchAgent={(a) => {
                        setActiveAgent(a);
                        pushActivity(`Switched active agent to ${a}`, "info");
                      }}
                      onRecordHandoff={() => {
                        setMetrics((m) => ({ ...m, handoffs: m.handoffs + 1 }));
                        pushActivity(`Generated handoff package for ${activeAgent}`, "success");
                      }}
                    />
                  )}
                </div>
              </div>
            ) : (
              <EmptyWelcome onAdd={handleAddFolder} />
            )
          ) : nav === "goals" ? (
            selectedProject ? (
              <div className="flex h-full flex-col overflow-hidden">
                <header className="flex items-center justify-between border-b border-subtle bg-panel px-6 py-3.5">
                  <div>
                    <h1 className="text-[20px] font-semibold text-foreground">
                      Goals & Checkpoints — {selectedProject.name}
                    </h1>
                    <p className="text-[12px] text-secondary">
                      Phase: {canonical ? `${canonical.phaseId} (${canonical.phaseStatus})` : "Active"}
                    </p>
                  </div>
                  <Button variant="secondary" size="sm" onClick={handleSyncExternal} disabled={syncingExt}>
                    {syncingExt ? "Syncing..." : "Sync External Checkpoint"}
                  </Button>
                </header>
                <div className="flex-1 overflow-auto p-6">
                  <ContextContinuityPanel project={selectedProject} />
                </div>
              </div>
            ) : (
              <EmptyWelcome onAdd={handleAddFolder} />
            )
          ) : nav === "projects" && selectedProject ? (
            <ProjectWorkspace
              project={selectedProject}
              scanning={scanningId === selectedProject.id}
              onScan={() => handleScan(selectedProject.id)}
              onRemove={() => handleRemove(selectedProject.id)}
              onToggleWatcher={(enabled) => handleToggleWatcher(selectedProject.id, enabled)}
              onInitMemory={() => handleInitMemory(selectedProject.id)}
              onSaveExclusions={(ex) => handleSaveExclusions(selectedProject.id, ex)}
            />
          ) : selectedProject ? (
            <ProjectOverview
              project={selectedProject}
              canonical={canonical}
              extStatus={extStatus}
              activeAgent={activeAgent}
              scanning={scanningId === selectedProject.id}
              syncingExt={syncingExt}
              onScan={() => handleScan(selectedProject.id)}
              onSyncExternal={handleSyncExternal}
              onSwitchAgent={(a) => {
                setActiveAgent(a);
                pushActivity(`Selected ${a} for continuation`, "info");
              }}
              onOpenContext={() => {
                setContextTab("optimizer");
                setNav("context");
              }}
              onOpenRelay={() => {
                setContextTab("relay");
                setNav("context");
              }}
            />
          ) : (
            <EmptyWelcome onAdd={handleAddFolder} />
          )}
        </main>

        {/* Optional Collapsible Right Inspector */}
        {layout.rightOpen && (
          <div style={{ width: layout.rightWidth }} className="relative shrink-0 hidden lg:block">
            <button
              onClick={() => setLayout((l) => ({ ...l, rightOpen: false }))}
              title="Collapse inspector"
              className="absolute right-2.5 top-2.5 z-10 rounded p-1 text-muted hover:bg-elevated hover:text-foreground cursor-pointer"
            >
              <PanelRightClose className="h-3.5 w-3.5" />
            </button>
            <RightInspector
              project={selectedProject}
              canonical={canonical}
              extStatus={extStatus}
              activeAgent={activeAgent}
              contextBudgetLabel={contextBudgetLabel}
              automationPolicy={automationPolicy}
              automationPaused={automationPaused}
            />
          </div>
        )}
      </div>

      {/* Compact Bottom Status Bar */}
      <StatusBar
        project={selectedProject}
        canonical={canonical}
        activeAgent={activeAgent}
        contextBudgetLabel={contextBudgetLabel}
        automationPaused={automationPaused}
      />
    </div>
  );
}

function EmptyWelcome({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
      <div className="flex h-11 w-11 items-center justify-center rounded-lg border border-subtle bg-panel">
        <Layers className="h-5 w-5 text-accent" />
      </div>
      <h1 className="mt-4 text-[20px] font-semibold tracking-tight text-foreground">
        Welcome to DevRelay
      </h1>
      <p className="mt-1.5 max-w-md text-[13px] text-secondary">
        Register a local software repository to automatically detect its stack, import existing
        checkpoints, track verification evidence, and maintain compact cross-agent context.
      </p>
      <div className="mt-5 flex items-center gap-2.5">
        <Button variant="default" size="md" onClick={onAdd}>
          <FolderPlus className="h-3.5 w-3.5" />
          Add Project Folder
        </Button>
        <Badge tone="neutral">Ctrl+K Command Palette</Badge>
      </div>
    </div>
  );
}

export default App;
