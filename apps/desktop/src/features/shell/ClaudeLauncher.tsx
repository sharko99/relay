import { useEffect, useState } from 'react';
import { openContextMenu } from '@/design-system/ContextMenu';
import { useI18n } from '@/i18n';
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
  const t = useI18n((s) => s.t);
  const available = useClaude((s) => s.available);
  const [terminals, setTerminals] = useState<TerminalApp[]>([]);

  useEffect(() => {
    if (!available) return;
    let alive = true;
    void commands
      .availableTerminals()
      .then((list) => {
        if (alive) setTerminals(list);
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
      terminals.map((term) => ({
        label: t.sidebar.fileActions.openIn(term.name),
        hint: term.id === current ? '✓' : undefined,
        run: () => void openClaudeCode(term.id),
      })),
    );
  };

  return (
    <button
      type="button"
      title={t.sidebar.claude.openTooltip}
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
