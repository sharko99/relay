import { create } from 'zustand';
import { tr } from '@/i18n';
import { commands, unwrap } from '@/ipc';
import { useToast } from './toast';
import { useWorkspace } from './workspace';

// The Claude Code launcher: a button (shown only when the `claude` CLI is
// installed) that opens the workspace in Claude Code inside a chosen terminal.
// The choice is remembered so later clicks open directly.

const LS_TERMINAL = 'relay.claudeTerminal';

interface ClaudeState {
  /** Whether the `claude` CLI is installed (probed once on startup). */
  available: boolean;
  check: () => Promise<void>;
}

export const useClaude = create<ClaudeState>((set) => ({
  available: false,
  check: async () => {
    try {
      set({ available: await commands.claudeAvailable() });
    } catch {
      set({ available: false });
    }
  },
}));

/** The remembered default terminal id, if the user has picked one. */
export function defaultTerminal(): string | null {
  return localStorage.getItem(LS_TERMINAL);
}

/** Open Claude Code on the current workspace in `terminalId`, remembering it. */
export async function openClaudeCode(terminalId: string): Promise<void> {
  const root = useWorkspace.getState().root;
  if (!root) return;
  localStorage.setItem(LS_TERMINAL, terminalId);
  try {
    unwrap(await commands.openInClaudeCode(terminalId, root));
  } catch {
    useToast.getState().show({ message: tr().sidebar.claude.openFailed }, { durationMs: 3000 });
  }
}
