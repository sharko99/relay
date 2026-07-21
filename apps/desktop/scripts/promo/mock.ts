// Browser-side Tauri shim for the promo harness. Installs a fake
// `window.__TAURI_INTERNALS__` whose invoke() routes every command from
// src/ipc/bindings.ts to the demo fixtures, so the real <App/> runs unmodified
// in Chrome. Import this module before anything that touches '@/ipc'.
import * as demo from './demo';

type Callback = (payload: unknown) => void;

const callbacks = new Map<number, Callback>();
let nextCallbackId = 1;

// event name → set of handler callback ids (plugin:event|listen registrations)
const eventHandlers = new Map<string, Set<number>>();
let nextEventId = 1;
const eventIds = new Map<number, { event: string; handler: number }>();

/** Fire a Tauri event into the app (names are kebab-case, see bindings.ts). */
export function emitEvent(event: string, payload: unknown): void {
  const ids = eventHandlers.get(event);
  if (!ids) return;
  for (const id of ids) callbacks.get(id)?.({ event, id, payload });
}

// Channels arrive as live objects (no serialization in the shim), so message
// them through their transformCallback id. Indexes must be sequential per
// channel — the Channel class buffers out-of-order messages.
const channelIndexes = new WeakMap<object, number>();
function pushChannel(channel: { id: number }, message: unknown): void {
  const index = channelIndexes.get(channel) ?? 0;
  channelIndexes.set(channel, index + 1);
  callbacks.get(channel.id)?.({ message, index });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Replay a canned report through the run channels like a real run. */
async function simulateRun(args: {
  routine: { id: string };
  onProgress: { id: number };
}): Promise<unknown> {
  const report = demo.latestRun(args.routine.id) ?? { ok: true, error: null, steps: [] };
  for (const step of report.steps) {
    if (step.state === 'skipped') {
      pushChannel(args.onProgress, { stepId: step.stepId, state: 'skipped' });
      continue;
    }
    pushChannel(args.onProgress, { stepId: step.stepId, state: 'running' });
    await sleep(Math.min(step.durationMs ?? 120, 450) + 120);
    pushChannel(args.onProgress, { stepId: step.stepId, state: step.state });
  }
  return report;
}

// biome-ignore lint/suspicious/noExplicitAny: untyped IPC boundary
type Handler = (args: any) => unknown | Promise<unknown>;

// `?locale=fr` renders the harness in French (persisted choice mock).
const LOCALE = new URLSearchParams(window.location.search).get('locale') ?? 'en';

const handlers: Record<string, Handler> = {
  // shell / app
  app_info: () => demo.APP_INFO,
  app_language: () => LOCALE,
  set_app_language: () => null,
  ai_available: () => true,
  ai_suggest_name: () => null,
  claude_available: () => true,
  available_editors: () => ['Visual Studio Code', 'Zed', 'Cursor'],
  available_terminals: () => [
    { id: 'terminal', name: 'Terminal' },
    { id: 'iterm', name: 'iTerm2' },
  ],
  reveal_in_finder: () => null,
  open_in_editor: () => null,
  undo_status: () => demo.UNDO_STATUS,
  undo: () => ({ label: 'Edit Mission detail' }),
  redo: () => {
    throw { kind: 'io', message: 'Nothing to redo' };
  },

  // workspace + requests
  open_default_workspace: () => demo.workspace(),
  open_workspace: () => demo.workspace(),
  load_workspace: () => demo.workspace(),
  list_workspaces: () => demo.WORKSPACES,
  forget_workspace: () => demo.WORKSPACES,
  read_request: ({ path }) => demo.requestAt(path),
  save_request: () => null,
  list_history: ({ requestId, limit }) => demo.historySummaries(requestId, limit),
  get_history_entry: ({ id }) => demo.historyEntry(id),
  clear_history: () => null,
  record_response: ({ requestId, request, response }) => ({
    id: `live-${nextEventId++}`,
    requestId,
    ts: Date.now(),
    method: request.method,
    url: response.finalUrl,
    status: response.status,
    statusText: response.statusText,
    durationMs: response.timing.totalMs,
    sizeBytes: response.sizeBytes,
  }),

  // sending
  send_request: async ({ request }) => {
    await sleep(420);
    return demo.responseFor(request);
  },
  cancel_send: () => undefined,
  export_curl: ({ request }) => `curl -X ${request.method} '${request.url}'`,
  import_curl: () => {
    throw { kind: 'invalidRequest', message: 'Not a curl command' };
  },
  inspect_body_file: () => ({
    fileName: 'payload.json',
    exists: true,
    isDir: false,
    sizeBytes: 2048,
    modifiedMs: Date.now(),
    contentType: 'application/json',
  }),
  introspect_graphql: () => {
    throw { kind: 'network', message: 'Introspection unavailable in the demo' };
  },

  // vaults + oauth
  list_vaults: () => demo.VAULTS,
  read_vault: ({ path }) => demo.vaultAt(path),
  save_vault: ({ path, vault }) => ({ path, vault }),
  create_vault: ({ root, name }) => ({
    path: `${root}/vaults/${name}.vault.yaml`,
    vault: { schemaVersion: 1, id: `vault-${name}`, name, variants: [], keys: [] },
  }),
  set_secret: () => null,
  delete_secret: () => null,
  demote_secret_key: ({ vaultPath, vault }) => ({ path: vaultPath, vault }),
  reveal_secret: () => 'nbl_live_9r4Tq81xWkCd',
  resolve_env_preview: ({ variant }) => demo.envPreview(variant),
  oauth_status: () => demo.OAUTH_STATUS,
  oauth_begin: () => null,
  oauth_cancel: () => undefined,
  oauth_clear: () => null,

  // routines + runs
  list_routines: () => demo.ROUTINE_TREE,
  read_routine: ({ path }) => demo.routineAt(path),
  save_routine: ({ path, routine }) => ({ routine, path }),
  latest_routine_run: ({ routineId }) => demo.latestRun(routineId),
  save_routine_run: () => null,
  run_routine: simulateRun,
  run_routine_steps: simulateRun,
  cancel_run: () => undefined,
  submit_run_input: () => undefined,

  // mcp
  list_mcp_servers: () => demo.MCP_SERVERS,
  save_mcp_servers: () => null,
  mcp_serve_config: () => demo.MCP_SERVE,
  mcp_set_serve_config: () => null,
  mcp_serve_start: ({ port }) => port,
  mcp_serve_stop: () => undefined,
  mcp_serve_status: () => ({ running: true, port: demo.MCP_SERVE.port ?? 4823 }),
  mcp_serve_set_env: () => null,
  mcp_is_connected: () => false,
  mcp_connect: ({ config }) => ({
    name: config.name,
    version: '1.2.0',
    protocolVersion: '2025-06-18',
    hasTools: true,
    hasResources: false,
  }),
  mcp_disconnect: () => null,
  mcp_list_tools: () => [],
  mcp_list_resources: () => [],

  // webhook listener
  webhook_channel: () => demo.WEBHOOK_URL,
  webhook_regenerate: () => demo.WEBHOOK_URL,
  webhook_arm: () => {
    setTimeout(() => emitEvent('webhook-status', { state: 'listening', message: null }), 60);
    return undefined;
  },
  webhook_disarm: () => undefined,
  list_webhook_captures: () => demo.WEBHOOK_CAPTURES,
  delete_webhook_capture: () => null,
  clear_webhook_captures: () => null,

  // network + cookies
  network_settings: () => demo.NETWORK,
  save_network_proxy: () => null,
  save_client_cert: () => 'cc-1',
  delete_client_cert: () => null,
  save_extra_ca_certs: () => null,
  save_network_dns: () => null,
  list_cookies: () => demo.COOKIES,
  delete_cookie: () => undefined,
  clear_cookies: () => undefined,

  // misc file plumbing
  dragged_file_paths: () => [],

  // plugins
  'plugin:event|listen': ({ event, handler }) => {
    let set = eventHandlers.get(event);
    if (!set) {
      set = new Set();
      eventHandlers.set(event, set);
    }
    set.add(handler);
    const id = nextEventId++;
    eventIds.set(id, { event, handler });
    return id;
  },
  'plugin:event|unlisten': ({ eventId }) => {
    const reg = eventIds.get(eventId);
    if (reg) {
      eventHandlers.get(reg.event)?.delete(reg.handler);
      eventIds.delete(eventId);
    }
    return undefined;
  },
  'plugin:event|emit': ({ event, payload }) => {
    emitEvent(event, payload);
    return undefined;
  },
  'plugin:dialog|open': () => null,
  'plugin:dialog|save': () => null,
};

interface TauriInternals {
  invoke: (cmd: string, args?: unknown, options?: unknown) => Promise<unknown>;
  transformCallback: (cb: Callback, once?: boolean) => number;
  unregisterCallback: (id: number) => void;
  metadata: { currentWindow: { label: string }; currentWebview: { label: string } };
}

declare global {
  interface Window {
    __TAURI_INTERNALS__: TauriInternals;
    __promoEmit: typeof emitEvent;
  }
}

window.__TAURI_INTERNALS__ = {
  invoke: async (cmd, args = {}) => {
    const handler = handlers[cmd];
    if (!handler) {
      console.warn('[promo-mock] unhandled command:', cmd, args);
      return null;
    }
    return handler(args);
  },
  transformCallback: (cb, once = false) => {
    const id = nextCallbackId++;
    callbacks.set(id, (payload) => {
      cb(payload);
      if (once) callbacks.delete(id);
    });
    return id;
  },
  unregisterCallback: (id) => callbacks.delete(id),
  metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
};

window.__promoEmit = emitEvent;

// Seed persisted UI state (unless the driver planted its own values): dark
// theme, every guide already seen (no auto-open over the shots), Production
// as the active environment.
const seed = (key: string, value: string) => {
  if (localStorage.getItem(key) == null) localStorage.setItem(key, value);
};
seed('relay.theme', 'dark');
seed(
  'relay.guidesSeen',
  JSON.stringify([
    'welcome',
    'command-palette',
    'workspace',
    'sending-requests',
    'params-headers-body',
    'authentication',
    'references',
    'responses',
    'cookies',
    'routines-intro',
    'routine-steps',
    'routine-conditions',
    'running-routines',
    'vaults',
    'secrets',
    'webhook-listener',
    'mcp',
    'importing',
    'exporting',
    'network',
    'shortcuts-theme',
  ]),
);
seed('relay.activeVaultPath', demo.VAULT_PATH);
seed('relay.activeVariantId', 'prod');
