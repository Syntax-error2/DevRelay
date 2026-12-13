import fs from "node:fs";
import path from "node:path";
import { type PersistentContext, PersistentContextSchema } from "./context-engine.js";

export interface TargetedTestSuggestion {
  changedFile: string;
  testFiles: string[];
  suggestedCommand: string;
}

export interface CheckpointDiffResult {
  fromVersion: number;
  toVersion: number;
  goalChanged: boolean;
  nextActionChanged: boolean;
  addedCompletedTasks: string[];
  addedUnfinishedTasks: string[];
  resolvedUnfinishedTasks: string[];
  addedDecisions: string[];
  addedBlockers: string[];
  resolvedBlockers: string[];
  verificationDelta: string[];
}

/**
 * Maps changed source files to likely targeted test files so agents run fast targeted
 * checks before full regression suites.
 */
export function suggestTargetedTests(
  rootDir: string,
  changedFiles: string[],
  indexedFiles: string[]
): TargetedTestSuggestion[] {
  const suggestions: TargetedTestSuggestion[] = [];
  const testPool = indexedFiles.filter((f) =>
    /(?:\.test\.|\.spec\.|_test\.|Test\.php$|test_[^/]+\.py$)/i.test(f)
  );

  for (const changed of changedFiles) {
    if (/(?:\.test\.|\.spec\.|_test\.|Test\.php$)/i.test(changed)) {
      suggestions.push({
        changedFile: changed,
        testFiles: [changed],
        suggestedCommand: buildTargetedCommand(rootDir, [changed]),
      });
      continue;
    }

    const base = path.basename(changed, path.extname(changed)).toLowerCase();
    const matches = testPool.filter((tf) => path.basename(tf).toLowerCase().includes(base));
    if (matches.length > 0) {
      suggestions.push({
        changedFile: changed,
        testFiles: matches.slice(0, 4),
        suggestedCommand: buildTargetedCommand(rootDir, matches.slice(0, 4)),
      });
    }
  }

  return suggestions;
}

function buildTargetedCommand(rootDir: string, testFiles: string[]): string {
  const first = testFiles[0] ?? "";
  if (first.endsWith(".php")) {
    return fs.existsSync(path.join(rootDir, "artisan"))
      ? `php artisan test ${testFiles.join(" ")}`
      : `./vendor/bin/phpunit ${testFiles.join(" ")}`;
  }
  if (first.endsWith(".py")) return `pytest ${testFiles.join(" ")}`;
  if (first.endsWith(".go")) return `go test ./${path.dirname(first)}`;
  if (first.endsWith(".rs")) return `cargo test`;
  return `npx vitest run ${testFiles.join(" ")}`;
}

/**
 * Computes a clean structured diff between two versioned checkpoints.
 */
export function diffCheckpoints(older: PersistentContext, newer: PersistentContext): CheckpointDiffResult {
  const diffAdded = (a: string[], b: string[]) => {
    const setA = new Set(a.map((x) => x.toLowerCase()));
    return b.filter((x) => !setA.has(x.toLowerCase()));
  };

  return {
    fromVersion: older.version,
    toVersion: newer.version,
    goalChanged: older.currentGoal !== newer.currentGoal,
    nextActionChanged: older.exactNextAction !== newer.exactNextAction,
    addedCompletedTasks: diffAdded(older.completedTasks, newer.completedTasks),
    addedUnfinishedTasks: diffAdded(older.unfinishedTasks, newer.unfinishedTasks),
    resolvedUnfinishedTasks: diffAdded(newer.unfinishedTasks, older.unfinishedTasks),
    addedDecisions: diffAdded(older.architectureDecisions, newer.architectureDecisions),
    addedBlockers: diffAdded(older.knownBlockers, newer.knownBlockers),
    resolvedBlockers: diffAdded(newer.knownBlockers, older.knownBlockers),
    verificationDelta: newer.verificationResults
      .slice(older.verificationResults.length)
      .map((v) => `${v.command}: ${v.status.toUpperCase()} (${v.summary})`),
  };
}

export function loadCheckpointVersion(rootDir: string, version: number): PersistentContext | null {
  const histDir = path.join(rootDir, ".devrelay", "history");
  if (!fs.existsSync(histDir)) return null;
  const prefix = `checkpoint-v${String(version).padStart(4, "0")}-`;
  const match = fs
    .readdirSync(histDir)
    .find((f) => f.startsWith(prefix) && f.endsWith(".json"));
  if (!match) return null;
  try {
    return PersistentContextSchema.parse(
      JSON.parse(fs.readFileSync(path.join(histDir, match), "utf8"))
    );
  } catch {
    return null;
  }
}
