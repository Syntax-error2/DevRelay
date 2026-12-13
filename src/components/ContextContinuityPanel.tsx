import type { ContextMode, ProjectRecord } from "@devrelay/core";
import { Check, Copy, GitCompare, History, RotateCcw, ShieldAlert, ShieldCheck, Sparkles, Upload } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  type CheckpointSnapshotDto,
  getCheckpointHistory,
  restoreCheckpointVersion,
} from "@/lib/backend";
import {
  buildContinuationPromptPreview,
  type LocalCheckpointItem,
  parseImportedTranscriptBrowser,
} from "@/lib/contextPreview";

const BUILTIN_SECRET_RULES: Array<{ label: string; regex: RegExp }> = [
  { label: "OpenAI / API Key", regex: /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/g },
  { label: "Bearer Token", regex: /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi },
  { label: "Private Key", regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { label: "Secret Assignment", regex: /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*["']?[^\s"'`]{8,}["']?/gi },
];

function auditPromptSecrets(text: string): { redacted: string; totalRedacted: number; categories: string[] } {
  let redacted = text;
  let totalRedacted = 0;
  const categories = new Set<string>();

  for (const rule of BUILTIN_SECRET_RULES) {
    const matches = redacted.match(rule.regex);
    if (matches && matches.length > 0) {
      totalRedacted += matches.length;
      categories.add(rule.label);
      redacted = redacted.replace(rule.regex, "[REDACTED]");
    }
  }

  try {
    const rawCustom = localStorage.getItem("devrelay.customSecretPatterns") ?? "";
    for (const line of rawCustom.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
      try {
        const re = new RegExp(line, "g");
        const matches = redacted.match(re);
        if (matches && matches.length > 0) {
          totalRedacted += matches.length;
          categories.add(`Custom (${line.slice(0, 18)})`);
          redacted = redacted.replace(re, "[REDACTED_CUSTOM]");
        }
      } catch {
        // skip invalid regex
      }
    }
  } catch {
    // ignore storage errors
  }

  return { redacted, totalRedacted, categories: [...categories] };
}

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
  const [diskHistory, setDiskHistory] = useState<CheckpointSnapshotDto[]>([]);
  const [diffFrom, setDiffFrom] = useState<number | null>(null);
  const [diffTo, setDiffTo] = useState<number | null>(null);
  const [restoreMsg, setRestoreMsg] = useState<string | null>(null);
  const [importDraft, setImportDraft] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getCheckpointHistory(project.id)
      .then((hist) => {
        if (cancelled) return;
        setDiskHistory(hist);
        if (hist.length >= 2) {
          setDiffFrom(hist[1].version);
          setDiffTo(hist[0].version);
        } else if (hist.length === 1) {
          setDiffFrom(hist[0].version);
          setDiffTo(hist[0].version);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [project.id]);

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

  const secretAudit = useMemo(() => auditPromptSecrets(optimized.prompt), [optimized.prompt]);

  const diffPreview = useMemo(() => {
    if (diffFrom === null || diffTo === null) return null;
    const a = diskHistory.find((h) => h.version === diffFrom);
    const b = diskHistory.find((h) => h.version === diffTo);
    if (!a || !b) return null;
    const setA = new Set(a.completedTasks ?? []);
    const setB = new Set(b.completedTasks ?? []);
    return {
      addedCompleted: [...setB].filter((t) => !setA.has(t)),
      removedCompleted: [...setA].filter((t) => !setB.has(t)),
      nextChanged: (a.exactNextAction ?? "") !== (b.exactNextAction ?? ""),
      fromNext: a.exactNextAction ?? "—",
      toNext: b.exactNextAction ?? "—",
    };
  }, [diskHistory, diffFrom, diffTo]);

  async function handleRestoreDiskVersion(version: number) {
    setRestoreMsg(null);
    try {
      const restored = await restoreCheckpointVersion(project.id, version);
      if (restored.currentGoal) setGoal(restored.currentGoal);
      if (restored.exactNextAction) setNextAction(restored.exactNextAction);
      setRestoreMsg(`Restored checkpoint v${version} safely (working tree untouched).`);
    } catch (err) {
      setRestoreMsg(String(err));
    }
  }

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
    await navigator.clipboard.writeText(secretAudit.redacted);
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

        {/* Visual Checkpoint Timeline & Diff Inspector */}
        {diskHistory.length > 0 && (
          <div className="rounded-md border border-subtle bg-surface p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <GitCompare className="h-3.5 w-3.5 text-blue-500" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Checkpoint Timeline & Diff ({diskHistory.length})
                </h2>
              </div>
              <div className="flex items-center gap-1.5 text-[11px]">
                <select
                  value={diffFrom ?? ""}
                  onChange={(e) => setDiffFrom(Number(e.target.value))}
                  className="h-6 rounded border border-subtle bg-background px-1.5 font-mono text-[11px]"
                >
                  {diskHistory.map((h) => (
                    <option key={h.version} value={h.version}>
                      v{h.version}
                    </option>
                  ))}
                </select>
                <span className="text-muted">→</span>
                <select
                  value={diffTo ?? ""}
                  onChange={(e) => setDiffTo(Number(e.target.value))}
                  className="h-6 rounded border border-subtle bg-background px-1.5 font-mono text-[11px]"
                >
                  {diskHistory.map((h) => (
                    <option key={h.version} value={h.version}>
                      v{h.version}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {diffPreview && (
              <div className="rounded border border-subtle/60 bg-background p-2.5 text-[11px] space-y-1">
                {diffPreview.nextChanged ? (
                  <div>
                    <span className="text-muted">Next action: </span>
                    <span className="line-through text-red-400">{diffPreview.fromNext}</span>{" "}
                    <span className="text-emerald-400">→ {diffPreview.toNext}</span>
                  </div>
                ) : (
                  <div className="text-muted">Next action unchanged between selected versions.</div>
                )}
                {diffPreview.addedCompleted.length > 0 && (
                  <div className="text-emerald-400">
                    + {diffPreview.addedCompleted.length} completed task(s) added
                  </div>
                )}
              </div>
            )}

            <div className="max-h-36 space-y-1 overflow-auto">
              {diskHistory.slice(0, 6).map((h) => (
                <div
                  key={h.version}
                  className="flex items-center justify-between gap-2 rounded border border-subtle/50 bg-background px-2 py-1 text-[11px]"
                >
                  <div className="min-w-0 truncate">
                    <span className="font-mono font-medium">v{h.version}</span>{" "}
                    <span className="text-muted">· {h.exactNextAction ?? h.currentGoal ?? "—"}</span>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => handleRestoreDiskVersion(h.version)}
                    title={`Restore v${h.version}`}
                  >
                    <RotateCcw className="h-3 w-3" />
                    Restore
                  </Button>
                </div>
              ))}
            </div>
            {restoreMsg && <div className="text-[11px] text-emerald-500">{restoreMsg}</div>}
          </div>
        )}
      </div>

      {/* Right: Deterministic Token Optimizer + Pre-Handoff Secret Audit */}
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
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone="blue">~{optimized.estimatedTokens} est. tokens</Badge>
            <Badge tone="green">{optimized.reductionPercent}% reduction</Badge>
            {secretAudit.totalRedacted > 0 ? (
              <Badge tone="amber">
                <ShieldAlert className="h-3 w-3" />
                {secretAudit.totalRedacted} secret(s) redacted
              </Badge>
            ) : (
              <Badge tone="green">
                <ShieldCheck className="h-3 w-3" />
                Pre-handoff secret audit clean
              </Badge>
            )}
          </div>
          <Button variant="secondary" size="sm" onClick={handleCopy}>
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? "Copied Safe Prompt" : "Copy Safe Prompt"}
          </Button>
        </div>

        <pre className="mt-2.5 flex-1 overflow-auto rounded border border-subtle bg-background p-3 font-mono text-[11px] whitespace-pre-wrap">
          {secretAudit.redacted}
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
