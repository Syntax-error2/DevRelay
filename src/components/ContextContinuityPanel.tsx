import type { ContextMode, ProjectRecord } from "@devrelay/core";
import { Check, Copy, History, Sparkles, Upload } from "lucide-react";
import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  buildContinuationPromptPreview,
  type LocalCheckpointItem,
  parseImportedTranscriptBrowser,
} from "@/lib/contextPreview";

interface ContextContinuityPanelProps {
  project: ProjectRecord;
}

export function ContextContinuityPanel({ project }: ContextContinuityPanelProps) {
  const [mode, setMode] = useState<ContextMode>("minimal");
  const [goal, setGoal] = useState(`Advance ${project.name} implementation cleanly`);
  const [nextAction, setNextAction] = useState(
    project.commands[0]
      ? `Verify baseline with \`${project.commands[0].command}\` and complete next unfinished task.`
      : "Review discovered architecture and implement next unfinished task."
  );
  const [unfinishedText, setUnfinishedText] = useState(
    "Complete current feature implementation\nRun targeted test suite\nUpdate .devrelay/checkpoint.md"
  );
  const [decisionsText, setDecisionsText] = useState(
    "Keep context deterministic and local-first without paid APIs."
  );
  const [checkpoints, setCheckpoints] = useState<LocalCheckpointItem[]>([]);
  const [importDraft, setImportDraft] = useState("");
  const [copied, setCopied] = useState(false);

  const currentCheckpoint: LocalCheckpointItem = useMemo(
    () => ({
      id: "live",
      version: checkpoints.length + 1,
      updatedAt: new Date().toISOString(),
      trigger: "manual",
      goal,
      nextAction,
      unfinishedTasks: unfinishedText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
      completedTasks: [],
      decisions: decisionsText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
    }),
    [checkpoints.length, goal, nextAction, unfinishedText, decisionsText]
  );

  const optimized = useMemo(
    () => buildContinuationPromptPreview({ project, checkpoint: currentCheckpoint, mode }),
    [project, currentCheckpoint, mode]
  );

  function handleSaveCheckpoint() {
    setCheckpoints((prev) => [
      { ...currentCheckpoint, id: crypto.randomUUID(), version: prev.length + 1 },
      ...prev,
    ]);
  }

  function handleImportTranscript() {
    if (!importDraft.trim()) return;
    const parsed = parseImportedTranscriptBrowser(importDraft);
    if (parsed.unresolvedTasks.length > 0) {
      setUnfinishedText((prev) =>
        [...new Set([...prev.split(/\r?\n/).filter(Boolean), ...parsed.unresolvedTasks])].join("\n")
      );
      setNextAction(parsed.unresolvedTasks[0]);
    }
    if (parsed.decisions.length > 0) {
      setDecisionsText((prev) =>
        [...new Set([...prev.split(/\r?\n/).filter(Boolean), ...parsed.decisions])].join("\n")
      );
    }
    setImportDraft("");
  }

  async function handleCopy() {
    await navigator.clipboard.writeText(optimized.prompt);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {/* Left: Checkpoint & Session Import */}
      <div className="space-y-4">
        <div className="rounded-md border border-subtle bg-surface p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
              Persistent Context & Goal
            </h2>
            <Button variant="default" size="sm" onClick={handleSaveCheckpoint}>
              <History className="h-3.5 w-3.5" />
              Save Checkpoint v{checkpoints.length + 1}
            </Button>
          </div>
          <label className="block space-y-1 text-xs">
            <span className="text-muted">Current Goal</span>
            <input
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              className="h-8 w-full rounded border border-subtle bg-background px-2 text-xs outline-none focus:border-blue-500"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="text-muted">Exact Next Action</span>
            <input
              value={nextAction}
              onChange={(e) => setNextAction(e.target.value)}
              className="h-8 w-full rounded border border-subtle bg-background px-2 text-xs outline-none focus:border-blue-500"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="text-muted">Unfinished Tasks (one per line)</span>
            <textarea
              value={unfinishedText}
              onChange={(e) => setUnfinishedText(e.target.value)}
              rows={3}
              className="w-full rounded border border-subtle bg-background p-2 font-mono text-xs outline-none focus:border-blue-500"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="text-muted">Architecture Decisions</span>
            <textarea
              value={decisionsText}
              onChange={(e) => setDecisionsText(e.target.value)}
              rows={2}
              className="w-full rounded border border-subtle bg-background p-2 font-mono text-xs outline-none focus:border-blue-500"
            />
          </label>
        </div>

        <div className="rounded-md border border-subtle bg-surface p-3.5 space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
              Import Session Transcript / Notes
            </h2>
            <Button variant="secondary" size="sm" onClick={handleImportTranscript}>
              <Upload className="h-3.5 w-3.5" />
              Extract Tasks & Decisions
            </Button>
          </div>
          <textarea
            value={importDraft}
            onChange={(e) => setImportDraft(e.target.value)}
            rows={4}
            placeholder={"Paste Markdown, plain text, or checkpoint notes...\n- [ ] Add refresh token tests\nDECISION: Use atomic file writes"}
            className="w-full rounded border border-subtle bg-background p-2 font-mono text-xs outline-none focus:border-blue-500"
          />
        </div>
      </div>

      {/* Right: Deterministic Token Optimizer */}
      <div className="flex flex-col rounded-md border border-subtle bg-surface p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 text-blue-500" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
              Optimized Continuation Prompt
            </h2>
          </div>
          <div className="flex items-center gap-1.5">
            {(["ultra", "minimal", "balanced", "deep"] as const).map((m) => (
              <button
                key={m}
                onClick={() => setMode(m)}
                className={`rounded px-2 py-0.5 text-[11px] font-medium capitalize cursor-pointer border ${
                  mode === m
                    ? "border-blue-500 bg-blue-500/15 text-blue-500"
                    : "border-subtle bg-background text-muted hover:text-foreground"
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Badge tone="blue">~{optimized.estimatedTokens} est. tokens</Badge>
            <Badge tone="green">{optimized.reductionPercent}% reduction</Badge>
            <Badge tone="neutral">Safety constraints locked</Badge>
          </div>
          <Button variant="secondary" size="sm" onClick={handleCopy}>
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? "Copied" : "Copy Prompt"}
          </Button>
        </div>

        <pre className="mt-2.5 flex-1 overflow-auto rounded border border-subtle bg-background p-3 font-mono text-[11px] whitespace-pre-wrap">
          {optimized.prompt}
        </pre>

        {checkpoints.length > 0 && (
          <div className="mt-3 border-t border-subtle pt-2">
            <div className="text-[11px] font-medium text-muted">
              Session Checkpoint History ({checkpoints.length})
            </div>
            <div className="mt-1 space-y-1">
              {checkpoints.slice(0, 3).map((cp) => (
                <div
                  key={cp.id}
                  className="flex items-center justify-between text-[11px] text-muted"
                >
                  <span className="truncate">
                    v{cp.version} · {cp.nextAction}
                  </span>
                  <span className="shrink-0 font-mono">
                    {new Date(cp.updatedAt).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
