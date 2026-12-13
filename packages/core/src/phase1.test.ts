import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DevRelayStore } from "./storage.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Phase 1 — Foundation & Project Intelligence", () => {
  it("registers unrelated repositories, detects stacks, Git changes, exclusions, incremental hashes, persistence, and isolation", () => {
    const root = makeTempDir("devrelay-p1-");
    const dbPath = path.join(root, "devrelay.db");

    // 1. Laravel + PHP + Git repository
    const laravelDir = path.join(root, "billing-laravel");
    fs.mkdirSync(path.join(laravelDir, "app"), { recursive: true });
    fs.writeFileSync(
      path.join(laravelDir, "composer.json"),
      JSON.stringify({
        require: { php: "^8.3", "laravel/framework": "^11.0" },
        "require-dev": { "pestphp/pest": "^3.0" },
      })
    );
    fs.writeFileSync(path.join(laravelDir, "artisan"), "#!/usr/bin/env php\n");
    fs.writeFileSync(path.join(laravelDir, "app/Invoice.php"), "<?php class Invoice {}");
    fs.writeFileSync(path.join(laravelDir, "README.md"), "# Billing API\n");
    fs.writeFileSync(path.join(laravelDir, ".env"), "APP_KEY=secret_do_not_index\n");
    fs.writeFileSync(path.join(laravelDir, ".gitignore"), "storage/\n*.log\n");
    fs.writeFileSync(path.join(laravelDir, "debug.log"), "ignored log");

    execFileSync("git", ["init", "-b", "main"], { cwd: laravelDir, windowsHide: true });
    execFileSync("git", ["config", "user.email", "dev@devrelay.local"], {
      cwd: laravelDir,
      windowsHide: true,
    });
    execFileSync("git", ["config", "user.name", "DevRelay"], {
      cwd: laravelDir,
      windowsHide: true,
    });
    execFileSync("git", ["add", "composer.json", "artisan", "README.md", ".gitignore"], {
      cwd: laravelDir,
      windowsHide: true,
    });
    execFileSync("git", ["commit", "-m", "Initial billing commit"], {
      cwd: laravelDir,
      windowsHide: true,
    });

    // 2. Python + FastAPI repository
    const pyDir = path.join(root, "ml-service");
    fs.mkdirSync(path.join(pyDir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(pyDir, "pyproject.toml"),
      '[project]\nname = "ml-service"\ndependencies = ["fastapi>=0.115", "pytest"]\n'
    );
    fs.writeFileSync(path.join(pyDir, "src/main.py"), "from fastapi import FastAPI\napp = FastAPI()\n");

    // 3. Go + Kotlin/Gradle check via Go repo
    const goDir = path.join(root, "edge-router");
    fs.mkdirSync(goDir, { recursive: true });
    fs.writeFileSync(
      path.join(goDir, "go.mod"),
      "module example.com/edge\nrequire github.com/gin-gonic/gin v1.10.0\n"
    );
    fs.writeFileSync(path.join(goDir, "main.go"), "package main\nfunc main() {}\n");

    const store = new DevRelayStore(dbPath);
    let pLaravelId = "";
    let pPythonId = "";
    try {
      const pLaravel = store.registerProject(laravelDir);
      const pPython = store.registerProject(pyDir);
      const pGo = store.registerProject(goDir);
      pLaravelId = pLaravel.id;
      pPythonId = pPython.id;

      // Stack detection
      expect(pLaravel.stack.languages).toContain("PHP");
      expect(pLaravel.stack.frameworks).toContain("Laravel");
      expect(pLaravel.commands.some((c) => c.command === "php artisan test")).toBe(true);
      expect(pLaravel.docs.some((d) => d.path === "README.md")).toBe(true);
      expect(pLaravel.memoryInitialized).toBe(true);

      expect(pPython.stack.languages).toContain("Python");
      expect(pPython.stack.frameworks).toContain("FastAPI");
      expect(pPython.commands.some((c) => c.command === "pytest")).toBe(true);

      expect(pGo.stack.languages).toContain("Go");
      expect(pGo.stack.frameworks).toContain("Gin");
      expect(pGo.commands.some((c) => c.command === "go test ./...")).toBe(true);

      // Git detection
      expect(pLaravel.git.isGitRepo).toBe(true);
      expect(pLaravel.git.branch).toBe("main");
      expect(pLaravel.git.isDirty).toBe(true);
      expect(pLaravel.git.untrackedFiles).toContain("app/Invoice.php");

      // Secret & .gitignore exclusions
      const laravelHashes = store.getFileHashes(pLaravel.id);
      expect(laravelHashes.has(".env")).toBe(false);
      expect(laravelHashes.has("debug.log")).toBe(false);
      expect(laravelHashes.has("app/Invoice.php")).toBe(true);

      // Incremental rescan without changes -> 0 files re-hashed
      const rescan1 = store.scanProject(pLaravel.id);
      expect(rescan1.indexStats.hashedFiles).toBe(0);
      expect(rescan1.indexStats.unchangedFiles).toBeGreaterThanOrEqual(4);

      // Modify one file (bump mtime) -> exactly 1 file re-hashed
      const invoicePath = path.join(laravelDir, "app/Invoice.php");
      fs.writeFileSync(invoicePath, "<?php class Invoice { public float $total = 0; }");
      const futureTime = new Date(Date.now() + 5000);
      fs.utimesSync(invoicePath, futureTime, futureTime);

      const rescan2 = store.scanProject(pLaravel.id);
      expect(rescan2.indexStats.hashedFiles).toBe(1);
      expect(rescan2.indexStats.unchangedFiles).toBeGreaterThanOrEqual(3);

      // Standardized .devrelay/ structure exists
      expect(fs.existsSync(path.join(laravelDir, ".devrelay/project.json"))).toBe(true);
      expect(fs.existsSync(path.join(laravelDir, ".devrelay/state.json"))).toBe(true);
      expect(fs.existsSync(path.join(laravelDir, ".devrelay/checkpoint.md"))).toBe(true);
      expect(fs.existsSync(path.join(laravelDir, ".devrelay/verification.json"))).toBe(true);
    } finally {
      store.close();
    }

    // Simulate app restart -> reopen SQLite DB and verify persistence + strict project isolation
    const reopened = new DevRelayStore(dbPath);
    try {
      const persisted = reopened.listProjects();
      expect(persisted).toHaveLength(3);

      const hashesL = reopened.getFileHashes(pLaravelId);
      const hashesP = reopened.getFileHashes(pPythonId);
      expect(hashesL.has("app/Invoice.php")).toBe(true);
      expect(hashesL.has("src/main.py")).toBe(false);
      expect(hashesP.has("src/main.py")).toBe(true);
      expect(hashesP.has("app/Invoice.php")).toBe(false);
    } finally {
      reopened.close();
    }
  });
});
