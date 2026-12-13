import type { CanonicalProjectState, ProjectRecord } from "@devrelay/core";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  GitBranch,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ExternalCheckpointStatusDto } from "@/lib/backend";
import { buildContinuationPromptPreview } from "@/lib/contextPreview";

interface ProjectOverviewProps {
  project: ProjectRecord;
  canonical: CanonicalProjectState | null;
  extStatus: ExternalCheckpointStatusDto | null;
  activeAgent: string;
  scanning: boolean;
  syncingExt: boolean;
  onScan: () => void;
  onSyncExternal: () => void;
  onSwitchAgent: (agent: string) => void;
  onOpenContext: () => void;
  onOpenRelay: () => void;
}

export function ProjectOverview({
  project,
  canonical,
  extStatus,
  activeAgent,
  scanning,
  syncingExt,
  onScan,
  onSyncExternal,
  onSwitchAgent,
  onOpenContext,
  onOpenRelay,
}: ProjectOverviewProps) {
  const [copied, setCopied] = useState(false);

  const phaseId = canonical?.phaseId ?? "Active Development";
  const phaseStatus = canonical?.phaseStatus ?? "in_progress";
  const exactNextAction =
    canonical?.exactNextAction ??
    (extStatus?.trackedSource
      ? `Approve & synchronize ${extStatus.trackedSource} to load the exact next task.`
      : "Define or import your current checkpoint to establish the next action.");
  const verification = canonical?.verification ?? null;
  const blockers = canonical?.knownBlockers ?? [];
  const completedTasks = canonical?.completedTasks ?? [];

  async function handleResumeCopy(targetAgent?: string) {
    if (targetAgent) onSwitchAgent(targetAgent);
    const pkg = buildContinuationPromptPreview({
      project,
      mode: "minimal",
      checkpoint: {
        id: "overview-resume",
        version: canonical?.syncVersion ?? 1,
        updatedAt: canonical?.updatedAt ?? new Date().toISOString(),
        trigger: "resume",
        goal: canonical?.currentGoal ?? `${phaseId} (${phaseStatus})`,
        nextAction: exactNextAction,
        unfinishedTasks: canonical?.pendingTasks?.length ? canonical.pendingTasks : [exactNextAction],
        completedTasks,
        decisions: [],
      },
    });
    await navigator.clipboard.writeText(pkg.prompt);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className="flex h-full flex-col overflow-auto p-6 space-y-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-[22px] font-semibold tracking-tight text-foreground">
              {project.name}
            </h1>
            <Badge tone={phaseStatus === "completed" || phaseStatus === "verified" ? "green" : "blue"}>
              {phaseId} · {phaseStatus}
            </Badge>
            {project.git.isGitRepo ? (
              <Badge tone={project.git.isDirty ? "amber" : "neutral"}>
                <GitBranch className="h-3 w-3" />
                {project.git.branch ?? "HEAD"}
              </Badge>
            ) : (
              <Badge tone="neutral">Non-Git</Badge>
            )}
          </div>
          <p className="mt-1 truncate font-mono text-[12px] text-muted">{project.rootPath}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="md" onClick={onScan} disabled={scanning}>
            <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
            {scanning ? "Scanning..." : "Scan"}
          </Button>
          <Button variant="default" size="md" onClick={() => handleResumeCopy()}>
            {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Play className="h-3.5 w-3.5" />}
            {copied ? "Prompt Copied" : "Resume Development"}
          </Button>
        </div>
      </div>

      {/* External Checkpoint Sync Callout */}
      {extStatus?.trackedSource && extStatus.status !== "in_sync" && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#528BFF]/35 bg-[#528BFF]/8 px-4 py-3">
          <div className="min-w-0 text-[13px]">
            <span className="font-semibold text-foreground">
              {extStatus.status === "placeholder_needs_import"
                ? "Existing project checkpoint detected"
                : extStatus.status === "conflict"
                  ? "External checkpoint conflict detected"
                  : "External checkpoint updated"}
              :
            </span>{" "}
            <span className="font-mono text-[12px] text-secondary">{extStatus.trackedSource}</span>
          </div>
          <Button variant="default" size="sm" onClick={onSyncExternal} disabled={syncingExt}>
            {syncingExt ? "Syncing..." : "Approve & Sync Checkpoint"}
          </Button>
        </div>
      )}

      {/* Primary Next Action Card */}
      <section className="rounded-md border border-subtle bg-panel p-5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
            Exact Next Action
          </span>
          <span className="font-mono text-[11px] text-muted">
            Active agent: <strong className="text-foreground">{activeAgent}</strong>
          </span>
        </div>
        <p className="mt-2 text-[15px] font-medium text-foreground leading-snug">
          {exactNextAction}
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => handleResumeCopy("codex")}>
            <ArrowRight className="h-3.5 w-3.5" />
            Continue with Codex
          </Button>
          <Button variant="secondary" size="sm" onClick={() => handleResumeCopy("gemini")}>
            <ArrowRight className="h-3.5 w-3.5" />
            Continue with Gemini
          </Button>
          <Button variant="secondary" size="sm" onClick={() => handleResumeCopy()}>
            <Copy className="h-3.5 w-3.5" />
            Copy Optimized Prompt
          </Button>
          <Button variant="ghost" size="sm" onClick={onOpenContext}>
            <Sparkles className="h-3.5 w-3.5" />
            Open Context Manager
          </Button>
          <Button variant="ghost" size="sm" onClick={onOpenRelay}>
            Switch Agent
          </Button>
        </div>
      </section>

      {/* Structured Verification & Continuity Grid */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="rounded-md border border-subtle bg-panel p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[14px] font-semibold text-foreground flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-success" />
              Verification Evidence
            </h2>
            {verification && (
              <Badge tone="neutral">{verification.provenance.replace("_", " ")}</Badge>
            )}
          </div>

          {verification ? (
            <div className="space-y-2.5 text-[13px]">
              <div className="flex flex-wrap items-center gap-2 font-mono text-[12px]">
                {verification.testsPassed !== null && (
                  <Badge tone="green">{verification.testsPassed} passing tests</Badge>
                )}
                {verification.assertions !== null && (
                  <Badge tone="neutral">
                    {verification.assertions.toLocaleString("en-US")} assertions
                  </Badge>
                )}
                {verification.buildStatus !== "unknown" && (
                  <Badge tone={verification.buildStatus === "passed" ? "green" : "red"}>
                    build {verification.buildStatus}
                  </Badge>
                )}
                {verification.typecheckStatus !== "unknown" && (
                  <Badge tone={verification.typecheckStatus === "passed" ? "green" : "red"}>
                    typecheck {verification.typecheckStatus}
                  </Badge>
                )}
              </div>
              <p className="text-[12px] text-secondary">{verification.summary}</p>
              <div className="font-mono text-[11px] text-muted">Source: {verification.source}</div>
            </div>
          ) : (
            <p className="text-[12px] text-muted">
              No structured verification evidence recorded yet. Sync an external checkpoint or run an
              approved verification command.
            </p>
          )}
        </section>

        <section className="rounded-md border border-subtle bg-panel p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[14px] font-semibold text-foreground flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-accent" />
              Confirmed Progress & Status
            </h2>
            <Badge tone={blockers.length > 0 ? "amber" : "green"}>
              {blockers.length > 0 ? `${blockers.length} blocker(s)` : "Unblocked"}
            </Badge>
          </div>

          <div className="space-y-2 text-[12px] text-secondary">
            <div>
              <span className="text-muted">Last Confirmed: </span>
              <span className="text-foreground">
                {canonical?.lastConfirmedProgress ?? `${phaseId} (${phaseStatus})`}
              </span>
            </div>
            <div>
              <span className="text-muted">Stack: </span>
              <span className="font-mono text-foreground">
                {[...project.stack.frameworks, ...project.stack.languages].join(", ") || "Generic"}
              </span>
            </div>
            <div>
              <span className="text-muted">Indexed: </span>
              <span className="font-mono text-foreground">
                {project.indexStats.totalFiles} files ({project.indexStats.unchangedFiles} cached)
              </span>
            </div>
            {blockers.length > 0 && (
              <div className="flex items-start gap-1.5 text-warning pt-1">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span>{blockers.join(" · ")}</span>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
