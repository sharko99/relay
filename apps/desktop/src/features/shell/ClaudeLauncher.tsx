import { useEffect, useState } from 'react';
import { openContextMenu } from '@/design-system/ContextMenu';
import type { TerminalApp } from '@/ipc';
import { commands } from '@/ipc';
import { defaultTerminal, openClaudeCode, useClaude } from '@/stores/claude';
import { ClaudeIcon } from './ClaudeIcon';

/**
 * Opens the workspace in Claude Code. Shown only when the `claude` CLI is
 * installed. A click opens it in the remembered terminal (or, on first use,
 * pops the picker); right-click re-picks the terminal.
 */
export function ClaudeLauncher() {
  const available = useClaude((s) => s.available);
  const [terminals, setTerminals] = useState<TerminalApp[]>([]);

  useEffect(() => {
    if (!available) return;
    let alive = true;
    void commands
      .availableTerminals()
      .then((t) => {
        if (alive) setTerminals(t);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [available]);

  if (!available) return null;

  const pick = (e: React.MouseEvent) => {
    if (terminals.length === 0) return;
    const current = defaultTerminal();
    openContextMenu(
      e,
      terminals.map((t) => ({
        label: `Open in ${t.name}`,
        hint: t.id === current ? '✓' : undefined,
        run: () => void openClaudeCode(t.id),
      })),
    );
  };

  return (
    <button
      type="button"
      title="Open in Claude Code"
      onClick={(e) => {
        const def = defaultTerminal();
        if (def) void openClaudeCode(def);
        else pick(e);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        pick(e);
      }}
      className="flex size-5 shrink-0 items-center justify-center rounded-control text-muted transition-colors hover:bg-surface-2 hover:text-fg"
    >
      <ClaudeIcon size={13} />
    </button>
  );
}
