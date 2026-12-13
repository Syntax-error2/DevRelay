import fs from "node:fs";
import path from "node:path";

export const DEFAULT_EXCLUSIONS: readonly string[] = [
  ".git",
  "node_modules",
  "vendor",
  "target",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".venv",
  "venv",
  "__pycache__",
  ".gradle",
  ".idea",
  ".vscode",
  ".devrelay",
  ".env",
  ".env.*",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "*.jks",
  "credentials.json",
  "secrets",
  "*.exe",
  "*.dll",
  "*.so",
  "*.dylib",
  "*.zip",
  "*.tar.gz",
  "*.png",
  "*.jpg",
  "*.jpeg",
  "*.gif",
  "*.ico",
  "*.pdf",
  "*.mp4",
  "*.sqlite",
  "*.db",
];

export function isSensitiveFileName(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return (
    lower === ".env" ||
    (lower.startsWith(".env.") && lower !== ".env.example") ||
    lower.endsWith(".pem") ||
    lower.endsWith(".key") ||
    lower.endsWith(".p12") ||
    lower.endsWith(".pfx") ||
    lower.endsWith(".jks") ||
    lower === "credentials.json" ||
    lower === "id_rsa" ||
    lower === "id_ed25519"
  );
}

export function loadGitIgnorePatterns(rootDir: string): string[] {
  const ignoreFile = path.join(rootDir, ".gitignore");
  if (!fs.existsSync(ignoreFile)) {
    return [];
  }
  const raw = fs.readFileSync(ignoreFile, "utf8");
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#") && !line.startsWith("!"))
    .map((line) => line.replace(/^\//, "").replace(/\/$/, ""));
}

export function isExcludedPath(relPath: string, patterns: readonly string[]): boolean {
  const normalized = relPath.replace(/\\/g, "/").toLowerCase();
  const segments = normalized.split("/");
  const fileName = segments[segments.length - 1] ?? "";

  if (isSensitiveFileName(fileName)) {
    return true;
  }

  for (const rawPattern of patterns) {
    const pat = rawPattern.trim().replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();
    if (!pat) continue;

    if (pat.startsWith("*.")) {
      if (fileName.endsWith(pat.slice(1))) return true;
    } else if (pat.endsWith(".*")) {
      const prefix = pat.slice(0, -1);
      if (fileName.startsWith(prefix)) return true;
    } else if (pat.includes("/")) {
      if (normalized === pat || normalized.startsWith(`${pat}/`)) return true;
    } else if (segments.includes(pat) || fileName === pat) {
      return true;
    }
  }

  return false;
}
