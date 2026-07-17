import { create } from 'zustand';

// App-level transient notices, one at a time — a new toast replaces the
// current one. Quiet by design: bottom-right, auto-dismissed, and it never
// touches Escape (a bare Escape belongs to the run system — see App keymap).

export interface Toast {
  id: number;
  message: string;
  /** Optional action rendered as an accent button; dismisses when run. */
  actionLabel?: string;
  action?: () => void;
  /** Optional alternatives behind a caret next to the action (split button);
   *  each dismisses when run. Only rendered alongside an action. */
  menu?: { label: string; run: () => void }[];
}

interface ToastState {
  toast: Toast | null;
  show: (toast: Omit<Toast, 'id'>, opts?: { durationMs?: number }) => void;
  dismiss: (id?: number) => void;
}

let seq = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

export const useToast = create<ToastState>((set, get) => ({
  toast: null,
  show: (toast, opts) => {
    const id = ++seq;
    clearTimeout(timer);
    set({ toast: { ...toast, id } });
    timer = setTimeout(() => get().dismiss(id), opts?.durationMs ?? 8000);
  },
  // Dismissing by id is a no-op if a newer toast took the slot.
  dismiss: (id) => set((s) => (id == null || s.toast?.id === id ? { toast: null } : s)),
}));
