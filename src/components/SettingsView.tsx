import type { ContextMode, GlobalSettings, Theme } from "@devrelay/core";
import { Check, Copy, Plug, Save, Shield, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";

interface SettingsViewProps {
  settings: GlobalSettings;
  onSave: (next: GlobalSettings) => Promise<void>;
}

const CUSTOM_SECRET_STORAGE_KEY = "devrelay.customSecretPatterns";

export function SettingsView({ settings, onSave }: SettingsViewProps) {
  const [draft, setDraft] = useState<GlobalSettings>(settings);
  const [exclusionsText, setExclusionsText] = useState(settings.defaultExclusions.join("\n"));
  const [customSecretsText, setCustomSecretsText] = useState(() => {
    try {
      return localStorage.getItem(CUSTOM_SECRET_STORAGE_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [copiedSnippet, setCopiedSnippet] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);

  async function handleSave() {
    setSaving(true);
    setSavedToast(false);
    try {
      const next: GlobalSettings = {
        ...draft,
        defaultExclusions: exclusionsText
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean),
      };
      try {
        localStorage.setItem(CUSTOM_SECRET_STORAGE_KEY, customSecretsText);
      } catch {
        // ignore
      }
      await onSave(next);
      setSavedToast(true);
      setTimeout(() => setSavedToast(false), 2000);
    } finally {
      setSaving(false);
    }
  }

  async function copySnippet(id: string, text: string) {
    await navigator.clipboard.writeText(text);
    setCopiedSnippet(id);
    setTimeout(() => setCopiedSnippet(null), 1600);
  }

  const mcpJsonSnippet = JSON.stringify(
    {
      mcpServers: {
        devrelay: {
          command: "devrelay-mcp",
          args: [],
        },
      },
    },
    null,
    2
  );

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <header className="flex items-center justify-between border-b border-subtle bg-surface px-5 py-3">
        <div>
          <h1 className="text-sm font-semibold">Global Application Settings</h1>
          <p className="text-[11px] text-muted">
            Persisted locally in SQLite and applied across all registered workspaces.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {savedToast && <span className="text-xs text-emerald-500">Saved</span>}
          <Button variant="default" size="sm" onClick={handleSave} disabled={saving}>
            <Save className="h-3.5 w-3.5" />
            {saving ? "Saving..." : "Save Settings"}
          </Button>
        </div>
      </header>

      <div className="flex-1 overflow-auto p-5">
        <div className="mx-auto max-w-2xl space-y-4">
          <div className="rounded-md border border-subtle bg-surface p-4 space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
              Appearance & Defaults
            </h2>
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1 text-xs">
                <span className="text-muted">Theme</span>
                <select
                  value={draft.theme}
                  onChange={(e) => setDraft({ ...draft, theme: e.target.value as Theme })}
                  className="h-8 w-full rounded border border-subtle bg-background px-2 text-xs"
                >
                  <option value="dark">Dark</option>
                  <option value="light">Light</option>
                  <option value="system">System</option>
                </select>
              </label>

              <label className="space-y-1 text-xs">
                <span className="text-muted">Default Context Budget Mode</span>
                <select
                  value={draft.defaultContextMode}
                  onChange={(e) =>
                    setDraft({ ...draft, defaultContextMode: e.target.value as ContextMode })
                  }
                  className="h-8 w-full rounded border border-subtle bg-background px-2 text-xs"
                >
                  <option value="ultra">Ultra (300–500 tokens)</option>
                  <option value="minimal">Minimal (500–1,000 tokens)</option>
                  <option value="balanced">Balanced (2,000–4,000 tokens)</option>
                  <option value="deep">Deep (6,000–12,000 tokens)</option>
                </select>
              </label>
            </div>

            <div className="space-y-2 pt-1">
              <label className="flex items-center justify-between text-xs">
                <span>Auto-watch registered project folders for filesystem changes</span>
                <input
                  type="checkbox"
                  checked={draft.autoWatchEnabled}
                  onChange={(e) => setDraft({ ...draft, autoWatchEnabled: e.target.checked })}
                  className="h-4 w-4 accent-blue-500"
                />
              </label>
              <label className="flex items-center justify-between text-xs">
                <span>Auto-initialize standardized .devrelay/ memory on registration</span>
                <input
                  type="checkbox"
                  checked={draft.autoInitializeMemory}
                  onChange={(e) => setDraft({ ...draft, autoInitializeMemory: e.target.checked })}
                  className="h-4 w-4 accent-blue-500"
                />
              </label>
            </div>
          </div>

          <div className="rounded-md border border-subtle bg-surface p-4 space-y-2">
            <div className="flex items-center gap-1.5">
              <Shield className="h-3.5 w-3.5 text-blue-500" />
              <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
                Global Exclusion Patterns
              </h2>
            </div>
            <p className="text-[11px] text-muted">
              Excluded from indexing across all projects in addition to each repo&apos;s{" "}
              <code>.gitignore</code> and mandatory secret guards.
            </p>
            <textarea
              value={exclusionsText}
              onChange={(e) => setExclusionsText(e.target.value)}
              rows={8}
              className="w-full rounded border border-subtle bg-background p-2 font-mono text-xs outline-none focus:border-blue-500"
            />
          </div>

          <div className="rounded-md border border-subtle bg-surface p-4 space-y-2">
            <div className="flex items-center gap-1.5">
              <ShieldAlert className="h-3.5 w-3.5 text-amber-500" />
              <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
                Custom Pre-Handoff Secret Redaction Regexes
              </h2>
            </div>
            <p className="text-[11px] text-muted">
              One JavaScript regular expression per line (e.g.{" "}
              <code className="font-mono">CORP_TOKEN_[A-Z0-9]+</code>). Applied automatically before
              copying or handing off continuation prompts.
            </p>
            <textarea
              value={customSecretsText}
              onChange={(e) => setCustomSecretsText(e.target.value)}
              rows={3}
              placeholder={"INTERNAL_KEY_[A-Z0-9]{12,}\nPROD_DB_HOST=[\\w.-]+"}
              className="w-full rounded border border-subtle bg-background p-2 font-mono text-xs outline-none focus:border-blue-500"
            />
          </div>

          <div className="rounded-md border border-subtle bg-surface p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <Plug className="h-3.5 w-3.5 text-emerald-500" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Local MCP Client Setup (Claude Code / Gemini CLI / Codex)
                </h2>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => copySnippet("mcp", mcpJsonSnippet)}
              >
                {copiedSnippet === "mcp" ? (
                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copiedSnippet === "mcp" ? "Copied JSON" : "Copy .mcp.json"}
              </Button>
            </div>
            <p className="text-[11px] text-muted">
              Drop into <code className="font-mono">.mcp.json</code> (Claude Code) or{" "}
              <code className="font-mono">~/.gemini/settings.json</code> (Gemini CLI), or run{" "}
              <code className="font-mono">devrelay mcp-ping</code> to verify live stdio handshake.
            </p>
            <pre className="overflow-auto rounded border border-subtle bg-background p-2.5 font-mono text-[11px]">
              {mcpJsonSnippet}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
