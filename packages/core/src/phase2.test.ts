import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  listCheckpointHistory,
  loadPersistentContext,
  MANDATORY_SAFETY_CONSTRAINTS,
  saveCheckpoint,
} from "./context-engine.js";
import { generateNextGoal } from "./goal-generator.js";
import { importSessionFromContent } from "./session-importer.js";
import {
  buildOptimizedContext,
  filterTestOutputForErrors,
  summarizeGitDiff,
} from "./token-optimizer.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d && fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("Phase 2 — Context Engine & Token Optimization", () => {
  it("persists atomic versioned checkpoints, optimizes across all 4 modes preserving safety constraints, generates goals with drift detection, and imports transcripts separating claims vs verified evidence", () => {
    const repo = makeTempDir("devrelay-p2-");
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.mkdirSync(path.join(repo, ".devrelay"), { recursive: true });
    fs.writeFileSync(
      path.join(repo, "src/auth.ts"),
      'import { verifyJwt } from "./jwt";\nexport function login() { return verifyJwt("x"); }\n'
    );
    fs.writeFileSync(path.join(repo, "src/jwt.ts"), "export function verifyJwt(t: string) { return Boolean(t); }\n");
    fs.writeFileSync(
      path.join(repo, ".devrelay/roadmap.md"),
      "# Roadmap\n1. Phase 1 (`in_progress`)\n2. Phase 2 (`completed`)\n"
    );
    fs.writeFileSync(
      path.join(repo, ".devrelay/verification.json"),
      JSON.stringify({
        schemaVersion: "1.0.0",
        updatedAt: new Date().toISOString(),
        runs: [{ command: "npm test", status: "passed", exitCode: 0 }],
      })
    );

    // 1. Atomic versioned checkpoints
    const cp1 = saveCheckpoint(repo, {
      schemaVersion: "1.0.0",
      projectId: "proj-1",
      projectName: "AuthService",
      trigger: "task_complete",
      activeAgent: "Codex",
      currentGoal: "Implement JWT refresh token rotation in src/auth.ts",
      activePhase: 2,
      phaseName: "Context Engine",
      completedTasks: ["Implemented login handler", "Added unit test scaffold"],
      unfinishedTasks: [
        "Implement refresh token rotation",
        "Added unit test scaffold", // intentional conflict to test anomaly detection
        "Add rate limiting (deferred)",
      ],
      architectureDecisions: ["Use HS256 for local test tokens, RS256 in production"],
      safetyConstraints: ["Do not log refresh tokens."],
      relevantFiles: ["src/auth.ts"],
      verificationResults: [
        {
          command: "npm test",
          status: "passed",
          exitCode: 0,
          timestamp: new Date().toISOString(),
          summary: "12 passed",
        },
      ],
      knownBlockers: [],
      exactNextAction: "Implement refresh token rotation in src/auth.ts and add unit tests.",
    });

    const cp2 = saveCheckpoint(repo, {
      ...cp1,
      trigger: "agent_interrupted",
      exactNextAction: "Resume refresh token rotation in src/auth.ts after rate limit.",
    });

    expect(cp1.version).toBe(1);
    expect(cp2.version).toBe(2);
    expect(loadPersistentContext(repo)?.version).toBe(2);
    expect(listCheckpointHistory(repo)).toHaveLength(2);

    // 2. Deterministic token optimization with measurable reduction & mandatory safety constraints
    const noisyTestLog = [
      ...Array.from({ length: 80 }, (_, i) => `PASS tests/unit/test_${i}.spec.ts (12ms)`),
      "FAIL src/auth.test.ts > refresh token rotation",
      "AssertionError: expected 401 to be 200",
    ].join("\n");

    const repeatedInstructions = [
      "Always run npm test before finishing.\nAlways run npm test before finishing.\nProtect .env secrets.",
      "Always run npm test before finishing.\nKeep functions pure.",
    ];

    const sampleDiff = [
      "diff --git a/src/auth.ts b/src/auth.ts",
      "+export function rotateToken() {}",
      "-export function oldRotate() {}",
    ].join("\n");

    const ultra = buildOptimizedContext({
      rootDir: repo,
      context: cp2,
      mode: "ultra",
      rawInstructions: repeatedInstructions,
      rawTestOutput: noisyTestLog,
      gitDiffText: sampleDiff,
      candidateFiles: ["src/auth.ts", "src/jwt.ts", "README.md"],
      historicalCheckpoints: [
        fs.readFileSync(path.join(repo, ".devrelay/checkpoint.md"), "utf8"),
      ],
    });

    const balanced = buildOptimizedContext({
      rootDir: repo,
      context: cp2,
      mode: "balanced",
      rawInstructions: repeatedInstructions,
      rawTestOutput: noisyTestLog,
      gitDiffText: sampleDiff,
      candidateFiles: ["src/auth.ts", "src/jwt.ts", "README.md"],
    });

    expect(ultra.tokenCount.kind).toBe("estimate");
    expect(ultra.safetyConstraintsPreserved).toBe(true);
    for (const mandatory of MANDATORY_SAFETY_CONSTRAINTS) {
      expect(ultra.prompt).toContain(mandatory);
    }
    expect(ultra.reductionPercent).toBeGreaterThan(20);
    expect(ultra.selectedFiles).toContain("src/auth.ts");
    // Dependency-aware selection picks up imported ./jwt -> src/jwt.ts
    expect(ultra.selectedFiles).toContain("src/jwt.ts");
    expect(balanced.tokenCount.tokens).toBeLessThanOrEqual(4000);

    // Filter test output keeps error and drops passing noise
    const filteredLog = filterTestOutputForErrors(noisyTestLog);
    expect(filteredLog).toContain("AssertionError");
    expect(filteredLog).not.toContain("test_10.spec.ts");
    expect(summarizeGitDiff(sampleDiff)).toContain("src/auth.ts (+1/-1)");

    // 3. Automatic goal generator & anomaly detection
    const goal = generateNextGoal({
      rootDir: repo,
      context: cp2,
      discoveredCommands: [
        { name: "test", command: "npm test", kind: "test", source: "package.json" },
      ],
    });
    expect(goal.nextUnfinishedTasks[0]).toBe("Implement refresh token rotation");
    expect(goal.anomalies.some((a) => a.kind === "unfinished_phase")).toBe(true);
    expect(goal.anomalies.some((a) => a.kind === "roadmap_drift")).toBe(true);
    expect(goal.anomalies.some((a) => a.kind === "conflicting_status")).toBe(true);
    expect(goal.anomalies.some((a) => a.kind === "skipped_requirement")).toBe(true);

    // 4. Session import (Markdown & JSON) separating agent-reported claims from verified evidence
    const mdImport = importSessionFromContent({
      rootDir: repo,
      format: "markdown",
      content: [
        "- [x] Ran npm test successfully",
        "- [x] Deployed production database migration",
        "- [ ] Finish refresh token rotation in src/auth.ts",
        "DECISION: Store hashed refresh tokens in SQLite",
        "BLOCKER: Rate limit hit before running Playwright",
      ].join("\n"),
    });

    expect(mdImport.verifiedEvidence.some((v) => v.claim.includes("npm test"))).toBe(true);
    expect(
      mdImport.agentReportedClaims.some((c) => c.claim.includes("production database migration"))
    ).toBe(true);
    expect(mdImport.unresolvedTasks[0]).toContain("refresh token rotation");
    expect(mdImport.decisions[0]).toContain("hashed refresh tokens");
    expect(mdImport.mentionedFiles).toContain("src/auth.ts");

    const jsonImport = importSessionFromContent({
      rootDir: repo,
      format: "json",
      content: JSON.stringify({
        messages: [
          { role: "assistant", content: "DONE: Refactored src/jwt.ts\nTODO: Add expiry check" },
        ],
      }),
    });
    expect(jsonImport.unresolvedTasks).toContain("Add expiry check");
    expect(jsonImport.mentionedFiles).toContain("src/jwt.ts");
  });
});
