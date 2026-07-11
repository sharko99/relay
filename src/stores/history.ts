import { create } from 'zustand';
import type { HistorySummary, HttpRequest, HttpResponse } from '@/ipc';
import { commands, unwrap } from '@/ipc';
import { useWorkspace } from './workspace';

interface HistoryState {
  byRequest: Record<string, HistorySummary[]>;
  loadFor: (requestId: string) => Promise<void>;
  record: (requestId: string, request: HttpRequest, response: HttpResponse) => Promise<void>;
}

export const useHistory = create<HistoryState>((set, get) => ({
  byRequest: {},

  loadFor: async (requestId) => {
    const root = useWorkspace.getState().root;
    if (!root) return;
    const entries = unwrap(await commands.listHistory(root, requestId, 100));
    set((s) => ({ byRequest: { ...s.byRequest, [requestId]: entries } }));
  },

  record: async (requestId, request, response) => {
    const root = useWorkspace.getState().root;
    if (!root) return;
    unwrap(await commands.recordResponse(root, requestId, request, response));
    await get().loadFor(requestId);
  },
}));
