use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

use crate::models::{DependencyInfo, DiscoveredCommand, DocFileInfo, StackProfile};

pub fn detect_stack(root: &Path, indexed_paths: &[String]) -> StackProfile {
    let mut languages = BTreeSet::new();
    let mut frameworks = BTreeSet::new();
    let mut package_managers = BTreeSet::new();
    let mut dependencies = Vec::new();

    // 1. Extension-based language detection from indexed files
    for rel in indexed_paths {
        if let Some(lang) = detect_language_from_path(rel) {
            languages.insert(lang.to_string());
        }
    }

    // 2. Node.js / JS / TS ecosystem (package.json)
    let pkg_path = root.join("package.json");
    if pkg_path.is_file() {
        if let Ok(raw) = fs::read_to_string(&pkg_path) {
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(&raw) {
                if root.join("pnpm-lock.yaml").is_file() {
                    package_managers.insert("pnpm".to_string());
                } else if root.join("yarn.lock").is_file() {
                    package_managers.insert("yarn".to_string());
                } else if root.join("bun.lockb").is_file() || root.join("bun.lock").is_file() {
                    package_managers.insert("bun".to_string());
                } else {
                    package_managers.insert("npm".to_string());
                }

                let mut collect_deps = |field: &str, is_dev: bool| {
                    if let Some(obj) = json.get(field).and_then(|v| v.as_object()) {
                        for (name, ver) in obj {
                            let version = ver.as_str().unwrap_or("*").to_string();
                            dependencies.push(DependencyInfo {
                                name: name.clone(),
                                version,
                                source: "package.json".to_string(),
                                dev: is_dev,
                            });

                            match name.as_str() {
                                "next" => {
                                    frameworks.insert("Next.js".to_string());
                                }
                                "react-native" | "expo" => {
                                    frameworks.insert("React Native".to_string());
                                }
                                "react" => {
                                    frameworks.insert("React".to_string());
                                }
                                "vue" => {
                                    frameworks.insert("Vue".to_string());
                                }
                                "svelte" => {
                                    frameworks.insert("Svelte".to_string());
                                }
                                "vite" => {
                                    frameworks.insert("Vite".to_string());
                                }
                                "tailwindcss" => {
                                    frameworks.insert("Tailwind CSS".to_string());
                                }
                                "@tauri-apps/api" | "@tauri-apps/cli" => {
                                    frameworks.insert("Tauri".to_string());
                                }
                                "express" => {
                                    frameworks.insert("Express".to_string());
                                }
                                "nestjs" | "@nestjs/core" => {
                                    frameworks.insert("NestJS".to_string());
                                }
                                "typescript" => {
                                    languages.insert("TypeScript".to_string());
                                }
                                _ => {}
                            }
                        }
                    }
                };

                collect_deps("dependencies", false);
                collect_deps("devDependencies", true);
            }
        }
    }

    // 3. PHP / Laravel ecosystem (composer.json)
    let composer_path = root.join("composer.json");
    if composer_path.is_file() {
        languages.insert("PHP".to_string());
        package_managers.insert("composer".to_string());
        if let Ok(raw) = fs::read_to_string(&composer_path) {
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(&raw) {
                for (field, is_dev) in [("require", false), ("require-dev", true)] {
                    if let Some(obj) = json.get(field).and_then(|v| v.as_object()) {
                        for (name, ver) in obj {
                            if name == "php" || name.starts_with("ext-") {
                                continue;
                            }
                            dependencies.push(DependencyInfo {
                                name: name.clone(),
                                version: ver.as_str().unwrap_or("*").to_string(),
                                source: "composer.json".to_string(),
                                dev: is_dev,
                            });
                            if name == "laravel/framework" {
                                frameworks.insert("Laravel".to_string());
                            } else if name.starts_with("symfony/") {
                                frameworks.insert("Symfony".to_string());
                            } else if name == "livewire/livewire" {
                                frameworks.insert("Livewire".to_string());
                            }
                        }
                    }
                }
            }
        }
        if root.join("artisan").is_file() {
            frameworks.insert("Laravel".to_string());
        }
    }

    // 4. Rust / Cargo ecosystem (Cargo.toml or src-tauri/Cargo.toml)
    for cargo_rel in ["Cargo.toml", "src-tauri/Cargo.toml"] {
        let cargo_path = root.join(cargo_rel);
        if cargo_path.is_file() {
            languages.insert("Rust".to_string());
            package_managers.insert("cargo".to_string());
            if let Ok(raw) = fs::read_to_string(&cargo_path) {
                parse_cargo_deps(&raw, cargo_rel, &mut dependencies, &mut frameworks);
            }
        }
    }

    // 5. Python ecosystem (pyproject.toml / requirements.txt)
    let pyproject_path = root.join("pyproject.toml");
    let req_path = root.join("requirements.txt");
    if pyproject_path.is_file() || req_path.is_file() {
        languages.insert("Python".to_string());
        if root.join("uv.lock").is_file() {
            package_managers.insert("uv".to_string());
        } else if root.join("poetry.lock").is_file() {
            package_managers.insert("poetry".to_string());
        } else {
            package_managers.insert("pip".to_string());
        }

        if let Ok(raw) = fs::read_to_string(&pyproject_path) {
            let lower = raw.to_lowercase();
            if lower.contains("fastapi") {
                frameworks.insert("FastAPI".to_string());
            }
            if lower.contains("django") {
                frameworks.insert("Django".to_string());
            }
            if lower.contains("flask") {
                frameworks.insert("Flask".to_string());
            }
            if lower.contains("pytest") {
                dependencies.push(DependencyInfo {
                    name: "pytest".to_string(),
                    version: "*".to_string(),
                    source: "pyproject.toml".to_string(),
                    dev: true,
                });
            }
        }

        if let Ok(raw) = fs::read_to_string(&req_path) {
            for line in raw.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() || trimmed.starts_with('#') {
                    continue;
                }
                let (name, ver) = split_python_req(trimmed);
                if !name.is_empty() {
                    let lower = name.to_lowercase();
                    if lower == "fastapi" {
                        frameworks.insert("FastAPI".to_string());
                    } else if lower == "django" {
                        frameworks.insert("Django".to_string());
                    } else if lower == "flask" {
                        frameworks.insert("Flask".to_string());
                    }
                    dependencies.push(DependencyInfo {
                        name,
                        version: ver,
                        source: "requirements.txt".to_string(),
                        dev: false,
                    });
                }
            }
        }
    }

    // 6. Go ecosystem (go.mod)
    let go_mod = root.join("go.mod");
    if go_mod.is_file() {
        languages.insert("Go".to_string());
        package_managers.insert("go".to_string());
        if let Ok(raw) = fs::read_to_string(&go_mod) {
            for line in raw.lines() {
                let trimmed = line.trim();
                if trimmed.starts_with("github.com/gin-gonic/gin") {
                    frameworks.insert("Gin".to_string());
                } else if trimmed.starts_with("github.com/gofiber/fiber") {
                    frameworks.insert("Fiber".to_string());
                } else if trimmed.starts_with("github.com/labstack/echo") {
                    frameworks.insert("Echo".to_string());
                }
            }
        }
    }

    // 7. Java / Kotlin ecosystem (pom.xml, build.gradle, build.gradle.kts)
    let pom_path = root.join("pom.xml");
    if pom_path.is_file() {
        languages.insert("Java".to_string());
        package_managers.insert("maven".to_string());
        if let Ok(raw) = fs::read_to_string(&pom_path) {
            if raw.contains("spring-boot") {
                frameworks.insert("Spring Boot".to_string());
            }
            if raw.contains("kotlin") {
                languages.insert("Kotlin".to_string());
            }
        }
    }

    for gradle_name in ["build.gradle", "build.gradle.kts"] {
        let gradle_path = root.join(gradle_name);
        if gradle_path.is_file() {
            package_managers.insert("gradle".to_string());
            if gradle_name.ends_with(".kts") {
                languages.insert("Kotlin".to_string());
            } else {
                languages.insert("Java".to_string());
            }
            if let Ok(raw) = fs::read_to_string(&gradle_path) {
                if raw.contains("org.springframework.boot") {
                    frameworks.insert("Spring Boot".to_string());
                }
                if raw.contains("com.android.application") || raw.contains("com.android.library") {
                    frameworks.insert("Android".to_string());
                }
                if raw.contains("kotlin") {
                    languages.insert("Kotlin".to_string());
                }
            }
        }
    }

    // Deduplicate dependencies by (name, source)
    dependencies.sort_by(|a, b| a.name.cmp(&b.name).then(a.source.cmp(&b.source)));
    dependencies.dedup_by(|a, b| a.name == b.name && a.source == b.source);

    StackProfile {
        languages: languages.into_iter().collect(),
        frameworks: frameworks.into_iter().collect(),
        package_managers: package_managers.into_iter().collect(),
        dependencies,
    }
}

pub fn discover_docs(root: &Path, indexed_paths: &[String]) -> Vec<DocFileInfo> {
    let mut docs = Vec::new();
    for rel in indexed_paths {
        let lower = rel.to_lowercase();
        let file_name = Path::new(rel)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_lowercase();

        let kind = if file_name.starts_with("readme") {
            Some("readme")
        } else if file_name == "agents.md" || file_name == "gemini.md" || file_name == "claude.md" {
            Some("agent-instructions")
        } else if lower.starts_with(".devrelay/") && lower.ends_with(".md") {
            Some("devrelay-memory")
        } else if file_name.contains("architecture")
            || file_name.contains("contributing")
            || file_name.contains("changelog")
            || file_name.contains("roadmap")
        {
            Some("project-doc")
        } else if (lower.starts_with("docs/") || lower.starts_with("doc/"))
            && (lower.ends_with(".md") || lower.ends_with(".mdx") || lower.ends_with(".rst"))
        {
            Some("docs")
        } else {
            None
        };

        if let Some(k) = kind {
            let title = extract_markdown_title(&root.join(rel)).unwrap_or_else(|| rel.clone());
            docs.push(DocFileInfo {
                path: rel.clone(),
                kind: k.to_string(),
                title,
            });
        }
    }
    docs.sort_by(|a, b| a.path.cmp(&b.path));
    docs
}

pub fn discover_commands(root: &Path) -> Vec<DiscoveredCommand> {
    let mut cmds = Vec::new();

    // package.json scripts
    let pkg_path = root.join("package.json");
    if pkg_path.is_file() {
        let runner = if root.join("pnpm-lock.yaml").is_file() {
            "pnpm"
        } else if root.join("yarn.lock").is_file() {
            "yarn"
        } else {
            "npm run"
        };

        if let Ok(raw) = fs::read_to_string(&pkg_path) {
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(scripts) = json.get("scripts").and_then(|v| v.as_object()) {
                    for (name, _) in scripts {
                        let lower = name.to_lowercase();
                        let kind = if lower.contains("test") {
                            Some("test")
                        } else if lower.contains("build") {
                            Some("build")
                        } else if lower.contains("lint") {
                            Some("lint")
                        } else if lower.contains("typecheck") || lower.contains("tsc") {
                            Some("typecheck")
                        } else if lower == "dev" || lower == "start" {
                            Some("dev")
                        } else {
                            None
                        };

                        if let Some(k) = kind {
                            let command = if runner == "npm run" && name == "test" {
                                "npm test".to_string()
                            } else {
                                format!("{runner} {name}")
                            };
                            cmds.push(DiscoveredCommand {
                                name: name.clone(),
                                command,
                                kind: k.to_string(),
                                source: "package.json".to_string(),
                            });
                        }
                    }
                }
            }
        }
    }

    // composer.json / Laravel / PHPUnit / Pest
    let composer_path = root.join("composer.json");
    if composer_path.is_file() {
        if root.join("artisan").is_file() {
            cmds.push(DiscoveredCommand {
                name: "artisan test".to_string(),
                command: "php artisan test".to_string(),
                kind: "test".to_string(),
                source: "artisan".to_string(),
            });
        }
        if let Ok(raw) = fs::read_to_string(&composer_path) {
            if raw.contains("pestphp/pest") {
                cmds.push(DiscoveredCommand {
                    name: "pest".to_string(),
                    command: "./vendor/bin/pest".to_string(),
                    kind: "test".to_string(),
                    source: "composer.json".to_string(),
                });
            } else if raw.contains("phpunit/phpunit") {
                cmds.push(DiscoveredCommand {
                    name: "phpunit".to_string(),
                    command: "./vendor/bin/phpunit".to_string(),
                    kind: "test".to_string(),
                    source: "composer.json".to_string(),
                });
            }
        }
    }

    // Rust / Cargo
    if root.join("Cargo.toml").is_file() {
        cmds.push(DiscoveredCommand {
            name: "cargo test".to_string(),
            command: "cargo test".to_string(),
            kind: "test".to_string(),
            source: "Cargo.toml".to_string(),
        });
        cmds.push(DiscoveredCommand {
            name: "cargo build".to_string(),
            command: "cargo build".to_string(),
            kind: "build".to_string(),
            source: "Cargo.toml".to_string(),
        });
    } else if root.join("src-tauri/Cargo.toml").is_file() {
        cmds.push(DiscoveredCommand {
            name: "cargo test (tauri)".to_string(),
            command: "cargo test --manifest-path src-tauri/Cargo.toml".to_string(),
            kind: "test".to_string(),
            source: "src-tauri/Cargo.toml".to_string(),
        });
    }

    // Python / Pytest
    if root.join("pytest.ini").is_file()
        || root.join("pyproject.toml").is_file()
        || root.join("requirements.txt").is_file()
    {
        cmds.push(DiscoveredCommand {
            name: "pytest".to_string(),
            command: "pytest".to_string(),
            kind: "test".to_string(),
            source: "python".to_string(),
        });
    }

    // Go
    if root.join("go.mod").is_file() {
        cmds.push(DiscoveredCommand {
            name: "go test".to_string(),
            command: "go test ./...".to_string(),
            kind: "test".to_string(),
            source: "go.mod".to_string(),
        });
        cmds.push(DiscoveredCommand {
            name: "go build".to_string(),
            command: "go build ./...".to_string(),
            kind: "build".to_string(),
            source: "go.mod".to_string(),
        });
    }

    // Gradle / Maven
    if root.join("build.gradle").is_file() || root.join("build.gradle.kts").is_file() {
        cmds.push(DiscoveredCommand {
            name: "gradle test".to_string(),
            command: "./gradlew test".to_string(),
            kind: "test".to_string(),
            source: "gradle".to_string(),
        });
        cmds.push(DiscoveredCommand {
            name: "gradle build".to_string(),
            command: "./gradlew build".to_string(),
            kind: "build".to_string(),
            source: "gradle".to_string(),
        });
    } else if root.join("pom.xml").is_file() {
        cmds.push(DiscoveredCommand {
            name: "maven test".to_string(),
            command: "mvn test".to_string(),
            kind: "test".to_string(),
            source: "pom.xml".to_string(),
        });
    }

    cmds
}

pub fn detect_language_from_path(rel_path: &str) -> Option<&'static str> {
    let ext = Path::new(rel_path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())?;

    match ext.as_str() {
        "ts" | "tsx" | "mts" | "cts" => Some("TypeScript"),
        "js" | "jsx" | "mjs" | "cjs" => Some("JavaScript"),
        "rs" => Some("Rust"),
        "php" => Some("PHP"),
        "py" | "pyi" => Some("Python"),
        "go" => Some("Go"),
        "java" => Some("Java"),
        "kt" | "kts" => Some("Kotlin"),
        "cs" => Some("C#"),
        "cpp" | "cc" | "cxx" | "hpp" => Some("C++"),
        "c" | "h" => Some("C"),
        "rb" => Some("Ruby"),
        "swift" => Some("Swift"),
        "dart" => Some("Dart"),
        "sql" => Some("SQL"),
        "css" | "scss" => Some("CSS"),
        "html" | "htm" => Some("HTML"),
        _ => None,
    }
}

fn parse_cargo_deps(
    raw: &str,
    source: &str,
    deps: &mut Vec<DependencyInfo>,
    frameworks: &mut BTreeSet<String>,
) {
    let mut section = "";
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if trimmed.starts_with('[') {
            section = trimmed;
            continue;
        }
        if section == "[dependencies]" || section == "[dev-dependencies]" {
            if let Some((name, rest)) = trimmed.split_once('=') {
                let dep_name = name.trim().to_string();
                let is_dev = section == "[dev-dependencies]";
                let version = extract_toml_version(rest.trim());
                if dep_name == "tauri" {
                    frameworks.insert("Tauri".to_string());
                } else if dep_name == "axum" {
                    frameworks.insert("Axum".to_string());
                } else if dep_name == "actix-web" {
                    frameworks.insert("Actix Web".to_string());
                }
                deps.push(DependencyInfo {
                    name: dep_name,
                    version,
                    source: source.to_string(),
                    dev: is_dev,
                });
            }
        }
    }
}

fn extract_toml_version(val: &str) -> String {
    if val.starts_with('"') {
        return val.trim_matches('"').to_string();
    }
    if let Some(idx) = val.find("version") {
        let slice = &val[idx..];
        if let Some((_, rhs)) = slice.split_once('=') {
            let trimmed = rhs.trim();
            if let Some(rest) = trimmed.strip_prefix('"') {
                if let Some(end) = rest.find('"') {
                    return rest[..end].to_string();
                }
            }
        }
    }
    "*".to_string()
}

fn split_python_req(line: &str) -> (String, String) {
    for sep in ["==", ">=", "<=", "~=", "!="] {
        if let Some((n, v)) = line.split_once(sep) {
            return (n.trim().to_string(), format!("{sep}{}", v.trim()));
        }
    }
    (line.to_string(), "*".to_string())
}

fn extract_markdown_title(path: &Path) -> Option<String> {
    let raw = fs::read_to_string(path).ok()?;
    for line in raw.lines().take(20) {
        let trimmed = line.trim();
        if let Some(heading) = trimmed.strip_prefix("# ") {
            let title = heading.trim();
            if !title.is_empty() {
                return Some(title.to_string());
            }
        }
    }
    None
}
