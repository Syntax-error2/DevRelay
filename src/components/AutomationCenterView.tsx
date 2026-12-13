import type { AutomationPolicy } from "@devrelay/core";
import {
  Activity,
  Bot,
  CheckCircle2,
  Eye,
  GitBranch,
  History,
  Pause,
  Play,
  RefreshCw,
  Shield,
  Sparkles,
  Target,
} from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export interface ActivityFeedItem {
  id: string;
  timestamp: string;
  message: string;
  tone: "info" | "success" | "warning" | "error";
}

interface AutomationModuleItem {
  id: string;
  title: string;
  description: string;
  enabled: boolean;
  status: "active" | "idle" | "paused" | "awaiting_approval";
  lastRun: string;
  nextTrigger: string;
  icon: typeof Eye;
}

interface AutomationCenterViewProps {
  policy: AutomationPolicy;
  paused: boolean;
  onChangePolicy: (policy: AutomationPolicy) => void;
  onTogglePause: () => void;
  activityFeed: ActivityFeedItem[];
}

export function AutomationCenterView({
  policy,
  paused,
  onChangePolicy,
  onTogglePause,
  activityFeed,
}: AutomationCenterViewProps) {
  const [autonomousConfirmed, setAutonomousConfirmed] = useState(false);
  const [modules, setModules] = useState<AutomationModuleItem[]>([
    {
      id: "watching",
      title: "Project Watching",
      description: "Debounced filesystem event monitoring with incremental SHA-256 hashing.",
      enabled: true,
      status: "active",
      lastRun: "Just now",
      nextTrigger: "On file change",
      icon: Eye,
    },
    {
      id: "checkpoint-sync",
      title: "Checkpoint Synchronization",
      description: "Monitors external checkpoint docs and syncs changes without overwriting originals.",
      enabled: true,
      status: "active",
      lastRun: "Synced",
      nextTrigger: "On external checkpoint edit",
      icon: RefreshCw,
    },
    {
      id: "goal-gen",
      title: "Automatic Goal Generation",
      description: "Derives exact next goal from explicit checkpoint actions and blockers.",
      enabled: true,
      status: "idle",
      lastRun: "Ready",
      nextTrigger: "On verification pass",
      icon: Target,
    },
    {
      id: "context-opt",
      title: "Context Optimization",
      description: "Selects smallest context profile (Ultra–Deep) while locking safety constraints.",
      enabled: true,
      status: "idle",
      lastRun: "Ready",
      nextTrigger: "On resume / MCP call",
      icon: Sparkles,
    },
    {
      id: "agent-int",
      title: "Agent Integration",
      description: "Maintains AGENTS.md, GEMINI.md, and local stdio MCP server availability.",
      enabled: true,
      status: "active",
      lastRun: "Verified",
      nextTrigger: "On agent switch",
      icon: Bot,
    },
    {
      id: "session-rec",
      title: "Session Recovery",
      description: "Detects interrupted sessions, corrupted checkpoints, and workspace lock conflicts.",
      enabled: true,
      status: "active",
      lastRun: "Clean",
      nextTrigger: "On startup / lock check",
      icon: History,
    },
    {
      id: "verification",
      title: "Verification Recording",
      description: "Distinguishes locally executed tests from checkpoint-reported evidence.",
      enabled: true,
      status: "idle",
      lastRun: "Ready",
      nextTrigger: "On approved test command",
      icon: CheckCircle2,
    },
    {
      id: "handoff",
      title: "Agent Handoff",
      description: "Generates compact cross-agent handoff bundles when switching AI agents.",
      enabled: true,
      status: "idle",
      lastRun: "Ready",
      nextTrigger: "On agent switch",
      icon: GitBranch,
    },
    {
      id: "safety",
      title: "Safety Monitoring",
      description: "Secret redaction, protected path guards, destructive command blocking, audit log.",
      enabled: true,
      status: "active",
      lastRun: "Enforced",
      nextTrigger: "Always on",
      icon: Shield,
    },
  ]);

  function toggleModule(id: string) {
    if (id === "safety") return; // Safety monitoring stays enforced
    setModules((prev) => prev.map((m) => (m.id === id ? { ...m, enabled: !m.enabled } : m)));
  }

  function handleSelectPolicy(next: AutomationPolicy) {
    if (next === "autonomous" && !autonomousConfirmed) {
      setAutonomousConfirmed(true);
      onChangePolicy("autonomous");
      return;
    }
    onChangePolicy(next);
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-subtle bg-panel px-6 py-4">
        <div>
          <h1 className="text-[20px] font-semibold tracking-tight text-foreground">
            Automation Center
          </h1>
          <p className="mt-0.5 text-[13px] text-secondary">
            Event-driven background continuity with explicit authorization boundaries.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center rounded-md border border-subtle bg-app p-0.5">
            {(["manual", "assisted", "autonomous"] as const).map((p) => (
              <button
                key={p}
                onClick={() => handleSelectPolicy(p)}
                className={`rounded px-2.5 py-1 text-[12px] font-medium capitalize transition-colors cursor-pointer ${
                  policy === p
                    ? "bg-elevated text-foreground"
                    : "text-muted hover:text-foreground"
                }`}
              >
                {p}
              </button>
            ))}
          </div>
          <Button variant={paused ? "default" : "secondary"} size="md" onClick={onTogglePause}>
            {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            {paused ? "Resume Automation" : "Pause All"}
          </Button>
        </div>
      </header>

      <div className="flex-1 overflow-auto p-6 space-y-5">
        <div className="rounded-md border border-subtle bg-panel px-4 py-3 text-[12px] text-secondary">
          <strong className="text-foreground capitalize">{policy} Mode</strong>:{" "}
          {policy === "manual"
            ? "DevRelay recommends actions; you trigger every sync, checkpoint, and agent handoff."
            : policy === "assisted"
              ? "Default — automatically indexes, syncs approved external checkpoints, and prepares compact context; requires authorization for agent execution and sensitive operations."
              : "Authorized low-risk operations (indexing, checkpoint sync, goal generation, supported handoffs) run automatically. Destructive commands, deployments, and production DB changes remain blocked."}
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {modules.map((mod) => {
            const Icon = mod.icon;
            const effectiveStatus = paused ? "paused" : mod.enabled ? mod.status : "paused";
            return (
              <div
                key={mod.id}
                className="flex flex-col justify-between rounded-md border border-subtle bg-panel p-4"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Icon className="h-4 w-4 text-accent" />
                      <h2 className="text-[14px] font-semibold text-foreground">{mod.title}</h2>
                    </div>
                    <input
                      type="checkbox"
                      checked={mod.enabled && !paused}
                      disabled={mod.id === "safety" || paused}
                      onChange={() => toggleModule(mod.id)}
                      aria-label={`Toggle ${mod.title}`}
                      className="h-4 w-4 accent-[#528BFF] cursor-pointer"
                    />
                  </div>
                  <p className="mt-1.5 text-[12px] text-secondary">{mod.description}</p>
                </div>

                <div className="mt-3 flex items-center justify-between border-t border-subtle pt-2.5 text-[11px] text-muted">
                  <Badge
                    tone={
                      effectiveStatus === "active"
                        ? "green"
                        : effectiveStatus === "paused"
                          ? "amber"
                          : "neutral"
                    }
                  >
                    {effectiveStatus}
                  </Badge>
                  <span className="font-mono">{mod.nextTrigger}</span>
                </div>
              </div>
            );
          })}
        </div>

        <section className="rounded-md border border-subtle bg-panel p-4">
          <div className="flex items-center gap-2 text-[14px] font-semibold">
            <Activity className="h-4 w-4 text-accent" />
            Recent Automation Activity
          </div>
          <div className="mt-3 divide-y divide-subtle">
            {activityFeed.length === 0 ? (
              <div className="py-3 text-[12px] text-muted">No automation events recorded yet.</div>
            ) : (
              activityFeed.slice(0, 15).map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 py-2 text-[12px]"
                >
                  <span className="text-foreground">{item.message}</span>
                  <span className="shrink-0 font-mono text-[11px] text-muted">
                    {new Date(item.timestamp).toLocaleTimeString()}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
