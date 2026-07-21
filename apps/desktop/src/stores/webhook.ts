import { create } from 'zustand';
import { captureToRequest } from '@/features/webhook/captureUtils';
import { tr } from '@/i18n';
import { commands, unwrap, type WebhookCapture, type WebhookConnState } from '@/ipc';
import { useGuides } from './guides';
import { useToast } from './toast';

// The webhook listener: one channel URL per workspace, one inbox. The panel
// is a primary main-area view (like the canvas), not a workspace item — see
// the focus handoff in openPanel and its mirrors in stores/workspace.ts and
// stores/routines.ts. Captures persist in the workspace history DB (written
// Rust-side by the listener task, capped there at 500) and load on first
// panel open.

/** Inbox cap — a spammed public channel must not grow memory unbounded. */
const MAX_CAPTURES = 200;

interface WebhookState {
  /** Whether the panel owns the main view (mutually exclusive with an open
   *  request/routine). Closing the panel does NOT stop the listener. */
  panelOpen: boolean;
  /** User intent: armed survives panel close; only Stop (or quit) clears it. */
  armed: boolean;
  /** Live connection state, streamed from Rust while armed. */
  status: WebhookConnState;
  statusMessage: string | null;
  /** The workspace's channel URL (fetched lazily, minted on first use). */
  url: string | null;
  /** Newest-first inbox. */
  captures: WebhookCapture[];
  /** Whether the persisted inbox has been loaded this session. */
  loaded: boolean;
  selectedId: string | null;
  /** Captures that arrived while the panel was closed (title-bar badge). */
  unread: number;

  openPanel: () => Promise<void>;
  closePanel: () => void;
  togglePanel: () => void;
  arm: () => Promise<void>;
  disarm: () => Promise<void>;
  /** Mint a fresh channel URL (leaked/spammed), re-arming if armed. */
  regenerate: () => Promise<void>;
  select: (id: string | null) => void;
  removeCapture: (id: string) => void;
  clearCaptures: () => void;
  /** Persist a capture as a workspace request and open it in the editor. */
  saveAsRequest: (id: string) => Promise<void>;

  /** Rust event sinks — wired to the specta events in App.tsx. */
  onCapture: (capture: WebhookCapture) => void;
  onStatus: (state: WebhookConnState, message: string | null) => void;
}

/** Fetch (minting on first use) the workspace's channel URL into the store. */
async function ensureUrl(
  set: (partial: Partial<WebhookState>) => void,
  get: () => WebhookState,
): Promise<string | null> {
  const existing = get().url;
  if (existing) return existing;
  const { useWorkspace } = await import('./workspace');
  const root = useWorkspace.getState().root;
  if (!root) return null;
  try {
    const url = unwrap(await commands.webhookChannel(root));
    set({ url });
    return url;
  } catch (e) {
    set({ status: 'error', statusMessage: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

export const useWebhook = create<WebhookState>((set, get) => ({
  panelOpen: false,
  armed: false,
  status: 'idle',
  statusMessage: null,
  url: null,
  captures: [],
  loaded: false,
  selectedId: null,
  unread: 0,

  openPanel: async () => {
    // Take over the main view — close the open request/routine and drop both
    // sidebar selections, so the panel is the sole focus (CLAUDE.md system #1).
    // Dynamic imports: both stores import us for the reverse handoff.
    const { useRoutines } = await import('./routines');
    const { useWorkspace } = await import('./workspace');
    useRoutines.getState().close();
    useWorkspace.setState({
      openRequest: null,
      openPath: null,
      selectedPaths: [],
      anchorPath: null,
    });
    set({ panelOpen: true, unread: 0 });
    useGuides.getState().maybeAutoOpen('webhook');
    void ensureUrl(set, get);
    if (!get().loaded) {
      const root = useWorkspace.getState().root;
      if (root) {
        try {
          const stored = unwrap(await commands.listWebhookCaptures(root, MAX_CAPTURES));
          // Live captures that raced the load win by id (they're newer).
          set((s) => {
            const seen = new Set(s.captures.map((c) => c.id));
            const captures = [...s.captures, ...stored.filter((c) => !seen.has(c.id))]
              .sort((a, b) => b.timestamp - a.timestamp)
              .slice(0, MAX_CAPTURES);
            return { captures, loaded: true };
          });
        } catch {
          // History unavailable; the live inbox still works.
        }
      }
    }
  },

  closePanel: () => set({ panelOpen: false, unread: 0 }),

  togglePanel: () => {
    if (get().panelOpen) get().closePanel();
    else void get().openPanel();
  },

  arm: async () => {
    const url = await ensureUrl(set, get);
    if (!url) return;
    const { useWorkspace } = await import('./workspace');
    const root = useWorkspace.getState().root;
    if (!root) return;
    set({ armed: true });
    await commands.webhookArm(root, url);
  },

  disarm: async () => {
    set({ armed: false, status: 'idle', statusMessage: null });
    await commands.webhookDisarm();
  },

  regenerate: async () => {
    const { useWorkspace } = await import('./workspace');
    const root = useWorkspace.getState().root;
    if (!root) return;
    const wasArmed = get().armed;
    if (wasArmed) await commands.webhookDisarm();
    try {
      const url = unwrap(await commands.webhookRegenerate(root));
      set({ url });
      if (wasArmed) await commands.webhookArm(root, url);
      useToast.getState().show({ message: tr().integrations.webhook.newUrlToast });
    } catch (e) {
      set({ status: 'error', statusMessage: e instanceof Error ? e.message : String(e) });
    }
  },

  select: (id) => set({ selectedId: id }),

  removeCapture: (id) => {
    set((s) => {
      const index = s.captures.findIndex((c) => c.id === id);
      const captures = s.captures.filter((c) => c.id !== id);
      // Keep the cursor useful: fall to the next row, then the previous.
      const selectedId =
        s.selectedId === id
          ? (captures[index]?.id ?? captures[index - 1]?.id ?? null)
          : s.selectedId;
      return { captures, selectedId };
    });
    void (async () => {
      const { useWorkspace } = await import('./workspace');
      const root = useWorkspace.getState().root;
      if (root) await commands.deleteWebhookCapture(root, id).catch(() => {});
    })();
  },

  clearCaptures: () => {
    set({ captures: [], selectedId: null, unread: 0 });
    void (async () => {
      const { useWorkspace } = await import('./workspace');
      const root = useWorkspace.getState().root;
      if (root) await commands.clearWebhookCaptures(root).catch(() => {});
    })();
  },

  saveAsRequest: async (id) => {
    const capture = get().captures.find((c) => c.id === id);
    if (!capture) return;
    const { useWorkspace } = await import('./workspace');
    const ws = useWorkspace.getState();
    if (!ws.root) return;
    // Paste writes the complete node in one command (and one undo step);
    // the id is re-minted Rust-side, the name settles against siblings.
    const node = {
      schemaVersion: 1,
      id: '',
      name: 'Webhook capture',
      request: captureToRequest(capture),
    };
    const created = unwrap(await commands.pasteRequest(`${ws.root}/requests`, node));
    await ws.reload();
    // Opening the saved request hands the main view over (and closes us).
    await ws.selectRequest(created.path);
  },

  onCapture: (capture) =>
    set((s) => ({
      captures: [capture, ...s.captures].slice(0, MAX_CAPTURES),
      unread: s.panelOpen ? s.unread : s.unread + 1,
      // First arrival while the panel is watching selects itself.
      selectedId: s.selectedId ?? (s.panelOpen ? capture.id : null),
    })),

  onStatus: (state, message) => {
    // Late events from a replaced/stopped session must not clobber the
    // current one: armed ignores stray `idle`s, disarmed ignores the rest.
    if (get().armed ? state === 'idle' : state !== 'idle') return;
    set({ status: state, statusMessage: message });
  },
}));
