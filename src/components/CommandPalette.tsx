import { Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

export interface PaletteCommand {
  id: string;
  label: string;
  group: string;
  shortcut?: string;
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  commands: PaletteCommand[];
}

export function CommandPalette({ open, onClose, commands }: CommandPaletteProps) {
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) => c.label.toLowerCase().includes(q) || c.group.toLowerCase().includes(q)
    );
  }, [commands, query]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 pt-24 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-lg border border-subtle bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-subtle px-3 py-2.5">
          <Search className="h-4 w-4 text-muted" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              if (e.key === "Enter" && filtered[0]) {
                filtered[0].onSelect();
                onClose();
              }
            }}
            placeholder="Type a command or jump to section..."
            className="w-full bg-transparent text-xs outline-none placeholder:text-muted"
          />
          <kbd className="rounded border border-subtle bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted">
            ESC
          </kbd>
        </div>
        <div className="max-h-72 overflow-auto p-1.5">
          {filtered.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-muted">No matching commands.</div>
          ) : (
            filtered.map((cmd) => (
              <button
                key={cmd.id}
                onClick={() => {
                  cmd.onSelect();
                  onClose();
                }}
                className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs hover:bg-surface-elevated cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  <span className="text-[10px] uppercase tracking-wider text-muted w-20">
                    {cmd.group}
                  </span>
                  <span className="text-foreground">{cmd.label}</span>
                </div>
                {cmd.shortcut && (
                  <kbd className="rounded border border-subtle bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted">
                    {cmd.shortcut}
                  </kbd>
                )}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
