import fs from "node:fs";
import path from "node:path";
import type {
  DependencyInfo,
  DiscoveredCommand,
  DocFileInfo,
  StackProfile,
} from "./schemas.js";

const EXT_TO_LANG: Record<string, string> = {
  ".ts": "TypeScript",
  ".tsx": "TypeScript",
  ".mts": "TypeScript",
  ".cts": "TypeScript",
  ".js": "JavaScript",
  ".jsx": "JavaScript",
  ".mjs": "JavaScript",
  ".cjs": "JavaScript",
  ".rs": "Rust",
  ".php": "PHP",
  ".py": "Python",
  ".go": "Go",
  ".java": "Java",
  ".kt": "Kotlin",
  ".kts": "Kotlin",
  ".cs": "C#",
  ".cpp": "C++",
  ".c": "C",
  ".rb": "Ruby",
  ".swift": "Swift",
  ".dart": "Dart",
  ".sql": "SQL",
  ".css": "CSS",
  ".scss": "CSS",
  ".html": "HTML",
};

export function detectLanguageFromPath(relPath: string): string | null {
  const ext = path.extname(relPath).toLowerCase();
  return EXT_TO_LANG[ext] ?? null;
}

export function detectStack(rootDir: string, indexedPaths: string[]): StackProfile {
  const languages = new Set<string>();
  const frameworks = new Set<string>();
  const packageManagers = new Set<string>();
  const dependencies: DependencyInfo[] = [];

  for (const rel of indexedPaths) {
    const lang = detectLanguageFromPath(rel);
    if (lang) languages.add(lang);
  }

  // Node / JS / TS
  const pkgPath = path.join(rootDir, "package.json");
  if (fs.existsSync(pkgPath)) {
    if (fs.existsSync(path.join(rootDir, "pnpm-lock.yaml"))) packageManagers.add("pnpm");
    else if (fs.existsSync(path.join(rootDir, "yarn.lock"))) packageManagers.add("yarn");
    else if (
      fs.existsSync(path.join(rootDir, "bun.lockb")) ||
      fs.existsSync(path.join(rootDir, "bun.lock"))
    ) {
      packageManagers.add("bun");
    } else {
      packageManagers.add("npm");
    }

    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as Record<string, unknown>;
      const collect = (field: string, dev: boolean) => {
        const map = pkg[field];
        if (!map || typeof map !== "object") return;
        for (const [name, ver] of Object.entries(map as Record<string, unknown>)) {
          dependencies.push({
            name,
            version: typeof ver === "string" ? ver : "*",
            source: "package.json",
            dev,
          });
          if (name === "next") frameworks.add("Next.js");
          else if (name === "react-native" || name === "expo") frameworks.add("React Native");
          else if (name === "react") frameworks.add("React");
          else if (name === "vue") frameworks.add("Vue");
          else if (name === "svelte") frameworks.add("Svelte");
          else if (name === "vite") frameworks.add("Vite");
          else if (name === "tailwindcss") frameworks.add("Tailwind CSS");
          else if (name === "@tauri-apps/api" || name === "@tauri-apps/cli") {
            frameworks.add("Tauri");
          } else if (name === "express") frameworks.add("Express");
          else if (name === "@nestjs/core") frameworks.add("NestJS");
          else if (name === "typescript") languages.add("TypeScript");
        }
      };
      collect("dependencies", false);
      collect("devDependencies", true);
    } catch {
      // Ignore malformed JSON
    }
  }

  // PHP / Laravel
  const composerPath = path.join(rootDir, "composer.json");
  if (fs.existsSync(composerPath)) {
    languages.add("PHP");
    packageManagers.add("composer");
    try {
      const composer = JSON.parse(fs.readFileSync(composerPath, "utf8")) as Record<string, unknown>;
      for (const [field, dev] of [
        ["require", false],
        ["require-dev", true],
      ] as const) {
        const map = composer[field];
        if (!map || typeof map !== "object") continue;
        for (const [name, ver] of Object.entries(map as Record<string, unknown>)) {
          if (name === "php" || name.startsWith("ext-")) continue;
          dependencies.push({
            name,
            version: typeof ver === "string" ? ver : "*",
            source: "composer.json",
            dev,
          });
          if (name === "laravel/framework") frameworks.add("Laravel");
          else if (name.startsWith("symfony/")) frameworks.add("Symfony");
          else if (name === "livewire/livewire") frameworks.add("Livewire");
        }
      }
    } catch {
      // Ignore malformed JSON
    }
    if (fs.existsSync(path.join(rootDir, "artisan"))) frameworks.add("Laravel");
  }

  // Rust
  for (const rel of ["Cargo.toml", "src-tauri/Cargo.toml"]) {
    const p = path.join(rootDir, rel);
    if (fs.existsSync(p)) {
      languages.add("Rust");
      packageManagers.add("cargo");
      const raw = fs.readFileSync(p, "utf8");
      if (raw.includes("tauri")) frameworks.add("Tauri");
      if (raw.includes("axum")) frameworks.add("Axum");
      if (raw.includes("actix-web")) frameworks.add("Actix Web");
    }
  }

  // Python
  const pyproject = path.join(rootDir, "pyproject.toml");
  const reqs = path.join(rootDir, "requirements.txt");
  if (fs.existsSync(pyproject) || fs.existsSync(reqs)) {
    languages.add("Python");
    if (fs.existsSync(path.join(rootDir, "uv.lock"))) packageManagers.add("uv");
    else if (fs.existsSync(path.join(rootDir, "poetry.lock"))) packageManagers.add("poetry");
    else packageManagers.add("pip");

    const combined = [
      fs.existsSync(pyproject) ? fs.readFileSync(pyproject, "utf8") : "",
      fs.existsSync(reqs) ? fs.readFileSync(reqs, "utf8") : "",
    ]
      .join("\n")
      .toLowerCase();
    if (combined.includes("fastapi")) frameworks.add("FastAPI");
    if (combined.includes("django")) frameworks.add("Django");
    if (combined.includes("flask")) frameworks.add("Flask");
  }

  // Go
  const goMod = path.join(rootDir, "go.mod");
  if (fs.existsSync(goMod)) {
    languages.add("Go");
    packageManagers.add("go");
    const raw = fs.readFileSync(goMod, "utf8");
    if (raw.includes("github.com/gin-gonic/gin")) frameworks.add("Gin");
    if (raw.includes("github.com/gofiber/fiber")) frameworks.add("Fiber");
    if (raw.includes("github.com/labstack/echo")) frameworks.add("Echo");
  }

  // Java / Kotlin
  const pom = path.join(rootDir, "pom.xml");
  if (fs.existsSync(pom)) {
    languages.add("Java");
    packageManagers.add("maven");
    const raw = fs.readFileSync(pom, "utf8");
    if (raw.includes("spring-boot")) frameworks.add("Spring Boot");
    if (raw.includes("kotlin")) languages.add("Kotlin");
  }
  for (const gradleName of ["build.gradle", "build.gradle.kts"]) {
    const gp = path.join(rootDir, gradleName);
    if (fs.existsSync(gp)) {
      packageManagers.add("gradle");
      languages.add(gradleName.endsWith(".kts") ? "Kotlin" : "Java");
      const raw = fs.readFileSync(gp, "utf8");
      if (raw.includes("org.springframework.boot")) frameworks.add("Spring Boot");
      if (raw.includes("com.android.")) frameworks.add("Android");
      if (raw.includes("kotlin")) languages.add("Kotlin");
    }
  }

  return {
    languages: [...languages].sort(),
    frameworks: [...frameworks].sort(),
    packageManagers: [...packageManagers].sort(),
    dependencies,
  };
}

export function discoverDocs(rootDir: string, indexedPaths: string[]): DocFileInfo[] {
  const docs: DocFileInfo[] = [];
  for (const rel of indexedPaths) {
    const lower = rel.toLowerCase();
    const base = path.basename(lower);
    let kind: string | null = null;
    if (base.startsWith("readme")) kind = "readme";
    else if (base === "agents.md" || base === "gemini.md" || base === "claude.md") {
      kind = "agent-instructions";
    } else if (lower.startsWith(".devrelay/") && lower.endsWith(".md")) {
      kind = "devrelay-memory";
    } else if (
      base.includes("architecture") ||
      base.includes("contributing") ||
      base.includes("changelog") ||
      base.includes("roadmap")
    ) {
      kind = "project-doc";
    } else if (
      (lower.startsWith("docs/") || lower.startsWith("doc/")) &&
      (lower.endsWith(".md") || lower.endsWith(".mdx") || lower.endsWith(".rst"))
    ) {
      kind = "docs";
    }

    if (kind) {
      const title = extractMarkdownTitle(path.join(rootDir, rel)) ?? rel;
      docs.push({ path: rel, kind, title });
    }
  }
  return docs.sort((a, b) => a.path.localeCompare(b.path));
}

export function discoverCommands(rootDir: string): DiscoveredCommand[] {
  const cmds: DiscoveredCommand[] = [];

  const pkgPath = path.join(rootDir, "package.json");
  if (fs.existsSync(pkgPath)) {
    const runner = fs.existsSync(path.join(rootDir, "pnpm-lock.yaml"))
      ? "pnpm"
      : fs.existsSync(path.join(rootDir, "yarn.lock"))
        ? "yarn"
        : "npm run";
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
        scripts?: Record<string, string>;
      };
      for (const name of Object.keys(pkg.scripts ?? {})) {
        const lower = name.toLowerCase();
        const kind = lower.includes("test")
          ? "test"
          : lower.includes("build")
            ? "build"
            : lower.includes("lint")
              ? "lint"
              : lower.includes("typecheck") || lower.includes("tsc")
                ? "typecheck"
                : lower === "dev" || lower === "start"
                  ? "dev"
                  : null;
        if (kind) {
          cmds.push({
            name,
            command: runner === "npm run" && name === "test" ? "npm test" : `${runner} ${name}`,
            kind,
            source: "package.json",
          });
        }
      }
    } catch {
      // Ignore malformed JSON
    }
  }

  if (fs.existsSync(path.join(rootDir, "artisan"))) {
    cmds.push({
      name: "artisan test",
      command: "php artisan test",
      kind: "test",
      source: "artisan",
    });
  }
  if (fs.existsSync(path.join(rootDir, "Cargo.toml"))) {
    cmds.push(
      { name: "cargo test", command: "cargo test", kind: "test", source: "Cargo.toml" },
      { name: "cargo build", command: "cargo build", kind: "build", source: "Cargo.toml" }
    );
  }
  if (fs.existsSync(path.join(rootDir, "go.mod"))) {
    cmds.push(
      { name: "go test", command: "go test ./...", kind: "test", source: "go.mod" },
      { name: "go build", command: "go build ./...", kind: "build", source: "go.mod" }
    );
  }
  if (
    fs.existsSync(path.join(rootDir, "pyproject.toml")) ||
    fs.existsSync(path.join(rootDir, "pytest.ini"))
  ) {
    cmds.push({ name: "pytest", command: "pytest", kind: "test", source: "python" });
  }
  if (
    fs.existsSync(path.join(rootDir, "build.gradle")) ||
    fs.existsSync(path.join(rootDir, "build.gradle.kts"))
  ) {
    cmds.push(
      { name: "gradle test", command: "./gradlew test", kind: "test", source: "gradle" },
      { name: "gradle build", command: "./gradlew build", kind: "build", source: "gradle" }
    );
  }

  return cmds;
}

function extractMarkdownTitle(filePath: string): string | null {
  try {
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/).slice(0, 20);
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith("# ")) {
        const title = trimmed.slice(2).trim();
        if (title) return title;
      }
    }
  } catch {
    // Ignore read errors
  }
  return null;
}
