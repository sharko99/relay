import { create } from 'zustand';

// A single, promise-based confirmation dialog. Callers `await confirmDialog(…)`
// and branch on the boolean; the UI is rendered by `ConfirmHost` in App. Only
// one prompt shows at a time — a second supersedes the first (resolved false).

export interface ConfirmOptions {
  title: string;
  message?: string;
  /** Label for the confirming button (default "Confirm"). */
  confirmLabel?: string;
  /** Style the confirm button as destructive (permanent actions). */
  danger?: boolean;
}

interface Pending extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

interface ConfirmState {
  pending: Pending | null;
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  /** Settle the open prompt (called by ConfirmHost's buttons / Escape). */
  resolve: (ok: boolean) => void;
}

export const useConfirm = create<ConfirmState>((set, get) => ({
  pending: null,
  confirm: (opts) =>
    new Promise<boolean>((resolve) => {
      get().pending?.resolve(false); // a superseded prompt cancels
      set({ pending: { ...opts, resolve } });
    }),
  resolve: (ok) => {
    const p = get().pending;
    if (!p) return;
    set({ pending: null });
    p.resolve(ok);
  },
}));

/** `if (await confirmDialog({ title: … })) { …destructive action… }`. */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return useConfirm.getState().confirm(opts);
}
