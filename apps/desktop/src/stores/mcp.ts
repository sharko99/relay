import { create } from 'zustand';
import { tr } from '@/i18n';
import type {
  McpResource,
  McpServeConfig,
  McpServerConfig,
  McpServerInfo,
  McpTool,
  McpToolResult,
} from '@/ipc';
import { commands, unwrap } from '@/ipc';
import { useGuides } from './guides';
import { useToast } from './toast';
import { activeEnv, useVaults } from './vaults';
import { useWorkspace } from './workspace';

function uid() {
  return crypto.randomUUID();
}

const DEFAULT_SERVE: Required<McpServeConfig> = { enabled: false, port: 7352 };

function normalizeServe(config: McpServeConfig): Required<McpServeConfig> {
  return { ...DEFAULT_SERVE, ...config };
}

interface McpState {
  servers: McpServerConfig[];
  info: Record<string, McpServerInfo>;
  tools: Record<string, McpTool[]>;
  resources: Record<string, McpResource[]>;
  connecting: Record<string, boolean>;
  managerOpen: boolean;
  /** Relay's own MCP server (agents connect to Relay). */
  serve: Required<McpServeConfig>;
  serveRunning: boolean;

  load: () => Promise<void>;
  persist: (servers: McpServerConfig[]) => Promise<void>;
  addServer: () => Promise<string | null>;
  updateServer: (id: string, patch: Partial<McpServerConfig>) => void;
  removeServer: (id: string) => Promise<void>;
  connect: (id: string) => Promise<void>;
  disconnect: (id: string) => Promise<void>;
  callTool: (id: string, name: string, argsJson: string) => Promise<McpToolResult>;
  setServeEnabled: (enabled: boolean) => Promise<void>;
  openManager: () => void;
  closeManager: () => void;
}

export const useMcp = create<McpState>((set, get) => ({
  servers: [],
  info: {},
  tools: {},
  resources: {},
  connecting: {},
  managerOpen: false,
  serve: DEFAULT_SERVE,
  serveRunning: false,

  load: async () => {
    const root = useWorkspace.getState().root;
    if (!root) return;
    const servers = unwrap(await commands.listMcpServers(root));
    const serve = normalizeServe(unwrap(await commands.mcpServeConfig(root)));
    let serveRunning = false;
    if (serve.enabled) {
      // Start replaces a server left over from a previous workspace and keeps
      // one already serving this root, so a reload is always safe.
      try {
        unwrap(await commands.mcpServeStart(root, serve.port, activeEnv()));
        serveRunning = true;
      } catch (e) {
        useToast.getState().show({
          message: tr().integrations.mcp.serveFailed(e instanceof Error ? e.message : String(e)),
        });
      }
    } else {
      await commands.mcpServeStop();
    }
    set({ servers, serve, serveRunning });
  },

  persist: async (servers) => {
    const root = useWorkspace.getState().root;
    if (!root) return;
    set({ servers });
    unwrap(await commands.saveMcpServers(root, servers));
  },

  addServer: async () => {
    const server: McpServerConfig = {
      id: uid(),
      name: tr().integrations.mcp.newServerName,
      command: 'npx',
      args: [],
      env: [],
    };
    await get().persist([...get().servers, server]);
    return server.id;
  },

  updateServer: (id, patch) => {
    const servers = get().servers.map((s) => (s.id === id ? { ...s, ...patch } : s));
    void get().persist(servers);
  },

  removeServer: async (id) => {
    await get().disconnect(id);
    await get().persist(get().servers.filter((s) => s.id !== id));
  },

  connect: async (id) => {
    const config = get().servers.find((s) => s.id === id);
    if (!config) return;
    set((s) => ({ connecting: { ...s.connecting, [id]: true } }));
    try {
      const info = unwrap(await commands.mcpConnect(config));
      const tools = info.hasTools ? unwrap(await commands.mcpListTools(id)) : [];
      const resources = info.hasResources ? unwrap(await commands.mcpListResources(id)) : [];
      set((s) => ({
        info: { ...s.info, [id]: info },
        tools: { ...s.tools, [id]: tools },
        resources: { ...s.resources, [id]: resources },
      }));
    } finally {
      set((s) => ({ connecting: { ...s.connecting, [id]: false } }));
    }
  },

  disconnect: async (id) => {
    try {
      unwrap(await commands.mcpDisconnect(id));
    } catch {
      // already gone
    }
    set((s) => {
      const info = { ...s.info };
      delete info[id];
      return { info };
    });
  },

  callTool: async (id, name, argsJson) => {
    return unwrap(await commands.mcpCallTool(id, name, argsJson));
  },

  setServeEnabled: async (enabled) => {
    const root = useWorkspace.getState().root;
    if (!root) return;
    const serve = { ...get().serve, enabled };
    unwrap(await commands.mcpSetServeConfig(root, serve));
    if (!enabled) {
      await commands.mcpServeStop();
      set({ serve, serveRunning: false });
      return;
    }
    try {
      unwrap(await commands.mcpServeStart(root, serve.port, activeEnv()));
      set({ serve, serveRunning: true });
    } catch (e) {
      set({ serve, serveRunning: false });
      useToast.getState().show({
        message: tr().integrations.mcp.serveFailed(e instanceof Error ? e.message : String(e)),
      });
    }
  },

  openManager: () => {
    useGuides.getState().maybeAutoOpen('mcp');
    set({ managerOpen: true });
  },
  closeManager: () => set({ managerOpen: false }),
}));

// Tool calls resolve against the environment selected in the title bar.
useVaults.subscribe((state, prev) => {
  if (
    state.activeVaultPath === prev.activeVaultPath &&
    state.activeVariantId === prev.activeVariantId
  ) {
    return;
  }
  if (useMcp.getState().serveRunning) void commands.mcpServeSetEnv(activeEnv());
});
