import { create } from 'zustand';
import type { RequestNode, Routine, Step } from '@/ipc';

// Relay's internal clipboard. Requests, routines, and steps are snapshots taken
// at copy time; folders (request or routine) are references to disk (a deep
// snapshot would go stale and heavy — Rust re-reads and re-ids the tree at paste
// time). Pasting always mints fresh ids, so one copy can be pasted many times.

export type ClipboardItem =
  | { kind: 'request'; node: RequestNode }
  | { kind: 'folder'; path: string; name: string }
  | { kind: 'step'; step: Step }
  | { kind: 'routine'; routine: Routine }
  | { kind: 'routine-folder'; path: string; name: string };

interface ClipboardState {
  item: ClipboardItem | null;
  set: (item: ClipboardItem) => void;
}

export const useClipboard = create<ClipboardState>((set) => ({
  item: null,
  set: (item) => set({ item }),
}));

/** True when the event target is a text-editing surface (inputs, CodeMirror). */
export function inEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
}
