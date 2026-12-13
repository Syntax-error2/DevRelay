import type { ProjectRecord } from "@devrelay/core";
import { Activity, BarChart3, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";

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
  metrics: LocalAnalyticsSnapshot;
}

export function AnalyticsView({ projects, metrics }: AnalyticsViewProps) {
  const totalIndexedFiles = projects.reduce((acc, p) => acc + p.indexStats.totalFiles, 0);
  const totalCachedHits = projects.reduce((acc, p) => acc + p.indexStats.unchangedFiles, 0);

  const cards = [
    { label: "Development Sessions", value: String(metrics.sessions) },
    { label: "Est. Context Size", value: `~${metrics.estimatedContextTokens} tok` },
    { label: "Est. Context Reduction", value: `${metrics.estimatedReductionPercent}%` },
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
        <Badge tone="green">
          <ShieldCheck className="h-3 w-3" />
          100% Local Telemetry
        </Badge>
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
