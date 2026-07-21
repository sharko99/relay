// Promo scenes: each stages one part of the app through the real stores (and
// the occasional DOM click for component-local state like tab switches).
// The driver (render.mjs) reloads the page between scenes, waits for boot,
// runs one scene, and screenshots the viewport.
import { useRoutines } from '@/stores/routines';
import { useRun } from '@/stores/run';
import { useUI } from '@/stores/ui';
import { useVaults } from '@/stores/vaults';
import { useWebhook } from '@/stores/webhook';
import { useWorkspace } from '@/stores/workspace';
import { LAUNCH_PATH, LAUNCH_PLAN, ROOT } from './demo';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(pred: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await sleep(50);
  }
}

/** Click the first button-ish element whose trimmed text equals `label`. */
function clickText(label: string, scope: ParentNode = document): void {
  const nodes = scope.querySelectorAll<HTMLElement>('button, [role="tab"], [role="button"]');
  for (const el of nodes) {
    if (el.textContent?.trim() === label) {
      el.click();
      return;
    }
  }
  console.warn('[promo] no clickable element labelled', label);
}

/** Write into a React-controlled input so its onChange fires. */
function setInput(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** The canvas scroll container (RoutineCanvas scrollRef). */
const canvasEl = () => document.querySelector<HTMLElement>('.select-none.overflow-auto');

/** Zoom the canvas by driving its real ctrl+wheel handler, anchored center. */
async function zoomCanvas(factor: number): Promise<void> {
  const el = canvasEl();
  if (!el) return;
  const rect = el.getBoundingClientRect();
  el.dispatchEvent(
    new WheelEvent('wheel', {
      ctrlKey: true,
      deltaY: -Math.log(factor) / 0.002,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
      bubbles: true,
      cancelable: true,
    }),
  );
  await sleep(200);
}

/** Center the canvas viewport on the step card with this exact name. */
function centerOnStep(name: string): void {
  const scope = canvasEl();
  if (!scope) return;
  const hits = [...scope.querySelectorAll<HTMLElement>('span, div')].filter(
    (el) => el.textContent?.trim() === name,
  );
  const node = hits.at(-1);
  if (!node) return;
  // Scroll the canvas only — scrollIntoView would also drag every scrollable
  // ancestor (the shot shell overflows once its background is scaled up).
  const r = node.getBoundingClientRect();
  const c = scope.getBoundingClientRect();
  scope.scrollLeft += r.left + r.width / 2 - (c.left + c.width / 2);
  scope.scrollTop += r.top + r.height / 2 - (c.top + c.height / 2);
}

const expandTree = (dirs: string[]) =>
  useWorkspace.setState((s) => ({
    expanded: {
      ...s.expanded,
      ...Object.fromEntries(dirs.map((d) => [`${ROOT}/requests/${d}`, true])),
    },
  }));

async function openRequestByName(name: string): Promise<void> {
  const find = (nodes: ReturnType<typeof useWorkspace.getState>['tree']): string | null => {
    for (const n of nodes) {
      if (n.kind === 'request' && n.name === name) return n.path;
      if (n.kind === 'folder') {
        const hit = find(n.children);
        if (hit) return hit;
      }
    }
    return null;
  };
  const path = find(useWorkspace.getState().tree);
  if (!path) throw new Error(`No request named ${name}`);
  await useWorkspace.getState().selectRequest(path);
  await waitFor(() => useWorkspace.getState().openRequest != null);
  // The response pane hydrates itself from history; wait for it.
  await sleep(400);
}

export interface Scene {
  bg: number;
  theme?: 'light' | 'dark';
  run: () => Promise<void>;
}

export const SCENES: Record<string, Scene> = {
  'request-editor': {
    bg: 1,
    run: async () => {
      expandTree(['missions', 'telemetry']);
      await openRequestByName('Mission detail');
    },
  },

  'request-editor-light': {
    bg: 9,
    theme: 'light',
    run: async () => {
      expandTree(['missions', 'telemetry']);
      await openRequestByName('Mission detail');
    },
  },

  graphql: {
    bg: 6,
    run: async () => {
      expandTree(['missions']);
      await openRequestByName('Mission graph');
      clickText('Body');
      await sleep(250);
    },
  },

  'routine-canvas': {
    bg: 11,
    run: async () => {
      await useRoutines.getState().open(LAUNCH_PATH);
      // latest_routine_run hydrates the report; give the canvas a beat.
      await sleep(500);
      await zoomCanvas(0.8);
      centerOnStep('Go for burn');
      await sleep(200);
    },
  },

  'routine-run': {
    bg: 4,
    run: async () => {
      await useRoutines.getState().open(LAUNCH_PATH);
      await sleep(400);
      useRun.setState({
        running: true,
        report: null,
        error: null,
        plan: LAUNCH_PLAN,
        pendingPrompt: null,
        live: {
          's-auth': 'succeeded',
          's-token': 'succeeded',
          's-create': 'succeeded',
          's-assert': 'succeeded',
          's-poll': 'running',
        },
      });
      await zoomCanvas(0.72);
      centerOnStep('Poll telemetry');
      await sleep(300);
    },
  },

  'find-replace': {
    bg: 12,
    run: async () => {
      await useRoutines.getState().open(LAUNCH_PATH);
      await sleep(400);
      await zoomCanvas(0.8);
      centerOnStep('Poll telemetry');
      useRoutines.getState().setSearchOpen(true);
      await sleep(200);
      const input = document.querySelector<HTMLInputElement>(
        'input[placeholder="Find in routine…"]',
      );
      if (input) {
        setInput(input, 'telemetry');
        input.focus();
      }
      await sleep(300);
    },
  },

  'command-palette': {
    bg: 5,
    run: async () => {
      expandTree(['missions', 'telemetry']);
      await openRequestByName('Mission detail');
      useUI.getState().openPalette();
      await sleep(300);
    },
  },

  'vault-editor': {
    bg: 7,
    run: async () => {
      useVaults.getState().openEditor();
      await sleep(500);
    },
  },

  'vault-oauth': {
    bg: 3,
    run: async () => {
      useVaults.getState().openEditor();
      await sleep(500);
      clickText('OAuth');
      await sleep(400);
    },
  },

  'webhook-inbox': {
    bg: 2,
    run: async () => {
      await useWebhook.getState().openPanel();
      await waitFor(() => useWebhook.getState().captures.length > 0);
      useWebhook.setState({ selectedId: 'wh-1', armed: true, status: 'listening' });
      await sleep(300);
    },
  },

  'settings-network': {
    bg: 8,
    run: async () => {
      useUI.getState().openSettings('network');
      await sleep(400);
    },
  },

  cookies: {
    bg: 10,
    run: async () => {
      expandTree(['missions']);
      await openRequestByName('List missions');
      useUI.getState().openCookies();
      await sleep(400);
    },
  },
};

export const SCENE_ORDER = Object.keys(SCENES);
