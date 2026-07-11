import { create } from 'zustand';

// What's airborne during an HTML5 drag. The DataTransfer payload is sealed
// until drop, so drop targets that want to react while the item is still in
// flight (canvas insert slots morphing into drop zones) read the kind from
// here instead. Sidebar sets it on dragstart and clears it on dragend —
// dragend fires on the source even for cancelled or out-of-window drops.

interface DragState {
  kind: 'request' | 'folder' | 'routine' | null;
  set: (kind: DragState['kind']) => void;
}

export const useDragState = create<DragState>((set) => ({
  kind: null,
  set: (kind) => set({ kind }),
}));
