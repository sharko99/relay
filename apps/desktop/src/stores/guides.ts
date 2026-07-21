import { create } from 'zustand';
import { type FeatureKey, guideById, guideForFeature } from '@/features/guides/content';

// In-app tutorials ("guides"). One guide is open at a time; which guides the
// user has already seen persists machine-locally in localStorage (mirrors the
// relay.theme precedent in stores/ui.ts). Guides are app chrome: no workspace
// files, no keychain, no undo.

const SEEN_KEY = 'relay.guidesSeen';

/** Delay before an auto-opened guide appears, so it reads as a deliberate popup
 *  rather than a response to the click that opened the feature. */
const AUTO_OPEN_DELAY_MS = 1000;

/** The scheduled auto-open, if any. Module-level so it survives store reads and
 *  a manual open can cancel it. */
let pendingTimer: ReturnType<typeof setTimeout> | null = null;

function clearPending() {
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
}

function loadSeen(): Set<string> {
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((x) => typeof x === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function persistSeen(seen: Set<string>) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...seen]));
  } catch {
    // Best effort; a full/blocked store just means guides re-show.
  }
}

interface GuidesState {
  /** The open guide, or null. */
  activeId: string | null;
  /** Ids the user has dismissed at least once. */
  seen: Set<string>;

  open: (id: string) => void;
  close: () => void;
  /** Mark the open guide seen, then close it. */
  dismiss: () => void;
  hasSeen: (id: string) => boolean;
  markSeen: (id: string) => void;
  /** Open a feature's guide the first time that feature is used. */
  maybeAutoOpen: (key: FeatureKey) => void;
}

export const useGuides = create<GuidesState>((set, get) => ({
  activeId: null,
  seen: loadSeen(),

  open: (id) => {
    // A manual open is intentional: show it now and drop any pending auto-open.
    if (guideById(id)) {
      clearPending();
      set({ activeId: id });
    }
  },

  close: () => {
    clearPending();
    set({ activeId: null });
  },

  dismiss: () => {
    const id = get().activeId;
    if (id) get().markSeen(id);
    clearPending();
    set({ activeId: null });
  },

  hasSeen: (id) => get().seen.has(id),

  markSeen: (id) => {
    if (get().seen.has(id)) return;
    const seen = new Set(get().seen);
    seen.add(id);
    persistSeen(seen);
    set({ seen });
  },

  maybeAutoOpen: (key) => {
    // Don't interrupt an open guide or double-schedule; only auto-show once.
    if (get().activeId || pendingTimer) return;
    const guide = guideForFeature(key);
    if (!guide || get().seen.has(guide.id)) return;
    // Wait a beat so the guide doesn't look click-triggered (it fades in).
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      // Re-check: a guide may have opened, or this one been seen, meanwhile.
      if (get().activeId || get().seen.has(guide.id)) return;
      set({ activeId: guide.id });
    }, AUTO_OPEN_DELAY_MS);
  },
}));
