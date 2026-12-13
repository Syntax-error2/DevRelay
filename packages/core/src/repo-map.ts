import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./context-engine.js";
import { DEFAULT_EXCLUSIONS, isExcludedPath } from "./exclusions.js";

export interface ExtractedSymbol {
  name: string;
  kind: "function" | "class" | "interface" | "type" | "struct" | "route";
  line: number;
}

export interface FileSymbolEntry {
  relativePath: string;
  symbols: ExtractedSymbol[];
}

export interface RepoSymbolMap {
  generatedAt: string;
  totalFilesScanned: number;
  entries: FileSymbolEntry[];
  compactMarkdown: string;
}

const CODE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".rs",
  ".php",
  ".py",
  ".go",
  ".java",
  ".kt",
]);

export function extractSymbolsFromSource(relativePath: string, content: string): ExtractedSymbol[] {
  const ext = path.extname(relativePath).toLowerCase();
  const lines = content.split(/\r?\n/);
  const symbols: ExtractedSymbol[] = [];
  const seen = new Set<string>();

  const push = (name: string, kind: ExtractedSymbol["kind"], line: number) => {
    const key = `${kind}:${name}`;
    if (!seen.has(key) && name.length >= 2) {
      seen.add(key);
      symbols.push({ name, kind, line });
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith("//") || line.startsWith("#") || line.startsWith("*")) continue;
    const lineNo = i + 1;

    if (ext === ".ts" || ext === ".tsx" || ext === ".js" || ext === ".jsx") {
      let m = line.match(/^export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z0-9_]+)/);
      if (m) push(m[1], "function", lineNo);
      m = line.match(/^export\s+(?:default\s+)?class\s+([A-Za-z0-9_]+)/);
      if (m) push(m[1], "class", lineNo);
      m = line.match(/^export\s+interface\s+([A-Za-z0-9_]+)/);
      if (m) push(m[1], "interface", lineNo);
      m = line.match(/^export\s+type\s+([A-Za-z0-9_]+)/);
      if (m) push(m[1], "type", lineNo);
    } else if (ext === ".rs") {
      let m = line.match(/^pub\s+(?:async\s+)?fn\s+([A-Za-z0-9_]+)/);
      if (m) push(m[1], "function", lineNo);
      m = line.match(/^pub\s+(?:struct|enum)\s+([A-Za-z0-9_]+)/);
      if (m) push(m[1], "struct", lineNo);
    } else if (ext === ".php") {
      let m = line.match(/^(?:final\s+|abstract\s+)?class\s+([A-Za-z0-9_]+)/);
      if (m) push(m[1], "class", lineNo);
      m = line.match(/^public\s+(?:static\s+)?function\s+([A-Za-z0-9_]+)/);
      if (m && !m[1].startsWith("__")) push(m[1], "function", lineNo);
      m = line.match(/^Route::(?:get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/i);
      if (m) push(m[1], "route", lineNo);
    } else if (ext === ".py") {
      let m = line.match(/^class\s+([A-Za-z0-9_]+)/);
      if (m) push(m[1], "class", lineNo);
      m = line.match(/^(?:async\s+)?def\s+([A-Za-z0-9_]+)/);
      if (m && !m[1].startsWith("_")) push(m[1], "function", lineNo);
    } else if (ext === ".go") {
      let m = line.match(/^func\s+(?:\([^)]+\)\s+)?([A-Z][A-Za-z0-9_]*)/);
      if (m) push(m[1], "function", lineNo);
      m = line.match(/^type\s+([A-Z][A-Za-z0-9_]*)\s+(?:struct|interface)/);
      if (m) push(m[1], "struct", lineNo);
    }
  }

  return symbols.slice(0, 12);
}

/**
 * Generates a deterministic, compact Symbol-Aware Repo Map (cached in `.devrelay/cache/repo-map.json`)
 * so AI agents can jump directly to exported symbols without grepping the entire repository.
 */
export function buildRepoSymbolMap(
  rootDir: string,
  candidateFiles?: string[],
  maxFiles = 20
): RepoSymbolMap {
  const exclusions = [...DEFAULT_EXCLUSIONS, ".devrelay"];
  const files: string[] = [];

  if (candidateFiles && candidateFiles.length > 0) {
    for (const rel of candidateFiles) {
      if (CODE_EXTENSIONS.has(path.extname(rel).toLowerCase()) && !isExcludedPath(rel, exclusions)) {
        files.push(rel);
      }
    }
  } else {
    const walk = (dir: string, depth: number) => {
      if (depth > 5 || files.length >= 120) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        const rel = path.relative(rootDir, full).replace(/\\/g, "/");
        if (isExcludedPath(rel, exclusions)) continue;
        if (e.isDirectory()) walk(full, depth + 1);
        else if (e.isFile() && CODE_EXTENSIONS.has(path.extname(e.name).toLowerCase())) {
          files.push(rel);
        }
      }
    };
    walk(rootDir, 0);
  }

  const entries: FileSymbolEntry[] = [];
  for (const rel of files.slice(0, 120)) {
    const full = path.join(rootDir, rel);
    try {
      const stat = fs.statSync(full);
      if (stat.size > 256_000) continue;
      const content = fs.readFileSync(full, "utf8");
      const symbols = extractSymbolsFromSource(rel, content);
      if (symbols.length > 0) {
        entries.push({ relativePath: rel, symbols });
      }
    } catch {
      continue;
    }
    if (entries.length >= maxFiles) break;
  }

  const compactLines = entries.map(
    (e) => `- ${e.relativePath}: ${e.symbols.map((s) => `${s.name}:${s.line}`).join(", ")}`
  );

  const map: RepoSymbolMap = {
    generatedAt: new Date().toISOString(),
    totalFilesScanned: files.length,
    entries,
    compactMarkdown: compactLines.join("\n"),
  };

  try {
    writeFileAtomic(
      path.join(rootDir, ".devrelay", "cache", "repo-map.json"),
      JSON.stringify(map, null, 2)
    );
  } catch {
    // Cache write is best-effort
  }

  return map;
}
