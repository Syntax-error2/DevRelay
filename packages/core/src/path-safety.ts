import fs from "node:fs";
import path from "node:path";

export interface PathSafetyResult {
  safe: boolean;
  resolvedPath: string;
  isSymlinkOrJunction: boolean;
  reason: string;
}

const PROTECTED_WINDOWS_PREFIXES = [
  "c:/windows",
  "c:/program files",
  "c:/program files (x86)",
  "c:/programdata",
  "c:/recovery",
  "c:/$recycle.bin",
  "c:/system volume information",
];

const PROTECTED_UNIX_EXACT = new Set([
  "/",
  "/etc",
  "/usr",
  "/bin",
  "/sbin",
  "/var",
  "/lib",
  "/system",
  "/library",
  "/applications",
]);

const PROTECTED_DIR_NAMES = new Set([
  "node_modules",
  "vendor",
  "target",
  ".git",
  ".venv",
  "venv",
  "__pycache__",
  "system32",
  "syswow64",
]);

/**
 * Validates that a selected folder is a safe software project directory.
 * Blocks drive roots, OS system directories, Program Files, and dependency folders.
 */
export function validateProjectDirectory(inputPath: string): PathSafetyResult {
  const trimmed = inputPath.trim();
  if (!trimmed) {
    return {
      safe: false,
      resolvedPath: "",
      isSymlinkOrJunction: false,
      reason: "Project path cannot be empty.",
    };
  }

  const abs = path.resolve(trimmed);
  if (!fs.existsSync(abs)) {
    return {
      safe: false,
      resolvedPath: abs.replace(/\\/g, "/"),
      isSymlinkOrJunction: false,
      reason: `Directory does not exist: ${trimmed}`,
    };
  }

  let lstat: fs.Stats;
  let realPath = abs;
  let isSymlinkOrJunction = false;
  try {
    lstat = fs.lstatSync(abs);
    if (lstat.isSymbolicLink()) {
      isSymlinkOrJunction = true;
    }
    realPath = fs.realpathSync(abs);
    if (realPath.toLowerCase() !== abs.toLowerCase()) {
      isSymlinkOrJunction = true;
    }
    const stat = fs.statSync(realPath);
    if (!stat.isDirectory()) {
      return {
        safe: false,
        resolvedPath: realPath.replace(/\\/g, "/"),
        isSymlinkOrJunction,
        reason: "Selected path is not a directory.",
      };
    }
  } catch (err) {
    return {
      safe: false,
      resolvedPath: abs.replace(/\\/g, "/"),
      isSymlinkOrJunction,
      reason: `Unable to inspect directory: ${String(err)}`,
    };
  }

  const norm = realPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const lower = norm.toLowerCase();

  // Block drive roots (e.g. "C:", "D:", "/")
  if (/^[a-z]:$/i.test(lower) || lower === "" || lower === "/") {
    return {
      safe: false,
      resolvedPath: norm,
      isSymlinkOrJunction,
      reason: "Cannot register an entire drive root as a project workspace.",
    };
  }

  // Block protected Windows OS & Program Files locations
  for (const prefix of PROTECTED_WINDOWS_PREFIXES) {
    if (lower === prefix || lower.startsWith(`${prefix}/`)) {
      return {
        safe: false,
        resolvedPath: norm,
        isSymlinkOrJunction,
        reason: `Protected system directory cannot be registered: ${realPath}`,
      };
    }
  }

  // Block protected Unix root locations
  if (PROTECTED_UNIX_EXACT.has(lower)) {
    return {
      safe: false,
      resolvedPath: norm,
      isSymlinkOrJunction,
      reason: `Protected system directory cannot be registered: ${realPath}`,
    };
  }

  // Block dependency or internal directories
  const baseName = path.basename(lower);
  if (PROTECTED_DIR_NAMES.has(baseName)) {
    return {
      safe: false,
      resolvedPath: norm,
      isSymlinkOrJunction,
      reason: `Dependency or internal directory "${baseName}" cannot be registered as a project root.`,
    };
  }

  return {
    safe: true,
    resolvedPath: norm,
    isSymlinkOrJunction,
    reason: "Valid project directory.",
  };
}
