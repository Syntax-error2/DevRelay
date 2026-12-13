import type { ProjectRecord } from "@devrelay/core";
import { Activity, BarChart3, Radio, RefreshCw, ShieldCheck, TrendingDown } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  getMcpActivity,
  getTokenSavings,
  type McpActivityDto,
  type TokenSavingsDto,
} from "@/lib/backend";

export interface LocalAnalyticsSnapshot {
  sessions: number;
  estimatedContextTokens: number;
  estimatedReductionPercent: number;
  checkpoints: number;
  completedTasks: number;
  failedTests: number;
  interruptions: number;
  handoffs: number;
  repeatedScans: number;
  redundantWorkDetected: number;
}

interface AnalyticsViewProps {
  projects: ProjectRecord[];
  selectedProject?: ProjectRecord | null;
  metrics: LocalAnalyticsSnapshot;
}

export function AnalyticsView({ projects, selectedProject, metrics }: AnalyticsViewProps) {
  const [mcpLog, setMcpLog] = useState<McpActivityDto[]>([]);
  const [savings, setSavings] = useState<TokenSavingsDto | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  async function refreshTelemetry() {
    if (!selectedProject) {
      setMcpLog([]);
      setSavings(null);
      return;
    }
    setRefreshing(true);
    try {
      const [log, ledger] = await Promise.all([
        getMcpActivity(selectedProject.id),
        getTokenSavings(selectedProject.id),
      ]);
      setMcpLog(log);
      setSavings(ledger);
    } catch {
      // ignore
    } finally {
      setRefreshing(false);
    }
  }

  useEffect(() => {
    void refreshTelemetry();
  }, [selectedProject?.id]);

  const totalIndexedFiles = projects.reduce((acc, p) => acc + p.indexStats.totalFiles, 0);
  const totalCachedHits = projects.reduce((acc, p) => acc + p.indexStats.unchangedFiles, 0);

  const cards = [
    { label: "Development Sessions", value: String(metrics.sessions) },
    { label: "Est. Context Size", value: `~${metrics.estimatedContextTokens} tok` },
    {
      label: "Est. Context Reduction",
      value: `${savings && savings.totalGenerations > 0 ? savings.averageReductionPercent : metrics.estimatedReductionPercent}%`,
    },
    { label: "Saved Checkpoints", value: String(metrics.checkpoints) },
    { label: "Completed Tasks", value: String(metrics.completedTasks) },
    { label: "Failed Tests", value: String(metrics.failedTests) },
    { label: "Session Interruptions", value: String(metrics.interruptions) },
    { label: "Agent Handoffs", value: String(metrics.handoffs) },
    { label: "Incremental Cache Hits", value: String(totalCachedHits) },
    { label: "Tracked Files (All Repos)", value: String(totalIndexedFiles) },
  ];

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <header className="flex items-center justify-between border-b border-subtle bg-surface px-5 py-3">
        <div>
          <h1 className="text-sm font-semibold">Local Observability & Analytics</h1>
          <p className="text-[11px] text-muted">
            Strictly locally observable metrics only. Provider token billing, quotas, and reset
            times are never fabricated.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {selectedProject && (
            <Button variant="secondary" size="sm" onClick={refreshTelemetry} disabled={refreshing}>
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              Refresh Telemetry
            </Button>
          )}
          <Badge tone="green">
            <ShieldCheck className="h-3 w-3" />
            100% Local Telemetry
          </Badge>
        </div>
      </header>

      <div className="flex-1 overflow-auto p-5 space-y-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          {cards.map((c) => (
            <div key={c.label} className="rounded-md border border-subtle bg-surface p-3">
              <div className="text-[11px] text-muted">{c.label}</div>
              <div className="mt-1 text-lg font-semibold tracking-tight">{c.value}</div>
            </div>
          ))}
        </div>

        {/* Cumulative Token Savings Ledger + Live MCP Activity Stream */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-md border border-subtle bg-surface p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold">
                <TrendingDown className="h-4 w-4 text-emerald-500" />
                Cumulative Token-Savings Ledger
              </div>
              <Badge tone="neutral">Est. local tokens</Badge>
            </div>
            {!selectedProject ? (
              <p className="mt-3 text-xs text-muted">Select a workspace to inspect its ledger.</p>
            ) : !savings || savings.totalGenerations === 0 ? (
              <p className="mt-3 text-xs text-muted">
                No context optimizations recorded yet for {selectedProject.name}. Run{" "}
                <code className="font-mono">devrelay context --budget 1000</code> or query{" "}
                <code className="font-mono">get_project_context</code> via MCP.
              </p>
            ) : (
              <div className="mt-3 grid grid-cols-2 gap-2.5 text-xs">
                <div className="rounded border border-subtle/60 bg-background p-2.5">
                  <div className="text-[11px] text-muted">Context Calls</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold">
                    {savings.totalGenerations}
                  </div>
                </div>
                <div className="rounded border border-subtle/60 bg-background p-2.5">
                  <div className="text-[11px] text-muted">Avg Est. Reduction</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-emerald-500">
                    {savings.averageReductionPercent}%
                  </div>
                </div>
                <div className="rounded border border-subtle/60 bg-background p-2.5">
                  <div className="text-[11px] text-muted">Est. Delivered</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold">
                    ~{savings.cumulativeOptimizedEstimatedTokens.toLocaleString()} tok
                  </div>
                </div>
                <div className="rounded border border-subtle/60 bg-background p-2.5">
                  <div className="text-[11px] text-muted">Est. Tokens Saved</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-emerald-500">
                    ~{savings.cumulativeSavedEstimatedTokens.toLocaleString()} tok
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="rounded-md border border-subtle bg-surface p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold">
                <Radio className="h-4 w-4 text-blue-500" />
                Live MCP Activity Stream
              </div>
              <Badge tone={mcpLog.length > 0 ? "green" : "neutral"}>
                {mcpLog.length} recent calls
              </Badge>
            </div>
            <div className="mt-3 max-h-48 space-y-1.5 overflow-auto">
              {mcpLog.length === 0 ? (
                <p className="text-xs text-muted">
                  No local MCP tool calls recorded yet. When Codex, Claude Code, or Gemini CLI calls{" "}
                  <code className="font-mono">devrelay-mcp</code>, calls appear here with latency
                  and payload size.
                </p>
              ) : (
                mcpLog.map((ev, i) => (
                  <div
                    key={`${ev.timestamp}-${i}`}
                    className="flex items-center justify-between gap-2 rounded border border-subtle/60 bg-background px-2.5 py-1.5 text-[11px]"
                  >
                    <div className="min-w-0">
                      <span className="font-mono font-medium text-foreground">{ev.tool}</span>
                      <span className="ml-2 text-muted truncate">{ev.detail}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] text-muted">
                      <span>{ev.durationMs}ms</span>
                      <Badge tone={ev.status === "ok" ? "green" : "red"}>{ev.status}</Badge>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        <div className="rounded-md border border-subtle bg-surface p-4">
          <div className="flex items-center gap-2 text-xs font-semibold">
            <BarChart3 className="h-4 w-4 text-blue-500" />
            Workspace Indexing Efficiency
          </div>
          <div className="mt-3 space-y-2">
            {projects.length === 0 ? (
              <div className="text-xs text-muted">Register repositories to track scan efficiency.</div>
            ) : (
              projects.map((p) => {
                const total = Math.max(1, p.indexStats.totalFiles);
                const cachePct = Math.round((p.indexStats.unchangedFiles / total) * 100);
                return (
                  <div
                    key={p.id}
                    className="flex items-center justify-between gap-4 rounded border border-subtle/60 bg-background px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">{p.name}</div>
                      <div className="text-[11px] text-muted">
                        {p.indexStats.totalFiles} files · {p.indexStats.hashedFiles} hashed ·{" "}
                        {p.indexStats.unchangedFiles} cached ({cachePct}%)
                      </div>
                    </div>
                    <Badge tone="neutral">
                      <Activity className="h-3 w-3" />
                      {p.indexStats.durationMs}ms
                    </Badge>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
