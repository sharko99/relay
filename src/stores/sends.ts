import { create } from 'zustand';
import type { HttpRequest, HttpResponse } from '@/ipc';
import { commands } from '@/ipc';
import { useHistory } from './history';
import { activeEnv } from './vaults';

// Per-request send state, keyed by request id: every request sends, stops
// and shows its response independently, so several can be in flight at once
// and switching requests never loses where each one was.

export interface SendState {
  sending: boolean;
  response: HttpResponse | null;
  error: string | null;
  /** The user stopped this send — a quiet state, not an error. */
  stopped: boolean;
}

const IDLE: SendState = { sending: false, response: null, error: null, stopped: false };

interface SendsStore {
  byId: Record<string, SendState>;
  send: (id: string, request: HttpRequest) => Promise<void>;
  stop: (id: string) => Promise<void>;
  /** Fill an empty pane from saved history; a no-op once the id has state. */
  hydrate: (id: string, response: HttpResponse) => void;
}

export const useSends = create<SendsStore>((set, get) => ({
  byId: {},

  send: async (id, request) => {
    if (get().byId[id]?.sending) return; // one in-flight send per request
    const patch = (state: SendState) => set((s) => ({ byId: { ...s.byId, [id]: state } }));
    // Keep the last response visible behind the "Sending…" state.
    patch({ ...IDLE, sending: true, response: get().byId[id]?.response ?? null });

    const result = await commands.sendRequest(id, request, activeEnv());
    if (result.status === 'ok') {
      patch({ ...IDLE, response: result.data });
      void useHistory.getState().record(id, request, result.data);
    } else if (result.error.kind === 'cancelled') {
      patch({ ...IDLE, stopped: true });
    } else {
      patch({ ...IDLE, error: result.error.message });
    }
  },

  stop: async (id) => {
    await commands.cancelSend(id);
  },

  hydrate: (id, response) =>
    set((s) => (s.byId[id] ? s : { byId: { ...s.byId, [id]: { ...IDLE, response } } })),
}));
