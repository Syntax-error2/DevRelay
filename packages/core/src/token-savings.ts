import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./context-engine.js";
import { redactSecrets } from "./safety-engine.js";

export interface TokenSavingsEntry {
  timestamp: string;
  mode: string;
  rawEstimatedTokens: number;
  optimizedEstimatedTokens: number;
  savedEstimatedTokens: number;
  reductionPercent: number;
  source: "cli" | "mcp" | "desktop";
}

export interface TokenSavingsSummary {
  totalGenerations: number;
  cumulativeRawEstimatedTokens: number;
  cumulativeOptimizedEstimatedTokens: number;
  cumulativeSavedEstimatedTokens: number;
  averageReductionPercent: number;
  recent: TokenSavingsEntry[];
}

export interface SecretAuditFinding {
  category: string;
  count: number;
}

export interface SecretAuditReport {
  clean: boolean;
  totalRedactions: number;
  findings: SecretAuditFinding[];
  redactedPreview: string;
}

export function recordTokenSavings(rootDir: string, entry: Omit<TokenSavingsEntry, "timestamp" | "savedEstimatedTokens">): void {
  try {
    const ledgerPath = path.join(rootDir, ".devrelay", "history", "token-savings.json");
    const existing = loadTokenSavingsSummary(rootDir);
    const saved = Math.max(0, entry.rawEstimatedTokens - entry.optimizedEstimatedTokens);
    const nextEntry: TokenSavingsEntry = {
      timestamp: new Date().toISOString(),
      ...entry,
      savedEstimatedTokens: saved,
    };

    const recent = [nextEntry, ...existing.recent].slice(0, 100);
    const totalGenerations = existing.totalGenerations + 1;
    const cumulativeRawEstimatedTokens = existing.cumulativeRawEstimatedTokens + entry.rawEstimatedTokens;
    const cumulativeOptimizedEstimatedTokens =
      existing.cumulativeOptimizedEstimatedTokens + entry.optimizedEstimatedTokens;
    const cumulativeSavedEstimatedTokens =
      existing.cumulativeSavedEstimatedTokens + saved;
    const averageReductionPercent =
      cumulativeRawEstimatedTokens > 0
        ? Math.round((cumulativeSavedEstimatedTokens / cumulativeRawEstimatedTokens) * 100)
        : 0;

    writeFileAtomic(
      ledgerPath,
      JSON.stringify(
        {
          totalGenerations,
          cumulativeRawEstimatedTokens,
          cumulativeOptimizedEstimatedTokens,
          cumulativeSavedEstimatedTokens,
          averageReductionPercent,
          recent,
        },
        null,
        2
      )
    );
  } catch {
    // Non-fatal
  }
}

export function loadTokenSavingsSummary(rootDir: string): TokenSavingsSummary {
  const ledgerPath = path.join(rootDir, ".devrelay", "history", "token-savings.json");
  if (!fs.existsSync(ledgerPath)) {
    return {
      totalGenerations: 0,
      cumulativeRawEstimatedTokens: 0,
      cumulativeOptimizedEstimatedTokens: 0,
      cumulativeSavedEstimatedTokens: 0,
      averageReductionPercent: 0,
      recent: [],
    };
  }
  try {
    return JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as TokenSavingsSummary;
  } catch {
    return {
      totalGenerations: 0,
      cumulativeRawEstimatedTokens: 0,
      cumulativeOptimizedEstimatedTokens: 0,
      cumulativeSavedEstimatedTokens: 0,
      averageReductionPercent: 0,
      recent: [],
    };
  }
}

/**
 * Pre-Handoff Secret Audit: runs built-in secret redaction PLUS any custom per-project
 * regex patterns, returning exact counts by category and the scrubbed preview.
 */
export function auditContextForSecrets(
  input: string,
  customRegexPatterns: string[] = []
): SecretAuditReport {
  const base = redactSecrets(input);
  let text = base.text;
  let customHits = 0;

  for (const rawPattern of customRegexPatterns) {
    const trimmed = rawPattern.trim();
    if (!trimmed) continue;
    try {
      const re = new RegExp(trimmed, "g");
      text = text.replace(re, () => {
        customHits += 1;
        return "[REDACTED:CUSTOM_RULE]";
      });
    } catch {
      // Skip invalid user regex safely
    }
  }

  const categoryCounts = new Map<string, number>();
  const tagRegex = /\[REDACTED:([A-Z0-9_]+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = tagRegex.exec(text)) !== null) {
    categoryCounts.set(m[1], (categoryCounts.get(m[1]) ?? 0) + 1);
  }

  const findings: SecretAuditFinding[] = [...categoryCounts.entries()].map(([category, count]) => ({
    category,
    count,
  }));
  const totalRedactions = base.redactions + customHits;

  return {
    clean: totalRedactions === 0,
    totalRedactions,
    findings,
    redactedPreview: text,
  };
}
