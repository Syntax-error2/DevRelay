import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { syncAgentInstructionFile } from "./agent-relay.js";
import {
  type CanonicalProjectState,
  loadCanonicalState,
  type PhaseStatus,
  saveCanonicalState,
  type StructuredVerificationEvidence,
} from "./canonical-state.js";
import {
  loadPersistentContext,
  MANDATORY_SAFETY_CONSTRAINTS,
  type PersistentContext,
  saveCheckpoint,
  type VerificationSummary,
  writeFileAtomic,
} from "./context-engine.js";
import { DEFAULT_EXCLUSIONS, isExcludedPath } from "./exclusions.js";
import { inspectGit } from "./git.js";
import { validateProjectDirectory } from "./path-safety.js";
import { loadVerificationLedger } from "./verification-engine.js";

export const CURRENT_PARSER_VERSION = "0.2.1";

export interface DiscoveredCheckpointCandidate {
  relativePath: string;
  sizeBytes: number;
  mtimeMs: number;
  sha256: string;
  score: number;
}

export interface ParsedTestRun {
  raw: string;
  passedTests: number;
  failedTests: number;
  assertions: number | null;
  scope: "full_suite" | "targeted";
  orderIndex: number;
  timestampHint: string | null;
}

export interface ParsedExternalCheckpoint {
  sourcePath: string;
  sourceSha256: string;
  phaseId: string;
  phaseStatus: PhaseStatus;
  phaseLabel: string;
  phaseNumber: number;
  statusSummary: string;
  latestFullSuiteTest: ParsedTestRun | null;
  allParsedTests: ParsedTestRun[];
  buildStatus: "passed" | "failed" | "unknown";
  typecheckStatus: "passed" | "failed" | "unknown";
  rawVerificationLines: string[];
  constraints: string[];
  blockers: string[];
  completedTasks: string[];
  unfinishedTasks: string[];
  decisions: string[];
  exactNextAction: string;
  isNonGitDeclared: boolean;
}

export interface CheckpointSyncState {
  schemaVersion: string;
  parserVersion?: string;
  lastSyncedAt: string;
  sourcePath: string;
  sourceSha256: string;
  syncedContextVersion: number;
  syncedContextChecksum: string;
}

export interface ExternalSyncStatus {
  placeholderDetected: boolean;
  candidates: DiscoveredCheckpointCandidate[];
  trackedSource: string | null;
  status:
    | "no_external_found"
    | "placeholder_needs_import"
    | "in_sync"
    | "external_updated"
    | "conflict";
  externalChanged: boolean;
  localChanged: boolean;
}

export interface SyncResult {
  synced: boolean;
  deduplicated: boolean;
  requiresApproval: boolean;
  conflictDetected: boolean;
  resolutionApplied: "none" | "prefer_external" | "merge" | "keep_local";
  sourcePath: string | null;
  sourceSha256: string | null;
  originalUntouched: true;
  parsed: ParsedExternalCheckpoint | null;
  contextVersion: number | null;
  message: string;
}

const CHECKPOINT_FILENAME_PATTERNS: Array<{ regex: RegExp; weight: number }> = [
  { regex: /^development_checkpoint\.md$/i, weight: 100 },
  { regex: /^checkpoint\.md$/i, weight: 90 },
  { regex: /checkpoint.*\.md$/i, weight: 80 },
  { regex: /^handoff\.md$/i, weight: 60 },
  { regex: /^progress\.md$/i, weight: 50 },
  { regex: /^status\.md$/i, weight: 40 },
];

export function stripUtf8Bom(raw: string): string {
  return raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
}

export function sha256Text(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Detects whether `.devrelay/checkpoint.md` is missing or still a generated placeholder
 * (e.g., the ~169-byte boilerplate template created before discovering real project docs).
 */
export function isPlaceholderCheckpoint(rootDir: string): boolean {
  const cpPath = path.join(rootDir, ".devrelay", "checkpoint.md");
  if (!fs.existsSync(cpPath)) return true;
  const content = stripUtf8Bom(fs.readFileSync(cpPath, "utf8")).trim();
  if (content.length === 0) return true;

  const placeholderMarkers = [
    "Review discovered stack and define first goal.",
    "Review project status and define next task.",
    "Inspect .devrelay/checkpoint.md and begin work.",
    "Define initial development goal.",
  ];
  if (placeholderMarkers.some((m) => content.includes(m))) {
    return true;
  }

  // Very short generated stub with no tasks or verification evidence
  if (content.length <= 240 && !content.includes("## ") && !/\d+\s+passing/i.test(content)) {
    return true;
  }
  return false;
}

/**
 * Automatically discovers existing checkpoint markdown documents across the repository
 * (works identically for Git and non-Git repositories).
 */
export function discoverExternalCheckpoints(rootDir: string): DiscoveredCheckpointCandidate[] {
  const candidates: DiscoveredCheckpointCandidate[] = [];
  const exclusions = [...DEFAULT_EXCLUSIONS, ".devrelay"];

  function walk(dir: string, depth: number) {
    if (depth > 6) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const rel = path.relative(rootDir, fullPath).replace(/\\/g, "/");

      if (isExcludedPath(rel, exclusions)) continue;

      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
        continue;
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) continue;

      let score = 0;
      for (const pat of CHECKPOINT_FILENAME_PATTERNS) {
        if (pat.regex.test(entry.name)) {
          score = Math.max(score, pat.weight);
        }
      }
      if (score === 0) continue;

      // Boost docs/qa/ and docs/ locations
      const lowerRel = rel.toLowerCase();
      if (lowerRel.startsWith("docs/qa/")) score += 20;
      else if (lowerRel.startsWith("docs/")) score += 10;

      try {
        const stat = fs.statSync(fullPath);
        if (stat.size === 0 || stat.size > 1_048_576) continue;
        const raw = stripUtf8Bom(fs.readFileSync(fullPath, "utf8"));
        candidates.push({
          relativePath: rel,
          sizeBytes: stat.size,
          mtimeMs: Math.trunc(stat.mtimeMs),
          sha256: sha256Text(raw),
          score,
        });
      } catch {
        // Ignore unreadable file
      }
    }
  }

  walk(rootDir, 0);
  return candidates.sort((a, b) => b.score - a.score || b.mtimeMs - a.mtimeMs);
}

/**
 * Parses an external UTF-8 Markdown checkpoint document and extracts:
 * - latest development phase & status
 * - latest FULL-SUITE verification result (ignoring older or targeted test runs)
 * - safety constraints, blockers, completed/unfinished tasks, decisions, and exact next action.
 */
export function parseExternalCheckpointMarkdown(
  sourceRelPath: string,
  rawContent: string
): ParsedExternalCheckpoint {
  const clean = stripUtf8Bom(rawContent);
  const sourceSha256 = sha256Text(clean);
  const lines = clean.split(/\r?\n/);

  let phaseId = "Active Development";
  let phaseStatus: PhaseStatus = "in_progress";
  let phaseLabel = "Active Development";
  let phasePriority = 0;
  let phaseNumber = 1;
  let statusSummary = "";
  let exactNextAction = "";
  let isNonGitDeclared = false;
  let buildStatus: "passed" | "failed" | "unknown" = "unknown";
  let typecheckStatus: "passed" | "failed" | "unknown" = "unknown";

  const constraints: string[] = [];
  const blockers: string[] = [];
  const completedTasks: string[] = [];
  const unfinishedTasks: string[] = [];
  const decisions: string[] = [];
  const parsedTests: ParsedTestRun[] = [];
  const rawVerificationLines: string[] = [];

  let currentSection = "";
  let currentDateHint: string | null = null;
  let orderCounter = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Track section headings
    if (/^#{1,6}\s+/.test(line)) {
      currentSection = line.replace(/^#{1,6}\s+/, "").trim().toLowerCase();
      const dateMatch = line.match(/\b(20\d{2}-\d{2}-\d{2}(?:[T ][0-9:]+Z?)?)\b/);
      if (dateMatch) currentDateHint = dateMatch[1];
      continue;
    }

    const inlineDate = line.match(/\b(20\d{2}-\d{2}-\d{2}(?:[T ][0-9:]+Z?)?)\b/);
    if (inlineDate) currentDateHint = inlineDate[1];

    const lower = line.toLowerCase();
    const cleanedLine = line.replace(/^[-*]\s*/, "").replace(/\*\*/g, "").trim();

    // Non-Git detection
    if (/\b(non[-\s]?git|no\s+git\s+metadata)\b/i.test(line)) {
      isNonGitDeclared = true;
      constraints.push("Non-Git project: preserve files on disk without assuming Git recovery.");
    }

    // Alphabetic, numeric, semantic, or custom phase extraction (Phase O, Phase 5.1, Milestone M7, Sprint 12, Production readiness)
    const phaseMatch = line.match(
      /\b((?:Phase|Milestone|Sprint)\s+[A-Za-z0-9][A-Za-z0-9._-]*|Production\s+readiness)\b([^\n]*)/i
    );
    if (
      phaseMatch &&
      (lower.includes("completed") ||
        lower.includes("complete") ||
        lower.includes("verified") ||
        lower.includes("active") ||
        lower.includes("current") ||
        lower.includes("status") ||
        lower.includes("phase") ||
        lower.includes("milestone") ||
        lower.includes("sprint"))
    ) {
      const linePriority =
        currentSection.includes("current") ||
        currentSection.includes("status") ||
        currentSection.includes("overview") ||
        (!line.startsWith("-") && !line.startsWith("*") && orderCounter === 0)
          ? 3
          : currentSection.includes("history") ||
              currentSection.includes("historical") ||
              currentSection.includes("verification") ||
              lower.includes("baseline")
            ? 1
            : 2;

      if (linePriority >= phasePriority) {
        phasePriority = linePriority;
        const candidateId = phaseMatch[1].trim();
        const tail = (phaseMatch[2] ?? "").trim();
        phaseId = candidateId;

        if (/\b(completed|complete|done)\b/i.test(line)) {
          phaseStatus = "completed";
        } else if (/\bverified\b/i.test(line)) {
          phaseStatus = "verified";
        } else if (/\bblocked\b/i.test(line)) {
          phaseStatus = "blocked";
        } else {
          phaseStatus = "in_progress";
        }

        const numMatch = candidateId.match(/(\d+)/);
        if (numMatch) {
          const parsedNum = Number.parseInt(numMatch[1], 10);
          if (Number.isFinite(parsedNum) && parsedNum >= 1 && parsedNum <= 5) {
            phaseNumber = parsedNum;
          }
        }

        phaseLabel = tail
          ? `${candidateId} — ${tail.replace(/^[\s:—·-]+/, "").replace(/\*+/g, "").trim()}`
          : `${candidateId} (${phaseStatus})`;
        if (
          lower.includes("verified") ||
          lower.includes("completed") ||
          lower.includes("complete") ||
          lower.includes("status")
        ) {
          statusSummary = cleanedLine;
        }
      }
    }

    // Build & Typecheck structured evidence extraction (handles "Typecheck and build passed", "Build and typecheck passed", etc.)
    if (/\bbuild\b/i.test(lower) && /\b(pass(?:ed|ing)?|succeeded|ok|green)\b/i.test(lower)) {
      buildStatus = "passed";
      rawVerificationLines.push(cleanedLine);
    } else if (/\bbuild\b/i.test(lower) && /\b(fail(?:ed|ing)?|error)\b/i.test(lower)) {
      buildStatus = "failed";
      rawVerificationLines.push(cleanedLine);
    }

    if (/\b(typecheck|type-check|tsc)\b/i.test(lower) && /\b(pass(?:ed|ing)?|clean|0 errors|ok)\b/i.test(lower)) {
      typecheckStatus = "passed";
      rawVerificationLines.push(cleanedLine);
    } else if (/\b(typecheck|type-check|tsc)\b/i.test(lower) && /\b(fail(?:ed|ing)?|error)\b/i.test(lower)) {
      typecheckStatus = "failed";
      rawVerificationLines.push(cleanedLine);
    }

    // Test result extraction:
    // Priority 1: explicit "Full [SQLite] suite 79 passed / 4,572 assertions" or "Final suite 71 passed / 4,093 assertions"
    // Priority 2: "79 passing tests / 4,572 assertions", "79 tests and 4,572 assertions", "78 tests / 4,534 assertions passed"
    const fullSuitePhrase = line.match(
      /\b(?:full|final)\s+(?:[A-Za-z0-9_-]+\s+)?suite\s+(?:passed\s+)?(\d[\d,]*)\s*(?:tests?\s*)?(?:passed|passing)?\s*(?:\/|,|\||and)\s*(\d[\d,]*)\s*assertions?/i
    );
    const testMatch =
      fullSuitePhrase ??
      line.match(
        /(\d[\d,]*)\s+(?:passing|passed)\s+tests?(?:[^\n\d]{0,12}(\d[\d,]*)\s+assertions?)?/i
      ) ??
      line.match(
        /(\d[\d,]*)\s+tests?\s+(?:passed|passing)(?:[^\n\d]{0,12}(\d[\d,]*)\s+assertions?)?/i
      ) ??
      line.match(
        /(\d[\d,]*)\s+tests?\s*(?:and|\/|,|\|)\s*(\d[\d,]*)\s+assertions?/i
      ) ??
      line.match(
        /tests?\s*[:\-]\s*(\d[\d,]*)\s+(?:passing|passed)(?:.*?(\d[\d,]*)\s+assertions?)?/i
      );

    if (testMatch) {
      const passedTests = Number.parseInt(testMatch[1].replace(/,/g, ""), 10);
      const assertions = testMatch[2]
        ? Number.parseInt(testMatch[2].replace(/,/g, ""), 10)
        : null;
      const failMatch = line.match(/(\d[\d,]*)\s+fail(?:ed|ing)/i);
      const failedTests = failMatch ? Number.parseInt(failMatch[1].replace(/,/g, ""), 10) : 0;

      const isTargeted =
        !fullSuitePhrase &&
        (/\b(targeted|subset|single|focused|unit-only|smoke|partial)\b/i.test(line) ||
          /\b(targeted|subset|focused|partial)\b/i.test(currentSection));

      rawVerificationLines.push(cleanedLine);
      parsedTests.push({
        raw: cleanedLine,
        passedTests,
        failedTests,
        assertions,
        scope: isTargeted ? "targeted" : "full_suite",
        orderIndex: orderCounter++,
        timestampHint: currentDateHint,
      });
    }

    // Explicit Next task / Next action extraction (handles ":", "-", "—", and middle dot "·")
    const nextMatch = line.match(
      /^(?:[-*]\s*)?(?:\*\*)?(?:explicit\s+)?(?:exact\s+next\s+action|next\s+(?:task|action|step)|next)(?:\*\*)?\s*[:\-—·]\s*(.+)$/i
    );
    if (nextMatch) {
      const val = nextMatch[1].replace(/\*\*/g, "").trim();
      if (val) {
        exactNextAction = val;
        unfinishedTasks.push(val);
      }
      continue;
    }

    // Plain paragraph directly inside "## Next Action" / "## Next Task" / "## Next Step"
    if (
      !line.startsWith("-") &&
      !line.startsWith("*") &&
      (currentSection.includes("next action") ||
        currentSection.includes("next task") ||
        currentSection.includes("next step"))
    ) {
      exactNextAction = cleanedLine;
      unfinishedTasks.push(cleanedLine);
      continue;
    }

    // Bullet / checkbox extraction by section
    if (/^[-*]\s*\[x\]\s+/i.test(line)) {
      completedTasks.push(line.replace(/^[-*]\s*\[x\]\s+/i, "").trim());
    } else if (/^[-*]\s*\[\s\]\s+/.test(line)) {
      const task = line.replace(/^[-*]\s*\[\s\]\s+/, "").trim();
      unfinishedTasks.push(task);
      if (!exactNextAction) exactNextAction = task;
    } else if (/^[-*]\s+/.test(line)) {
      const item = cleanedLine;
      if (currentSection.includes("constraint") || currentSection.includes("safety") || currentSection.includes("rule")) {
        constraints.push(item);
      } else if (currentSection.includes("blocker") || currentSection.includes("risk")) {
        if (!/^none\b/i.test(item)) blockers.push(item);
      } else if (currentSection.includes("decision") || currentSection.includes("architecture")) {
        decisions.push(item);
      } else if (currentSection.includes("next") || currentSection.includes("pending") || currentSection.includes("remaining")) {
        unfinishedTasks.push(item);
        if (!exactNextAction) exactNextAction = item;
      }
    }

    // Inline safety/QA constraints even outside a dedicated section
    if (/\b(synthetic\s+qa\s+only|synthetic[-\s]data[-\s]only|no\s+production\s+data|read[-\s]only\s+legacy)\b/i.test(line)) {
      constraints.push(cleanedLine);
    }
    if (/^(?:[-*]\s*)?(?:\*\*)?blocker(?:\*\*)?\s*[:\-]\s*(.+)$/i.test(line)) {
      const b = line.replace(/^(?:[-*]\s*)?(?:\*\*)?blocker(?:\*\*)?\s*[:\-]\s*/i, "").trim();
      if (b && !/^none\b/i.test(b)) blockers.push(b);
    }
  }

  // Select the LATEST FULL-SUITE test result (preferring latest timestamp/order among full-suite runs;
  // only fall back to targeted if zero full-suite runs exist).
  const fullSuiteRuns = parsedTests.filter((t) => t.scope === "full_suite");
  const latestFullSuiteTest = pickLatestTestRun(fullSuiteRuns) ?? pickLatestTestRun(parsedTests);

  const dedupedUnfinished = dedupe(unfinishedTasks);
  if (!exactNextAction) {
    exactNextAction = dedupedUnfinished[0] ?? `Continue ${phaseId}`;
  }

  return {
    sourcePath: sourceRelPath,
    sourceSha256,
    phaseId,
    phaseStatus,
    phaseLabel,
    phaseNumber,
    statusSummary: statusSummary || `${phaseId} (${phaseStatus})`,
    latestFullSuiteTest,
    allParsedTests: parsedTests,
    buildStatus,
    typecheckStatus,
    rawVerificationLines: dedupe(rawVerificationLines),
    constraints: dedupe(constraints),
    blockers: dedupe(blockers),
    completedTasks: dedupe(completedTasks),
    unfinishedTasks: dedupedUnfinished,
    decisions: dedupe(decisions),
    exactNextAction,
    isNonGitDeclared,
  };
}

function pickLatestTestRun(runs: ParsedTestRun[]): ParsedTestRun | null {
  if (runs.length === 0) return null;
  const sorted = [...runs].sort((a, b) => {
    if (a.timestampHint && b.timestampHint && a.timestampHint !== b.timestampHint) {
      return a.timestampHint.localeCompare(b.timestampHint);
    }
    return a.orderIndex - b.orderIndex;
  });
  return sorted[sorted.length - 1];
}

export function loadSyncState(rootDir: string): CheckpointSyncState | null {
  const p = path.join(rootDir, ".devrelay", "sync-state.json");
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf8")) as CheckpointSyncState;
  } catch {
    return null;
  }
}

export function checkExternalCheckpointStatus(rootDir: string): ExternalSyncStatus {
  const placeholderDetected = isPlaceholderCheckpoint(rootDir);
  const candidates = discoverExternalCheckpoints(rootDir);
  const syncState = loadSyncState(rootDir);
  const localCtx = loadPersistentContext(rootDir);

  if (candidates.length === 0) {
    return {
      placeholderDetected,
      candidates: [],
      trackedSource: syncState?.sourcePath ?? null,
      status: "no_external_found",
      externalChanged: false,
      localChanged: false,
    };
  }

  const primary =
    (syncState ? candidates.find((c) => c.relativePath === syncState.sourcePath) : undefined) ??
    candidates[0];

  if (!syncState) {
    return {
      placeholderDetected,
      candidates,
      trackedSource: primary.relativePath,
      status: placeholderDetected ? "placeholder_needs_import" : "external_updated",
      externalChanged: true,
      localChanged: Boolean(localCtx && !placeholderDetected),
    };
  }

  const externalChanged = primary.sha256 !== syncState.sourceSha256;
  const localChanged = Boolean(
    localCtx?.checksum && localCtx.checksum !== syncState.syncedContextChecksum
  );

  const status =
    externalChanged && localChanged
      ? "conflict"
      : externalChanged
        ? "external_updated"
        : "in_sync";

  return {
    placeholderDetected,
    candidates,
    trackedSource: primary.relativePath,
    status,
    externalChanged,
    localChanged,
  };
}

/**
 * User-approved import & synchronization of an external checkpoint document into `.devrelay/`.
 * - Deduplicates via SHA-256 content hash.
 * - Detects conflicts when both external doc and local `.devrelay/context.json` changed.
 * - NEVER overwrites or modifies the original external checkpoint file.
 */
export function syncExternalCheckpoint(params: {
  rootDir: string;
  projectId: string;
  projectName: string;
  sourcePath?: string;
  approved: boolean;
  strategy?: "prefer_external" | "merge" | "keep_local";
}): SyncResult {
  const { rootDir, projectId, projectName, approved, strategy = "merge" } = params;
  const candidates = discoverExternalCheckpoints(rootDir);

  let resolvedRelPath: string | null = null;
  if (params.sourcePath) {
    const abs = path.isAbsolute(params.sourcePath)
      ? params.sourcePath
      : path.resolve(rootDir, params.sourcePath);
    if (!fs.existsSync(abs)) {
      return {
        synced: false,
        deduplicated: false,
        requiresApproval: false,
        conflictDetected: false,
        resolutionApplied: "none",
        sourcePath: params.sourcePath,
        sourceSha256: null,
        originalUntouched: true,
        parsed: null,
        contextVersion: null,
        message: `External checkpoint not found: ${params.sourcePath}`,
      };
    }
    resolvedRelPath = path.relative(rootDir, abs).replace(/\\/g, "/");
  } else {
    const syncState = loadSyncState(rootDir);
    resolvedRelPath =
      (syncState && candidates.find((c) => c.relativePath === syncState.sourcePath)?.relativePath) ??
      candidates[0]?.relativePath ??
      null;
  }

  if (!resolvedRelPath) {
    return {
      synced: false,
      deduplicated: false,
      requiresApproval: false,
      conflictDetected: false,
      resolutionApplied: "none",
      sourcePath: null,
      sourceSha256: null,
      originalUntouched: true,
      parsed: null,
      contextVersion: null,
      message: "No external checkpoint documents discovered in repository.",
    };
  }

  const fullPath = path.join(rootDir, resolvedRelPath);
  const rawContent = fs.readFileSync(fullPath, "utf8");
  const parsed = parseExternalCheckpointMarkdown(resolvedRelPath, rawContent);

  const syncState = loadSyncState(rootDir);
  const localCtx = loadPersistentContext(rootDir);
  const placeholder = isPlaceholderCheckpoint(rootDir);

  // Content-hash deduplication: identical SHA-256 AND current parserVersion AND valid canonical state -> skip
  const canonicalExists = Boolean(loadCanonicalState(rootDir));
  const parserOutdated = syncState?.parserVersion !== CURRENT_PARSER_VERSION;
  if (
    syncState &&
    syncState.sourcePath === resolvedRelPath &&
    syncState.sourceSha256 === parsed.sourceSha256 &&
    !placeholder &&
    canonicalExists &&
    !parserOutdated
  ) {
    return {
      synced: false,
      deduplicated: true,
      requiresApproval: false,
      conflictDetected: false,
      resolutionApplied: "none",
      sourcePath: resolvedRelPath,
      sourceSha256: parsed.sourceSha256,
      originalUntouched: true,
      parsed,
      contextVersion: localCtx?.version ?? syncState.syncedContextVersion,
      message: `Already in sync with ${resolvedRelPath} (SHA-256 ${parsed.sourceSha256.slice(0, 12)} unchanged, parser v${CURRENT_PARSER_VERSION}).`,
    };
  }

  const localChanged = Boolean(
    localCtx &&
      !placeholder &&
      syncState &&
      localCtx.checksum &&
      localCtx.checksum !== syncState.syncedContextChecksum
  );
  const conflictDetected = Boolean(localChanged && syncState?.sourceSha256 !== parsed.sourceSha256);

  if (!approved) {
    return {
      synced: false,
      deduplicated: false,
      requiresApproval: true,
      conflictDetected,
      resolutionApplied: "none",
      sourcePath: resolvedRelPath,
      sourceSha256: parsed.sourceSha256,
      originalUntouched: true,
      parsed,
      contextVersion: localCtx?.version ?? null,
      message: `Preview ready for ${resolvedRelPath}. Pass approved=true (--approve) to synchronize into .devrelay/.`,
    };
  }

  if (conflictDetected && strategy === "keep_local" && localCtx) {
    writeSyncState(rootDir, {
      schemaVersion: "1.0.0",
      lastSyncedAt: new Date().toISOString(),
      sourcePath: resolvedRelPath,
      sourceSha256: parsed.sourceSha256,
      syncedContextVersion: localCtx.version,
      syncedContextChecksum: localCtx.checksum ?? "",
    });
    return {
      synced: true,
      deduplicated: false,
      requiresApproval: false,
      conflictDetected: true,
      resolutionApplied: "keep_local",
      sourcePath: resolvedRelPath,
      sourceSha256: parsed.sourceSha256,
      originalUntouched: true,
      parsed,
      contextVersion: localCtx.version,
      message: `Conflict resolved with keep_local; original ${resolvedRelPath} untouched.`,
    };
  }

  const now = new Date().toISOString();
  const verificationEntry: VerificationSummary | null = parsed.latestFullSuiteTest
    ? {
        command: `imported:${resolvedRelPath}`,
        status: parsed.latestFullSuiteTest.failedTests === 0 ? "passed" : "failed",
        exitCode: parsed.latestFullSuiteTest.failedTests === 0 ? 0 : 1,
        timestamp: parsed.latestFullSuiteTest.timestampHint ?? now,
        summary: formatParsedTestSummary(parsed.latestFullSuiteTest),
      }
    : null;

  const mergeLocal = strategy === "merge" && localCtx && !placeholder && !parserOutdated;

  const isStalePlaceholderTask = (t: string) =>
    /^(continue active development|define next task|review discovered stack|inspect \.devrelay)/i.test(
      t.trim()
    );

  const mergedCompleted = mergeLocal
    ? dedupe([...localCtx.completedTasks, ...parsed.completedTasks])
    : parsed.completedTasks;
  const mergedUnfinished = (
    mergeLocal
      ? dedupe([...parsed.unfinishedTasks, ...localCtx.unfinishedTasks])
      : parsed.unfinishedTasks
  ).filter((t) => !isStalePlaceholderTask(t));
  const mergedDecisions = mergeLocal
    ? dedupe([...localCtx.architectureDecisions, ...parsed.decisions])
    : parsed.decisions;
  const mergedConstraints = dedupe([
    ...MANDATORY_SAFETY_CONSTRAINTS,
    ...(mergeLocal ? localCtx.safetyConstraints : []),
    ...parsed.constraints,
  ]);
  const mergedBlockers = mergeLocal
    ? dedupe([...localCtx.knownBlockers, ...parsed.blockers])
    : parsed.blockers;
  const mergedVerification = verificationEntry
    ? [...(mergeLocal ? localCtx.verificationResults : []), verificationEntry]
    : mergeLocal
      ? localCtx.verificationResults
      : [];

  const git = inspectGit(rootDir);
  const updatedCtx: PersistentContext = saveCheckpoint(rootDir, {
    schemaVersion: "1.0.0",
    projectId,
    projectName,
    trigger: "manual",
    activeAgent: localCtx?.activeAgent ?? null,
    currentGoal: `${parsed.statusSummary} — Next: ${parsed.exactNextAction}`,
    activePhase: parsed.phaseNumber,
    phaseName: parsed.phaseLabel,
    completedTasks: mergedCompleted,
    unfinishedTasks: mergedUnfinished,
    architectureDecisions: mergedDecisions,
    safetyConstraints: mergedConstraints,
    relevantFiles: dedupe([resolvedRelPath, ...(localCtx?.relevantFiles ?? [])]),
    verificationResults: mergedVerification,
    knownBlockers: mergedBlockers,
    exactNextAction: parsed.exactNextAction,
    git,
  });

  // Keep .devrelay/canonical-state.json, .devrelay/state.json, and .devrelay/verification.json consistent across Desktop, CLI, and MCP
  const prevCanonical = loadCanonicalState(rootDir);
  const structuredVerification: StructuredVerificationEvidence | null =
    parsed.latestFullSuiteTest ||
    parsed.buildStatus !== "unknown" ||
    parsed.typecheckStatus !== "unknown"
      ? {
          testsPassed: parsed.latestFullSuiteTest?.passedTests ?? null,
          testsFailed: parsed.latestFullSuiteTest?.failedTests ?? null,
          assertions: parsed.latestFullSuiteTest?.assertions ?? null,
          buildStatus: parsed.buildStatus,
          typecheckStatus: parsed.typecheckStatus,
          scope: parsed.latestFullSuiteTest?.scope ?? "unknown",
          provenance: "reported_checkpoint",
          source: resolvedRelPath,
          timestamp: parsed.latestFullSuiteTest?.timestampHint ?? now,
          summary: [
            parsed.latestFullSuiteTest ? formatParsedTestSummary(parsed.latestFullSuiteTest) : null,
            parsed.buildStatus !== "unknown" ? `build ${parsed.buildStatus}` : null,
            parsed.typecheckStatus !== "unknown" ? `typecheck ${parsed.typecheckStatus}` : null,
          ]
            .filter(Boolean)
            .join(" · "),
          rawEvidence: parsed.rawVerificationLines,
          uncertainFlags: [],
        }
      : prevCanonical?.verification ?? null;

  const canonical: CanonicalProjectState = {
    schemaVersion: "2.0.0",
    projectId,
    projectName,
    rootPath: rootDir.replace(/\\/g, "/"),
    stackSummary: prevCanonical?.stackSummary ?? [],
    isGitRepo: git.isGitRepo,
    gitBranch: git.branch,
    phaseId: parsed.phaseId,
    phaseStatus: parsed.phaseStatus,
    currentGoal: updatedCtx.currentGoal,
    completedTasks: updatedCtx.completedTasks,
    pendingTasks: updatedCtx.unfinishedTasks,
    exactNextAction: updatedCtx.exactNextAction,
    verification: structuredVerification,
    safetyConstraints: updatedCtx.safetyConstraints,
    knownBlockers: updatedCtx.knownBlockers,
    externalCheckpointSource: resolvedRelPath,
    syncVersion: updatedCtx.version,
    activeAgent: updatedCtx.activeAgent,
    lastConfirmedProgress: parsed.statusSummary,
    updatedAt: updatedCtx.updatedAt,
    automationPolicy: prevCanonical?.automationPolicy ?? "assisted",
    uncertainFields: [],
  };
  saveCanonicalState(rootDir, canonical);

  writeFileAtomic(
    path.join(rootDir, ".devrelay", "state.json"),
    JSON.stringify(
      {
        schemaVersion: "2.0.0",
        activePhase: updatedCtx.activePhase,
        phaseId: parsed.phaseId,
        phaseName: parsed.phaseLabel,
        phaseStatus: parsed.phaseStatus,
        status: parsed.phaseStatus,
        activeAgent: updatedCtx.activeAgent,
        updatedAt: updatedCtx.updatedAt,
        completedTasks: updatedCtx.completedTasks,
        unfinishedTasks: updatedCtx.unfinishedTasks,
        blockers: updatedCtx.knownBlockers,
        nextAction: updatedCtx.exactNextAction,
        externalCheckpointSource: resolvedRelPath,
        verification: structuredVerification,
      },
      null,
      2
    )
  );

  if (verificationEntry) {
    const ledger = loadVerificationLedger(rootDir);
    const alreadyRecorded = ledger.runs.some(
      (r) =>
        r.command === verificationEntry.command &&
        r.outputExcerpt === verificationEntry.summary
    );
    if (!alreadyRecorded) {
      ledger.runs.push({
        id: `sync-${Date.now()}`,
        runner: "external-checkpoint",
        command: verificationEntry.command,
        status: verificationEntry.status,
        exitCode: verificationEntry.exitCode,
        durationMs: 0,
        timestamp: verificationEntry.timestamp,
        outputExcerpt: verificationEntry.summary,
        scope: "full_suite" === parsed.latestFullSuiteTest?.scope ? "full_regression" : "targeted",
      });
      ledger.updatedAt = now;
      writeFileAtomic(
        path.join(rootDir, ".devrelay", "verification.json"),
        JSON.stringify(ledger, null, 2)
      );
    }
  }

  writeSyncState(rootDir, {
    schemaVersion: "2.0.0",
    parserVersion: CURRENT_PARSER_VERSION,
    lastSyncedAt: now,
    sourcePath: resolvedRelPath,
    sourceSha256: parsed.sourceSha256,
    syncedContextVersion: updatedCtx.version,
    syncedContextChecksum: updatedCtx.checksum ?? "",
  });

  return {
    synced: true,
    deduplicated: false,
    requiresApproval: false,
    conflictDetected,
    resolutionApplied: conflictDetected ? strategy : "prefer_external",
    sourcePath: resolvedRelPath,
    sourceSha256: parsed.sourceSha256,
    originalUntouched: true,
    parsed,
    contextVersion: updatedCtx.version,
    message: `Synchronized ${resolvedRelPath} -> .devrelay/checkpoint.md (v${updatedCtx.version}) without modifying original document.`,
  };
}

/**
 * Automatically repairs stale canonical state (e.g., after a parser upgrade or external checkpoint edit)
 * for previously approved external checkpoint sources, and retroactively applies the idempotent
 * DevRelay Development Protocol to safe registered projects.
 */
export function ensureSyncedCanonicalState(
  rootDir: string,
  projectId: string,
  projectName: string
): CanonicalProjectState | null {
  const safety = validateProjectDirectory(rootDir);
  if (!safety.safe) {
    return loadCanonicalState(rootDir);
  }

  // Retroactively apply idempotent DevRelay Development Protocol (preserves existing content)
  syncAgentInstructionFile(rootDir, "codex", projectName);
  syncAgentInstructionFile(rootDir, "gemini", projectName);

  const syncState = loadSyncState(rootDir);
  const existingCanonical = loadCanonicalState(rootDir);

  if (syncState) {
    const sourceFull = path.join(rootDir, syncState.sourcePath);
    if (fs.existsSync(sourceFull)) {
      const currentSha = sha256Text(stripUtf8Bom(fs.readFileSync(sourceFull, "utf8")));
      const needsRepair =
        syncState.parserVersion !== CURRENT_PARSER_VERSION ||
        syncState.sourceSha256 !== currentSha ||
        !existingCanonical ||
        existingCanonical.phaseId === "Active Development" ||
        existingCanonical.phaseId === "Phase 1";

      if (needsRepair) {
        syncExternalCheckpoint({
          rootDir,
          projectId,
          projectName,
          sourcePath: syncState.sourcePath,
          approved: true,
          strategy: "merge",
        });
      }
    }
  }

  return loadCanonicalState(rootDir);
}

function formatParsedTestSummary(run: ParsedTestRun): string {
  const parts = [`${run.passedTests} passing tests`];
  if (run.assertions !== null) {
    parts.push(`${run.assertions.toLocaleString("en-US")} assertions`);
  }
  if (run.failedTests > 0) {
    parts.push(`${run.failedTests} failed`);
  }
  return `${parts.join(" / ")} (${run.scope === "full_suite" ? "full suite" : "targeted"})`;
}

function writeSyncState(rootDir: string, state: CheckpointSyncState): void {
  writeFileAtomic(
    path.join(rootDir, ".devrelay", "sync-state.json"),
    JSON.stringify(state, null, 2)
  );
}

function dedupe(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}
