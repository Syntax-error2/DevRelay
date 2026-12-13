import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { loadCanonicalState } from "./canonical-state.js";
import {
  MANDATORY_SAFETY_CONSTRAINTS,
  type PersistentContext,
} from "./context-engine.js";
import { buildRepoSymbolMap } from "./repo-map.js";
import { redactSecrets } from "./safety-engine.js";
import type { ContextMode } from "./schemas.js";

export interface ContextBudgetSpec {
  mode: ContextMode;
  minTokens: number;
  maxTokens: number;
}

export const CONTEXT_BUDGET_SPECS: Record<ContextMode, ContextBudgetSpec> = {
  ultra: { mode: "ultra", minTokens: 300, maxTokens: 500 },
  minimal: { mode: "minimal", minTokens: 500, maxTokens: 1000 },
  balanced: { mode: "balanced", minTokens: 2000, maxTokens: 4000 },
  deep: { mode: "deep", minTokens: 6000, maxTokens: 12000 },
};

export interface TokenCountResult {
  tokens: number;
  kind: "exact" | "estimate";
  tokenizer: string;
}

export interface OptimizeContextOptions {
  rootDir: string;
  context: PersistentContext;
  mode: ContextMode;
  customBudget?: number;
  rawInstructions?: string[];
  rawTestOutput?: string;
  historicalCheckpoints?: string[];
  candidateFiles?: string[];
  gitDiffText?: string;
}

export interface OptimizedContextPackage {
  mode: ContextMode;
  targetMaxTokens: number;
  prompt: string;
  tokenCount: TokenCountResult;
  rawTokenCount: TokenCountResult;
  reductionPercent: number;
  includedSections: string[];
  selectedFiles: string[];
  safetyConstraintsPreserved: boolean;
}

/**
 * Deterministic token estimator calibrated for English + source code.
 * Always explicitly labeled as `kind: "estimate"` when no native provider tokenizer is used.
 */
export function estimateTokens(text: string): TokenCountResult {
  const trimmed = text.trim();
  if (!trimmed) {
    return { tokens: 0, kind: "estimate", tokenizer: "deterministic-bpe-estimate" };
  }
  // Split into words, numbers, and punctuation/code operators
  const pieces = trimmed.match(/[A-Za-z0-9_]+|[^\sA-Za-z0-9_]/g) ?? [];
  const charBased = Math.ceil(trimmed.length / 4);
  const pieceBased = Math.ceil(pieces.length * 1.15);
  const tokens = Math.max(1, Math.round((charBased + pieceBased) / 2));
  return { tokens, kind: "estimate", tokenizer: "deterministic-bpe-estimate" };
}

/**
 * Deduplicate repeated instruction lines / paragraphs while keeping order.
 */
export function deduplicateInstructions(blocks: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const block of blocks) {
    for (const rawLine of block.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const norm = line.toLowerCase().replace(/\s+/g, " ");
      if (!seen.has(norm)) {
        seen.add(norm);
        result.push(line);
      }
    }
  }
  return result;
}

/**
 * Extract only failing test summaries, error messages, and key stack lines from noisy test logs.
 */
export function filterTestOutputForErrors(rawOutput: string, maxLines = 25): string {
  if (!rawOutput.trim()) return "";
  const lines = rawOutput.split(/\r?\n/);
  const errorPattern =
    /\b(FAIL|ERROR|AssertionError|Expected|Received|Exception|panic|failed|✗|×|at\s+[^\s]+:\d+)\b/i;
  const kept: string[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (errorPattern.test(trimmed)) {
      const norm = trimmed.toLowerCase();
      if (!seen.has(norm)) {
        seen.add(norm);
        kept.push(trimmed);
      }
    }
    if (kept.length >= maxLines) break;
  }

  if (kept.length === 0) {
    // No explicit error lines found — return compact tail summary
    return lines
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-5)
      .join("\n");
  }
  return kept.join("\n");
}

/**
 * Summarize a unified Git diff into compact per-file stats and changed symbols.
 */
export function summarizeGitDiff(diffText: string, maxFiles = 15): string {
  if (!diffText.trim()) return "";
  const fileSummaries: Array<{ file: string; added: number; removed: number }> = [];
  let current: { file: string; added: number; removed: number } | null = null;

  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) {
      if (current) fileSummaries.push(current);
      const match = line.match(/b\/(.+)$/);
      current = { file: match ? match[1] : line.slice(11), added: 0, removed: 0 };
    } else if (current) {
      if (line.startsWith("+") && !line.startsWith("+++")) current.added += 1;
      else if (line.startsWith("-") && !line.startsWith("---")) current.removed += 1;
    }
  }
  if (current) fileSummaries.push(current);

  return fileSummaries
    .slice(0, maxFiles)
    .map((s) => `- ${s.file} (+${s.added}/-${s.removed})`)
    .join("\n");
}

/**
 * Compress older historical checkpoints into single-line milestones.
 */
export function compressHistoricalCheckpoints(historyMarkdowns: string[], maxItems = 5): string {
  const milestones: string[] = [];
  for (const md of historyMarkdowns.slice(0, maxItems)) {
    const heading =
      md
        .split(/\r?\n/)
        .find((l) => l.startsWith("# "))
        ?.replace(/^#\s+/, "")
        .trim() ?? "Checkpoint";
    const nextMatch = md.match(/## Exact Next Action\s*\r?\n+([^\r\n]+)/);
    const note = nextMatch ? ` — next: ${nextMatch[1].trim()}` : "";
    milestones.push(`- ${heading}${note}`);
  }
  return milestones.join("\n");
}

/**
 * Dependency-aware relevant file selector:
 * Scores files by explicit mention in goal/tasks, git status, and local import edges.
 */
export function selectRelevantFiles(
  rootDir: string,
  context: PersistentContext,
  candidateFiles: string[],
  limit: number
): string[] {
  const scores = new Map<string, number>();
  const queryTerms = `${context.currentGoal} ${context.exactNextAction} ${context.unfinishedTasks.join(" ")}`
    .toLowerCase()
    .split(/[^a-z0-9_.-]+/)
    .filter((w) => w.length >= 3);

  const allCandidates = [...new Set([...context.relevantFiles, ...candidateFiles])];

  for (const file of allCandidates) {
    let score = 0;
    if (context.relevantFiles.includes(file)) score += 10;
    const lower = file.toLowerCase();
    for (const term of queryTerms) {
      if (lower.includes(term)) score += 4;
    }
    if (lower.endsWith("package.json") || lower.endsWith("cargo.toml") || lower.endsWith("composer.json")) {
      score += 2;
    }
    scores.set(file, score);
  }

  // Dependency-aware boost: inspect top seed files for local imports and boost imported neighbors
  const topSeeds = [...scores.entries()]
    .filter(([, s]) => s >= 4)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([f]) => f);

  for (const seed of topSeeds) {
    const full = path.join(rootDir, seed);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    try {
      const content = fs.readFileSync(full, "utf8").slice(0, 8192);
      const importRegex = /(?:from\s+["'](\.[^"']+)["']|require\(["'](\.[^"']+)["']\))/g;
      let m: RegExpExecArray | null;
      while ((m = importRegex.exec(content)) !== null) {
        const relImport = (m[1] ?? m[2]).replace(/\.(js|ts|tsx|jsx)$/, "");
        const resolvedBase = path
          .normalize(path.join(path.dirname(seed), relImport))
          .replace(/\\/g, "/");
        for (const cand of allCandidates) {
          const candNoExt = cand.replace(/\.(ts|tsx|js|jsx|mjs|cjs)$/, "");
          if (candNoExt === resolvedBase || candNoExt === `${resolvedBase}/index`) {
            scores.set(cand, (scores.get(cand) ?? 0) + 5);
          }
        }
      }
    } catch {
      // Ignore unreadable file
    }
  }

  return [...scores.entries()]
    .filter(([, s]) => s > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([f]) => f);
}

/**
 * Deterministic token optimization engine.
 * Hard guarantee: mandatory safety constraints are NEVER removed to fit the budget.
 */
export function buildOptimizedContext(options: OptimizeContextOptions): OptimizedContextPackage {
  const spec = CONTEXT_BUDGET_SPECS[options.mode];
  const maxTokens = options.customBudget ?? spec.maxTokens;
  const ctx = options.context;

  // Compute raw baseline size (unfiltered context + raw instructions + raw test logs + raw history + raw diff)
  const rawParts: string[] = [
    JSON.stringify(ctx, null, 2),
    ...(options.rawInstructions ?? []),
    options.rawTestOutput ?? "",
    ...(options.historicalCheckpoints ?? []),
    options.gitDiffText ?? "",
  ];
  const rawTokenCount = estimateTokens(rawParts.join("\n\n"));

  // Mandatory Safety Block — ALWAYS included, never truncated
  const safetyList = [
    ...new Set([...MANDATORY_SAFETY_CONSTRAINTS, ...ctx.safetyConstraints]),
  ];
  const safetyBlock = [
    "## Safety Constraints (Mandatory — Never Bypass)",
    ...safetyList.map((s) => `- ${s}`),
  ].join("\n");

  // Core Header Block — always included (uses canonical phaseId if available, never generic Phase 1)
  const canonical = loadCanonicalState(options.rootDir);
  const displayPhase = canonical
    ? `${canonical.phaseId} (${canonical.phaseStatus})`
    : `Phase ${ctx.activePhase}: ${ctx.phaseName}`;
  const headerBlock = [
    `# DevRelay Continuation Context (${options.mode.toUpperCase()} · budget <= ${maxTokens} est. tokens)`,
    `Project: ${ctx.projectName} | ${displayPhase} | Checkpoint v${ctx.version}`,
    `Goal: ${canonical?.currentGoal ?? ctx.currentGoal}`,
    `Next Action: ${canonical?.exactNextAction ?? ctx.exactNextAction}`,
  ].join("\n");

  const fileLimit =
    options.mode === "ultra"
      ? 4
      : options.mode === "minimal"
        ? 8
        : options.mode === "balanced"
          ? 16
          : 30;
  const selectedFiles = selectRelevantFiles(
    options.rootDir,
    ctx,
    options.candidateFiles ?? [],
    fileLimit
  );

  // Build prioritized optional sections
  const prioritizedSections: Array<{ name: string; text: string }> = [];

  if (ctx.unfinishedTasks.length > 0) {
    prioritizedSections.push({
      name: "unfinished_tasks",
      text: ["## Unfinished Tasks", ...ctx.unfinishedTasks.map((t) => `- [ ] ${t}`)].join("\n"),
    });
  }

  if (ctx.knownBlockers.length > 0) {
    prioritizedSections.push({
      name: "blockers",
      text: ["## Known Blockers", ...ctx.knownBlockers.map((b) => `- ${b}`)].join("\n"),
    });
  }

  if (selectedFiles.length > 0) {
    prioritizedSections.push({
      name: "relevant_files",
      text: ["## Relevant Files", ...selectedFiles.map((f) => `- ${f}`)].join("\n"),
    });

  }

  if (options.mode !== "ultra") {
    const symbolMap = buildRepoSymbolMap(
      options.rootDir,
      selectedFiles.length > 0 ? selectedFiles : undefined,
      options.mode === "deep" ? 20 : 8
    );
    if (symbolMap.compactMarkdown) {
      prioritizedSections.push({
        name: "symbol_repo_map",
        text: `## Symbol Repo Map\n${symbolMap.compactMarkdown}`,
      });
    }
  }

  if (ctx.verificationResults.length > 0) {
    prioritizedSections.push({
      name: "verification",
      text: [
        "## Verification Evidence",
        ...ctx.verificationResults
          .slice(-5)
          .map((v) => `- ${v.command}: ${v.status.toUpperCase()} (${v.summary})`),
      ].join("\n"),
    });
  }

  if (options.rawTestOutput) {
    const filtered = filterTestOutputForErrors(
      options.rawTestOutput,
      options.mode === "ultra" ? 5 : options.mode === "minimal" ? 10 : 25
    );
    if (filtered) {
      prioritizedSections.push({
        name: "filtered_test_errors",
        text: `## Test Error Focus\n${filtered}`,
      });
    }
  }

  const diffSource =
    options.gitDiffText ?? tryReadGitDiff(options.rootDir);
  if (diffSource) {
    const diffSummary = summarizeGitDiff(diffSource, options.mode === "deep" ? 30 : 12);
    if (diffSummary) {
      prioritizedSections.push({
        name: "git_diff_summary",
        text: `## Working Tree Diff Summary\n${diffSummary}`,
      });
    }
  }

  if (ctx.architectureDecisions.length > 0) {
    prioritizedSections.push({
      name: "decisions",
      text: [
        "## Architecture Decisions",
        ...ctx.architectureDecisions.map((d) => `- ${d}`),
      ].join("\n"),
    });
  }

  if (options.rawInstructions && options.rawInstructions.length > 0) {
    const deduped = deduplicateInstructions(options.rawInstructions);
    if (deduped.length > 0) {
      prioritizedSections.push({
        name: "deduped_instructions",
        text: ["## Project Instructions (Deduplicated)", ...deduped.slice(0, 20)].join("\n"),
      });
    }
  }

  if (ctx.completedTasks.length > 0) {
    prioritizedSections.push({
      name: "completed_tasks",
      text: ["## Completed Tasks", ...ctx.completedTasks.slice(-10).map((t) => `- [x] ${t}`)].join(
        "\n"
      ),
    });
  }

  if (options.historicalCheckpoints && options.historicalCheckpoints.length > 0) {
    const compressed = compressHistoricalCheckpoints(options.historicalCheckpoints);
    if (compressed) {
      prioritizedSections.push({
        name: "compressed_history",
        text: `## Prior Milestones (Compressed)\n${compressed}`,
      });
    }
  }

  // Assemble within budget while ALWAYS preserving headerBlock + safetyBlock
  const includedBlocks: string[] = [headerBlock];
  const includedSections: string[] = ["header", "safety_constraints"];

  let usedTokens = estimateTokens(`${headerBlock}\n\n${safetyBlock}`).tokens;

  for (const section of prioritizedSections) {
    if (usedTokens >= maxTokens) break;
    const secTokens = estimateTokens(section.text).tokens;
    if (usedTokens + secTokens <= maxTokens) {
      includedBlocks.push(section.text);
      includedSections.push(section.name);
      usedTokens += secTokens;
    } else {
      // Partial line inclusion strictly bounded so final output stays <= maxTokens
      const remaining = maxTokens - usedTokens - 4;
      if (remaining >= 20) {
        const lines = section.text.split("\n");
        const partial: string[] = [lines[0]];
        let partialTokens = estimateTokens(lines[0]).tokens;
        for (const line of lines.slice(1)) {
          const lt = estimateTokens(line).tokens;
          if (partialTokens + lt > remaining) break;
          partial.push(line);
          partialTokens += lt;
        }
        if (partial.length > 1) {
          includedBlocks.push(partial.join("\n"));
          includedSections.push(section.name);
          usedTokens += partialTokens;
        }
      }
    }
  }

  // Always append mandatory safety constraints last (never dropped)
  includedBlocks.push(safetyBlock);

  // Final budget verification pass: trim lowest-priority optional blocks if combined token count exceeds maxTokens
  while (includedBlocks.length > 2) {
    const candidate = redactSecrets(includedBlocks.join("\n\n")).text;
    if (estimateTokens(candidate).tokens <= maxTokens) break;
    // Remove last optional block (right before safetyBlock)
    includedBlocks.splice(includedBlocks.length - 2, 1);
  }

  const { text: prompt } = redactSecrets(includedBlocks.join("\n\n"));
  const tokenCount = estimateTokens(prompt);
  const reductionPercent =
    rawTokenCount.tokens > 0
      ? Math.max(
          0,
          Math.round(((rawTokenCount.tokens - tokenCount.tokens) / rawTokenCount.tokens) * 100)
        )
      : 0;

  return {
    mode: options.mode,
    targetMaxTokens: maxTokens,
    prompt,
    tokenCount,
    rawTokenCount,
    reductionPercent,
    includedSections,
    selectedFiles,
    safetyConstraintsPreserved: MANDATORY_SAFETY_CONSTRAINTS.every((c) => prompt.includes(c)),
  };
}

function tryReadGitDiff(rootDir: string): string {
  try {
    return execFileSync("git", ["diff", "--no-color"], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
  } catch {
    return "";
  }
}
