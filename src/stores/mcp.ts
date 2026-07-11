import { create } from 'zustand';
import type { McpResource, McpServerConfig, McpServerInfo, McpTool, McpToolResult } from '@/ipc';
import { commands, unwrap } from '@/ipc';
import { useWorkspace } from './workspace';

function uid() {
  return crypto.randomUUID();
}

interface McpState {
  servers: McpServerConfig[];
  info: Record<string, McpServerInfo>;
  tools: Record<string, McpTool[]>;
  resources: Record<string, McpResource[]>;
  connecting: Record<string, boolean>;
  managerOpen: boolean;

  load: () => Promise<void>;
  persist: (servers: McpServerConfig[]) => Promise<void>;
  addServer: () => Promise<string | null>;
  updateServer: (id: string, patch: Partial<McpServerConfig>) => void;
  removeServer: (id: string) => Promise<void>;
  connect: (id: string) => Promise<void>;
  disconnect: (id: string) => Promise<void>;
  callTool: (id: string, name: string, argsJson: string) => Promise<McpToolResult>;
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

  load: async () => {
    const root = useWorkspace.getState().root;
    if (!root) return;
    set({ servers: unwrap(await commands.listMcpServers(root)) });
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
      name: 'New server',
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

  openManager: () => set({ managerOpen: true }),
  closeManager: () => set({ managerOpen: false }),
}));
