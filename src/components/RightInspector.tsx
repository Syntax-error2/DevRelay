import type {
  AutomationPolicy,
  CanonicalProjectState,
  ProjectRecord,
} from "@devrelay/core";
import { AlertTriangle, Bot, CheckCircle2, FileDiff, Shield } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { ExternalCheckpointStatusDto } from "@/lib/backend";

interface RightInspectorProps {
  project: ProjectRecord | null;
  canonical: CanonicalProjectState | null;
  extStatus: ExternalCheckpointStatusDto | null;
  activeAgent: string;
  contextBudgetLabel: string;
  automationPolicy: AutomationPolicy;
  automationPaused: boolean;
}

export function RightInspector({
  project,
  canonical,
  extStatus,
  activeAgent,
  contextBudgetLabel,
  automationPolicy,
  automationPaused,
}: RightInspectorProps) {
  if (!project) {
    return (
      <aside className="flex h-full flex-col border-l border-subtle bg-sidebar p-4 text-[12px] text-muted">
        Select a project to inspect live continuity metadata.
      </aside>
    );
  }

  const changedFiles = [
    ...project.git.stagedFiles,
    ...project.git.modifiedFiles,
    ...project.git.untrackedFiles,
  ];
  const blockers = canonical?.knownBlockers ?? [];
  const constraints = canonical?.safetyConstraints ?? [
    "Protect secrets, credentials, and .env files.",
    "Never discard uncommitted user changes without approval.",
  ];

  return (
    <aside className="flex h-full flex-col overflow-auto border-l border-subtle bg-sidebar p-4 space-y-4">
      <div className="space-y-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
          Session Inspector
        </div>
        <div className="rounded-md border border-subtle bg-panel p-3 space-y-2 text-[12px]">
          <div className="flex items-center justify-between">
            <span className="text-secondary flex items-center gap-1.5">
              <Bot className="h-3.5 w-3.5" /> Active Agent
            </span>
            <Badge tone="blue">{activeAgent}</Badge>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-secondary">Context Budget</span>
            <span className="font-mono text-foreground">{contextBudgetLabel}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-secondary">Automation</span>
            <Badge tone={automationPaused ? "amber" : "green"}>
              {automationPaused ? "paused" : automationPolicy}
            </Badge>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-secondary">Checkpoint</span>
            <Badge
              tone={
                extStatus?.status === "in_sync"
                  ? "green"
                  : extStatus?.status === "conflict"
                    ? "red"
                    : "neutral"
              }
            >
              {extStatus?.status ?? (canonical ? `v${canonical.syncVersion}` : "local")}
            </Badge>
          </div>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-muted">
          <span className="flex items-center gap-1.5">
            <FileDiff className="h-3.5 w-3.5" /> Changed Files
          </span>
          <span className="font-mono">{changedFiles.length}</span>
        </div>
        <div className="rounded-md border border-subtle bg-panel p-2.5 max-h-36 overflow-auto">
          {!project.git.isGitRepo ? (
            <div className="text-[12px] text-muted">Non-Git workspace (hash-tracked)</div>
          ) : changedFiles.length === 0 ? (
            <div className="flex items-center gap-1.5 text-[12px] text-success">
              <CheckCircle2 className="h-3.5 w-3.5" /> Working tree clean
            </div>
          ) : (
            <ul className="space-y-1 font-mono text-[11px] text-secondary">
              {changedFiles.slice(0, 12).map((f) => (
                <li key={f} className="truncate">
                  {f}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
          <AlertTriangle className="h-3.5 w-3.5" /> Blockers ({blockers.length})
        </div>
        <div className="rounded-md border border-subtle bg-panel p-2.5 text-[12px]">
          {blockers.length === 0 ? (
            <span className="text-muted">No active blockers.</span>
          ) : (
            <ul className="space-y-1 text-warning">
              {blockers.map((b) => (
                <li key={b}>• {b}</li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
          <Shield className="h-3.5 w-3.5 text-accent" /> Safety Constraints
        </div>
        <ul className="rounded-md border border-subtle bg-panel p-2.5 space-y-1.5 text-[11px] text-secondary">
          {constraints.slice(0, 6).map((c) => (
            <li key={c} className="leading-snug">
              • {c}
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}
