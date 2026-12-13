import type { CanonicalProjectState, ProjectRecord } from "@devrelay/core";
import { Bot, Eye, Layers, Radio, RefreshCw } from "lucide-react";
import { formatRelativeTime } from "@/lib/utils";

interface StatusBarProps {
  project: ProjectRecord | null;
  canonical: CanonicalProjectState | null;
  activeAgent: string;
  contextBudgetLabel: string;
  automationPaused: boolean;
}

export function StatusBar({
  project,
  canonical,
  activeAgent,
  contextBudgetLabel,
  automationPaused,
}: StatusBarProps) {
  return (
    <footer className="flex h-7 shrink-0 items-center justify-between gap-4 border-t border-subtle bg-sidebar px-3 font-mono text-[11px] text-secondary select-none">
      <div className="flex items-center gap-4 min-w-0">
        <span className="flex items-center gap-1.5 truncate text-foreground">
          <Layers className="h-3 w-3 text-accent shrink-0" />
          {project ? project.name : "No project selected"}
        </span>
        <span className="flex items-center gap-1.5">
          <Bot className="h-3 w-3 text-accent" />
          {activeAgent}
        </span>
        <span className="flex items-center gap-1.5">
          <Eye className="h-3 w-3" />
          {automationPaused
            ? "watch: paused"
            : project?.watcherActive
              ? "watch: active"
              : "watch: idle"}
        </span>
        <span className="hidden sm:flex items-center gap-1.5">
          <Radio className="h-3 w-3 text-success" />
          MCP: stdio ready
        </span>
      </div>

      <div className="flex items-center gap-4 shrink-0">
        <span>
          cp: {canonical ? `v${canonical.syncVersion} (${canonical.phaseId})` : "v1"}
        </span>
        <span className="hidden md:inline">budget: {contextBudgetLabel}</span>
        <span className="flex items-center gap-1">
          <RefreshCw className="h-3 w-3" />
          {formatRelativeTime(canonical?.updatedAt ?? project?.lastScannedAt ?? null)}
        </span>
      </div>
    </footer>
  );
}
