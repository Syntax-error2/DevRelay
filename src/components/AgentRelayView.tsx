import type { ProjectRecord } from "@devrelay/core";
import { ArrowRightLeft, Check, Copy, Lock, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { buildContinuationPromptPreview } from "@/lib/contextPreview";

interface AgentRelayViewProps {
  project: ProjectRecord | null;
  activeAgent: string;
  onSwitchAgent: (agent: string) => void;
  onRecordHandoff: () => void;
}

const AGENTS = [
  { id: "codex", label: "Codex", mode: "AGENTS.md + CLI + Local MCP" },
  { id: "gemini", label: "Gemini CLI", mode: "GEMINI.md + Hooks + Local MCP" },
  { id: "gemini-neon", label: "Gemini Neon", mode: "Manual Handoff Fallback" },
  { id: "claude", label: "Claude Code", mode: "CLAUDE.md + Local MCP" },
  { id: "generic", label: "Generic Agent", mode: "Portable Markdown Package" },
];

export function AgentRelayView({
  project,
  activeAgent,
  onSwitchAgent,
  onRecordHandoff,
}: AgentRelayViewProps) {
  const [targetAgent, setTargetAgent] = useState("gemini");
  const [copied, setCopied] = useState(false);

  if (!project) {
    return (
      <div className="p-6 text-xs text-muted">
        Select or register a project first to generate cross-agent handoffs.
      </div>
    );
  }

  const pkg = buildContinuationPromptPreview({
    project,
    mode: "minimal",
    checkpoint: {
      id: "handoff",
      version: 1,
      updatedAt: new Date().toISOString(),
      trigger: "handoff",
      goal: `Continue ${project.name} development seamlessly`,
      nextAction: `Resume unfinished work in ${project.name} as ${targetAgent}.`,
      unfinishedTasks: ["Inspect latest checkpoint and Git changes", "Run targeted tests"],
      completedTasks: [],
      decisions: ["Shared .devrelay/ memory across agents; workspace lock active."],
    },
  });

  async function handleRelay() {
    onSwitchAgent(targetAgent);
    onRecordHandoff();
    await navigator.clipboard.writeText(pkg.prompt);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <header className="flex items-center justify-between border-b border-subtle bg-surface px-5 py-3">
        <div>
          <h1 className="text-sm font-semibold">Agent Relay & One-Click Handoff</h1>
          <p className="text-[11px] text-muted">
            Switch between Codex, Gemini CLI, Gemini Neon, and Claude Code without repeating context
            or bypassing provider limits.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone="blue">Active: {activeAgent}</Badge>
          <Badge tone="green">
            <Lock className="h-3 w-3" />
            Workspace Lock Guarded
          </Badge>
        </div>
      </header>

      <div className="flex-1 overflow-auto p-5 space-y-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-5">
          {AGENTS.map((a) => (
            <button
              key={a.id}
              onClick={() => setTargetAgent(a.id)}
              className={`rounded-md border p-3 text-left transition-colors cursor-pointer ${
                targetAgent === a.id
                  ? "border-blue-500 bg-blue-500/10"
                  : "border-subtle bg-surface hover:bg-surface-elevated"
              }`}
            >
              <div className="text-xs font-semibold">{a.label}</div>
              <div className="mt-1 text-[11px] text-muted">{a.mode}</div>
            </button>
          ))}
        </div>

        <div className="rounded-md border border-subtle bg-surface p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ArrowRightLeft className="h-4 w-4 text-blue-500" />
              <span className="text-xs font-semibold">
                Handoff: {activeAgent} → {targetAgent}
              </span>
              <Badge tone="blue">~{pkg.estimatedTokens} est. tokens</Badge>
              <Badge tone="green">{pkg.reductionPercent}% reduction</Badge>
            </div>
            <Button variant="default" size="sm" onClick={handleRelay}>
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-500" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copied ? "Switched & Copied Handoff" : `Switch & Copy for ${targetAgent}`}
            </Button>
          </div>

          <pre className="max-h-72 overflow-auto rounded border border-subtle bg-background p-3 font-mono text-[11px] whitespace-pre-wrap">
            {pkg.prompt}
          </pre>

          <div className="flex items-start gap-2 rounded border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-[11px] text-muted">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
            <span>
              DevRelay mediates local checkpoints, locks, and MCP tools, but cannot enforce
              restrictions on independently running AI agents outside its control.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
