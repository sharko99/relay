import { create } from 'zustand';
import { tr } from '@/i18n';
import { commands, RelayError, unwrap } from '@/ipc';
import { useRoutines } from './routines';
import { useToast } from './toast';
import { useVaults } from './vaults';
import { useWorkspace } from './workspace';

// App-wide undo/redo (docs/design/undo.md). The Rust journal owns the
// transactions; this store mirrors the stack-top labels for the keymap and
// palette, and drives the flush → apply → refresh → reconcile sequence.

interface UndoState {
  /** Label of the transaction ⌘Z would undo, or null when there is none. */
  undoLabel: string | null;
  /** Label of the transaction ⇧⌘Z would redo, or null when there is none. */
  redoLabel: string | null;
  setStatus: (undo: string | null, redo: string | null) => void;
  /** Hydrate once on startup; changes stream in as `undoStatus` events. */
  sync: () => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
}

async function apply(kind: 'undo' | 'redo') {
  const ws = useWorkspace.getState();
  const rt = useRoutines.getState();
  // Pending debounced edits become the transaction being undone — without
  // this flush, a late autosave would rewrite what the undo just restored.
  await ws.saveOpen();
  await rt.save();

  let label: string;
  try {
    ({ label } = unwrap(await (kind === 'undo' ? commands.undo() : commands.redo())));
  } catch (e) {
    if (!(e instanceof RelayError)) throw e;
    // An empty stack is a quiet no-op; anything else deserves a notice.
    if (e.kind === 'invalidRequest') return;
    const m = tr().sidebar.undo;
    const message =
      e.kind === 'conflict'
        ? kind === 'undo'
          ? m.undoConflict
          : m.redoConflict
        : kind === 'undo'
          ? m.undoFailed
          : m.redoFailed;
    useToast.getState().show({ message }, { durationMs: 4000 });
    return;
  }
  useToast.getState().show(
    {
      message: kind === 'undo' ? tr().sidebar.undo.undid(label) : tr().sidebar.undo.redid(label),
    },
    { durationMs: 2500 },
  );

  // Disk changed under the trees (and, for an undone import, the vaults) —
  // reload, then re-point open documents and selections at what the restore
  // produced.
  await Promise.all([ws.reload(), rt.load(), useVaults.getState().reload()]);
  await Promise.all([ws.reconcile(), rt.reconcile()]);
}

export const useUndo = create<UndoState>((set) => ({
  undoLabel: null,
  redoLabel: null,
  setStatus: (undoLabel, redoLabel) => set({ undoLabel, redoLabel }),
  sync: async () => {
    const status = await commands.undoStatus();
    set({ undoLabel: status.undo, redoLabel: status.redo });
  },
  undo: () => apply('undo'),
  redo: () => apply('redo'),
}));
