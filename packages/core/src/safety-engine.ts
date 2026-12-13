import fs from "node:fs";
import path from "node:path";

export type SafetyProfile = "standard" | "synthetic-data-only" | "read-only-legacy";

export interface SafetyPolicy {
  trustedRepository: boolean;
  profile: SafetyProfile;
  protectedBranches: string[];
  protectedEnvironments: string[];
  approvedCommandPrefixes: string[];
  requireDeploymentApproval: boolean;
  requireMigrationApproval: boolean;
  allowExternalTransmission: boolean;
}

export const DEFAULT_SAFETY_POLICY: SafetyPolicy = {
  trustedRepository: true,
  profile: "standard",
  protectedBranches: ["main", "master", "production", "release"],
  protectedEnvironments: ["production", "prod", "live"],
  approvedCommandPrefixes: [
    "npm test",
    "npm run test",
    "npm run build",
    "npm run typecheck",
    "npm run lint",
    "npx vitest",
    "npx jest",
    "npx playwright",
    "npx tsc",
    "pnpm test",
    "yarn test",
    "pytest",
    "cargo test",
    "cargo check",
    "go test",
    "php artisan test",
    "./vendor/bin/pest",
    "./vendor/bin/phpunit",
    "./gradlew test",
    "mvn test",
    "node -e",
  ],
  requireDeploymentApproval: true,
  requireMigrationApproval: true,
  allowExternalTransmission: false,
};

export const SAFETY_BOUNDARY_NOTICE =
  "DevRelay enforces command authorization, secret redaction, and approval gates on operations mediated by DevRelay, but cannot enforce restrictions on independently running AI agents outside its control.";

export interface CommandSafetyDecision {
  allowed: boolean;
  requiresApproval: boolean;
  category: "safe" | "destructive" | "migration" | "deployment" | "untrusted" | "readonly_blocked";
  reason: string;
}

export interface AuditLogEntry {
  timestamp: string;
  action: string;
  outcome: "allowed" | "blocked" | "redacted" | "recovered";
  actor: string;
  detail: string;
}

const SECRET_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  {
    label: "PRIVATE_KEY",
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  },
  { label: "AWS_ACCESS_KEY", regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { label: "GITHUB_TOKEN", regex: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g },
  { label: "OPENAI_KEY", regex: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { label: "GOOGLE_API_KEY", regex: /\bAIza[0-9A-Za-z_-]{30,}\b/g },
  { label: "BEARER_TOKEN", regex: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/gi },
  {
    label: "ENV_SECRET",
    regex: /\b([A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|API_KEY|PRIVATE_KEY|DATABASE_URL))\s*=\s*([^\s"'`]+)/gi,
  },
];

export function redactSecrets(input: string): { text: string; redactions: number } {
  let text = input;
  let redactions = 0;

  for (const { label, regex } of SECRET_PATTERNS) {
    text = text.replace(regex, (_match, keyName?: string) => {
      redactions += 1;
      if (label === "ENV_SECRET" && keyName) {
        return `${keyName}=[REDACTED:${label}]`;
      }
      return `[REDACTED:${label}]`;
    });
  }

  return { text, redactions };
}

export function isProtectedBranch(branch: string | null, policy: SafetyPolicy): boolean {
  if (!branch) return false;
  const lower = branch.toLowerCase();
  return policy.protectedBranches.some((b) => b.toLowerCase() === lower);
}

export function analyzeCommandSafety(
  command: string,
  policy: SafetyPolicy = DEFAULT_SAFETY_POLICY,
  explicitApproval = false
): CommandSafetyDecision {
  const trimmed = command.trim();
  const lower = trimmed.toLowerCase();

  if (!policy.trustedRepository) {
    return {
      allowed: false,
      requiresApproval: true,
      category: "untrusted",
      reason: "Repository is not marked trusted; command execution is blocked.",
    };
  }

  // Destructive patterns
  const destructivePatterns = [
    /\brm\s+-rf\b/i,
    /\bremove-item\b.*-recurse/i,
    /\bgit\s+reset\s+--hard\b/i,
    /\bgit\s+clean\s+-f/i,
    /\bgit\s+push\s+.*(--force|-f)\b/i,
    /\bdrop\s+(table|database)\b/i,
    /\btruncate\s+table\b/i,
    /\bdelete\s+from\b(?![\s\S]*\bwhere\b)/i,
    /\bformat\s+[a-z]:/i,
  ];
  if (destructivePatterns.some((re) => re.test(trimmed))) {
    return {
      allowed: explicitApproval,
      requiresApproval: true,
      category: "destructive",
      reason: "Destructive command detected; requires explicit user approval.",
    };
  }

  // Database migration patterns
  if (
    policy.requireMigrationApproval &&
    /\b(migrate|alembic\s+upgrade|prisma\s+migrate|artisan\s+migrate)\b/i.test(trimmed)
  ) {
    return {
      allowed: explicitApproval,
      requiresApproval: true,
      category: "migration",
      reason: "Database migration requires explicit approval.",
    };
  }

  // Deployment patterns
  if (
    policy.requireDeploymentApproval &&
    /\b(deploy|terraform\s+apply|kubectl\s+apply|helm\s+upgrade|fly\s+deploy|vercel\s+--prod)\b/i.test(
      trimmed
    )
  ) {
    return {
      allowed: explicitApproval,
      requiresApproval: true,
      category: "deployment",
      reason: "Deployment command requires explicit approval.",
    };
  }

  // Read-only legacy profile blocks non-read-only commands
  if (policy.profile === "read-only-legacy") {
    const readOnlyAllowed =
      lower.startsWith("git status") ||
      lower.startsWith("git log") ||
      lower.startsWith("git diff") ||
      lower.startsWith("npm test") ||
      lower.startsWith("npx vitest") ||
      lower.startsWith("pytest");
    if (!readOnlyAllowed) {
      return {
        allowed: false,
        requiresApproval: true,
        category: "readonly_blocked",
        reason: "Blocked by read-only-legacy repository profile.",
      };
    }
  }

  // Command allowlist check
  const approved = policy.approvedCommandPrefixes.some((prefix) =>
    lower.startsWith(prefix.toLowerCase())
  );
  if (!approved && !explicitApproval) {
    return {
      allowed: false,
      requiresApproval: true,
      category: "untrusted",
      reason: `Command "${trimmed}" is not in the approved command list.`,
    };
  }

  return {
    allowed: true,
    requiresApproval: false,
    category: "safe",
    reason: "Command authorized under repository safety policy.",
  };
}

export function appendAuditLog(rootDir: string, entry: Omit<AuditLogEntry, "timestamp">): void {
  const logPath = path.join(rootDir, ".devrelay", "history", "audit.log.jsonl");
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const record: AuditLogEntry = {
    timestamp: new Date().toISOString(),
    ...entry,
  };
  fs.appendFileSync(logPath, `${JSON.stringify(record)}\n`, "utf8");
}

export function readAuditLog(rootDir: string): AuditLogEntry[] {
  const logPath = path.join(rootDir, ".devrelay", "history", "audit.log.jsonl");
  if (!fs.existsSync(logPath)) return [];
  return fs
    .readFileSync(logPath, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as AuditLogEntry);
}
