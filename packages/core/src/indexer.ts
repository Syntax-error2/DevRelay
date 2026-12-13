import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { detectLanguageFromPath } from "./detector.js";
import { isExcludedPath, loadGitIgnorePatterns } from "./exclusions.js";
import type { GlobalSettings, IndexedFileRecord, IndexStats, ProjectRecord } from "./schemas.js";

export interface IncrementalIndexResult {
  stats: IndexStats;
  indexedPaths: string[];
  upserts: IndexedFileRecord[];
  removals: string[];
}

export function scanIncremental(
  rootDir: string,
  existing: Map<string, IndexedFileRecord>,
  projectExclusions: string[],
  settings: GlobalSettings
): IncrementalIndexResult {
  const started = Date.now();
  const gitIgnorePatterns = loadGitIgnorePatterns(rootDir);
  const combinedExclusions = [
    ...new Set([...settings.defaultExclusions, ...gitIgnorePatterns, ...projectExclusions]),
  ];

  const seenPaths = new Set<string>();
  const indexedPaths: string[] = [];
  const upserts: IndexedFileRecord[] = [];
  let unchangedFiles = 0;
  let hashedFiles = 0;
  let excludedCount = 0;
  let totalBytes = 0;
  const now = new Date().toISOString();

  function walk(dir: string) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const rel = path.relative(rootDir, fullPath).replace(/\\/g, "/");

      if (isExcludedPath(rel, combinedExclusions)) {
        excludedCount += 1;
        continue;
      }

      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;

      let stat: fs.Stats;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }

      if (stat.size > settings.maxFileSizeBytes) {
        excludedCount += 1;
        continue;
      }

      const mtimeMs = Math.trunc(stat.mtimeMs);
      const prev = existing.get(rel);

      if (prev && prev.sizeBytes === stat.size && prev.mtimeMs === mtimeMs) {
        seenPaths.add(rel);
        indexedPaths.push(rel);
        totalBytes += stat.size;
        unchangedFiles += 1;
        continue;
      }

      let buf: Buffer;
      try {
        buf = fs.readFileSync(fullPath);
      } catch {
        continue;
      }

      // Skip binary files containing NUL byte in first 4KB
      const probe = buf.subarray(0, Math.min(buf.length, 4096));
      if (probe.includes(0)) {
        excludedCount += 1;
        continue;
      }

      const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
      seenPaths.add(rel);
      indexedPaths.push(rel);
      totalBytes += stat.size;
      hashedFiles += 1;

      upserts.push({
        relativePath: rel,
        sha256,
        sizeBytes: stat.size,
        mtimeMs,
        language: detectLanguageFromPath(rel),
        updatedAt: now,
      });
    }
  }

  walk(rootDir);

  const removals: string[] = [];
  for (const rel of existing.keys()) {
    if (!seenPaths.has(rel)) removals.push(rel);
  }

  return {
    stats: {
      totalFiles: indexedPaths.length,
      hashedFiles,
      unchangedFiles,
      removedFiles: removals.length,
      excludedCount,
      totalBytes,
      durationMs: Date.now() - started,
    },
    indexedPaths,
    upserts,
    removals,
  };
}

export function hasStandardizedMemory(rootDir: string): boolean {
  const base = path.join(rootDir, ".devrelay");
  return (
    fs.existsSync(path.join(base, "project.json")) &&
    fs.existsSync(path.join(base, "state.json")) &&
    fs.existsSync(path.join(base, "checkpoint.md"))
  );
}

export function initializeProjectMemory(project: ProjectRecord): void {
  const base = path.join(project.rootPath, ".devrelay");
  fs.mkdirSync(path.join(base, "history"), { recursive: true });
  fs.mkdirSync(path.join(base, "handoffs"), { recursive: true });
  fs.mkdirSync(path.join(base, "cache"), { recursive: true });

  const now = new Date().toISOString();

  writeIfMissing(
    path.join(base, "project.json"),
    JSON.stringify(
      {
        schemaVersion: "1.0.0",
        id: project.id,
        name: project.name,
        rootPath: project.rootPath,
        createdAt: project.createdAt,
        updatedAt: now,
        stack: project.stack,
        exclusions: project.exclusions,
      },
      null,
      2
    )
  );

  writeIfMissing(
    path.join(base, "state.json"),
    JSON.stringify(
      {
        schemaVersion: "1.0.0",
        activePhase: 1,
        phaseName: "Active Development",
        status: "ready",
        activeAgent: null,
        updatedAt: now,
        completedTasks: [],
        unfinishedTasks: [],
        blockers: [],
        nextAction: "Define initial development goal.",
      },
      null,
      2
    )
  );

  writeIfMissing(
    path.join(base, "goals.md"),
    `# Active Goals — ${project.name}\n\n- Define primary objective and acceptance criteria.\n`
  );
  writeIfMissing(
    path.join(base, "roadmap.md"),
    `# Roadmap — ${project.name}\n\n1. Initial setup & verification.\n`
  );
  writeIfMissing(
    path.join(base, "checkpoint.md"),
    `# Checkpoint — ${project.name}\n\n- **Updated**: ${now}\n- **Branch**: ${project.git.branch ?? "none"}\n- **Next Action**: Review discovered stack and define first goal.\n`
  );
  writeIfMissing(
    path.join(base, "decisions.md"),
    `# Architecture Decisions — ${project.name}\n\nRecord key technical decisions here.\n`
  );
  writeIfMissing(
    path.join(base, "constraints.md"),
    `# Safety & Project Constraints\n\n- Protect secrets, credentials, and production data.\n- Never discard uncommitted user changes without approval.\n`
  );
  writeIfMissing(
    path.join(base, "verification.json"),
    JSON.stringify({ schemaVersion: "1.0.0", updatedAt: now, runs: [] }, null, 2)
  );
}

function writeIfMissing(filePath: string, content: string): void {
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, content, "utf8");
  }
}
