import { create } from 'zustand';
import type { HttpRequest, RequestNode, TreeNode, Workspace, WorkspaceInfo } from '@/ipc';
import { commands, unwrap } from '@/ipc';
import { useWebhook } from './webhook';

/** Walk the tree, returning the first node whose path matches. */
function findNode(tree: TreeNode[], path: string): TreeNode | null {
  for (const node of tree) {
    if (node.path === path) return node;
    if (node.kind === 'folder') {
      const hit = findNode(node.children, path);
      if (hit) return hit;
    }
  }
  return null;
}

const dirOf = (p: string) => p.slice(0, p.lastIndexOf('/'));
const baseOf = (p: string) => p.slice(p.lastIndexOf('/') + 1);

/** Path remapper for a node that moved from `from` to `to` — covers the node
 *  itself and, for folders, everything underneath it. */
const pathRemapper = (from: string, to: string) => (p: string | null) =>
  p === from ? to : p?.startsWith(`${from}/`) ? to + p.slice(from.length) : p;

/** Apply a remapper to the expanded-folders map so open folders stay open. */
function remapExpanded(
  expanded: Record<string, boolean>,
  remap: (p: string | null) => string | null,
): Record<string, boolean> {
  return Object.fromEntries(Object.entries(expanded).map(([k, v]) => [remap(k) ?? k, v]));
}

/** The path-holding fields a move/rename must remap, as one object to spread
 *  into the state update (shared by moveNode / reorder / commitRename). */
function remapPaths(
  s: Pick<WorkspaceState, 'selectedPaths' | 'anchorPath' | 'openPath' | 'expanded'>,
  remap: (p: string | null) => string | null,
) {
  return {
    selectedPaths: s.selectedPaths.map((p) => remap(p) ?? p),
    anchorPath: remap(s.anchorPath),
    openPath: remap(s.openPath),
    expanded: remapExpanded(s.expanded, remap),
  };
}

/** Normalize a one-or-many path argument to a de-duplicated top-level set —
 *  a folder already carries its descendants, so operating on both would
 *  double-act (and error). */
function targetPaths(target: string | string[]): string[] {
  const paths = typeof target === 'string' ? [target] : target;
  return paths.filter((p) => !paths.some((q) => q !== p && p.startsWith(`${q}/`)));
}

/** The displayed children of a directory (top level = the tree itself). */
function childrenOf(tree: TreeNode[], dir: string, requestsRoot: string): TreeNode[] {
  if (dir === requestsRoot) return tree;
  const node = findNode(tree, dir);
  return node?.kind === 'folder' ? node.children : [];
}

/** Immutably patch the matching node; returns a new tree. */
function patchNode(
  tree: TreeNode[],
  path: string,
  patch: (node: TreeNode) => TreeNode,
): TreeNode[] {
  return tree.map((node) => {
    if (node.path === path) return patch(node);
    if (node.kind === 'folder') {
      return { ...node, children: patchNode(node.children, path, patch) };
    }
    return node;
  });
}

interface WorkspaceState {
  root: string | null;
  name: string;
  tree: TreeNode[];
  /** Known workspaces for the switcher (most-recently-opened first). */
  workspaces: WorkspaceInfo[];
  expanded: Record<string, boolean>;

  /** Sidebar tree multi-selection (requests/folders), display order. */
  selectedPaths: string[];
  /** Shift-range anchor for the tree selection. */
  anchorPath: string | null;
  openPath: string | null;
  openRequest: RequestNode | null;
  /** True when `openRequest` has unsaved edits awaiting the debounced save. */
  dirty: boolean;

  /** Path of the row currently in inline-rename mode, if any. */
  renamingPath: string | null;
  /** Folder path currently hovered as a drag drop target, if any. */
  dropTarget: string | null;
  /** Row edge currently hovered as a reorder drop target, if any. */
  reorderTarget: { path: string; pos: 'before' | 'after' } | null;

  init: () => Promise<void>;
  reload: () => Promise<void>;
  /** Refresh the recent-workspaces list backing the switcher. */
  loadWorkspaces: () => Promise<void>;
  /** Open another workspace root (scaffolds if empty), replacing this one.
   *  Callers must re-hydrate the other domains — see features/shell/session. */
  switchTo: (root: string) => Promise<void>;
  /** Re-read the open request from disk (⌘R, or an external edit). */
  refreshOpen: () => Promise<void>;
  selectRequest: (path: string) => Promise<void>;
  toggleFolder: (path: string) => void;

  patchOpenRequest: (request: HttpRequest) => void;
  saveOpen: () => Promise<void>;

  createRequest: (parentDir?: string) => Promise<void>;
  createFolder: (parentDir?: string) => Promise<void>;
  /** Move one or many nodes into `newParentDir`. */
  moveNode: (target: string | string[], newParentDir: string) => Promise<void>;
  reorder: (draggedPath: string, targetPath: string, pos: 'before' | 'after') => Promise<void>;
  setDropTarget: (path: string | null) => void;
  setReorderTarget: (target: { path: string; pos: 'before' | 'after' } | null) => void;
  beginRename: (path: string) => void;
  commitRename: (path: string, name: string) => Promise<void>;
  cancelRename: () => void;
  /** Duplicate one or many nodes; a single copy opens, several stay selected. */
  duplicate: (target: string | string[]) => Promise<void>;
  /** Delete one or many nodes (folders carry their contents). */
  remove: (target: string | string[]) => Promise<void>;
}

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  root: null,
  name: 'Relay',
  tree: [],
  workspaces: [],
  expanded: {},
  selectedPaths: [],
  anchorPath: null,
  openPath: null,
  openRequest: null,
  dirty: false,
  renamingPath: null,
  dropTarget: null,
  reorderTarget: null,

  init: async () => {
    const ws: Workspace = unwrap(await commands.openDefaultWorkspace());
    set({ root: ws.root, name: ws.name, tree: ws.tree });
  },

  reload: async () => {
    const { root } = get();
    if (!root) return;
    const ws: Workspace = unwrap(await commands.loadWorkspace(root));
    set({ name: ws.name, tree: ws.tree });
  },

  loadWorkspaces: async () => {
    set({ workspaces: await commands.listWorkspaces() });
  },

  switchTo: async (root) => {
    const ws: Workspace = unwrap(await commands.openWorkspace(root));
    // Everything path-bound to the old root is dropped; the open request and
    // tree selection reset (the routine/run state is cleared by the caller).
    set({
      root: ws.root,
      name: ws.name,
      tree: ws.tree,
      expanded: {},
      selectedPaths: [],
      anchorPath: null,
      openPath: null,
      openRequest: null,
      dirty: false,
      renamingPath: null,
      dropTarget: null,
      reorderTarget: null,
    });
  },

  refreshOpen: async () => {
    const { openPath } = get();
    if (!openPath) return;
    try {
      const node: RequestNode = unwrap(await commands.readRequest(openPath));
      set({ openRequest: node, dirty: false });
    } catch {
      // File vanished (deleted externally) — keep the in-memory copy.
    }
  },

  selectRequest: async (path) => {
    // Opening a request takes over the main view and the focus — the routine
    // (and its node selection) closes, as does the webhook panel. Dynamic
    // import: routines imports us.
    (await import('./routines')).useRoutines.getState().close();
    useWebhook.getState().closePanel();
    set({ selectedPaths: [path], anchorPath: path });
    const node: RequestNode = unwrap(await commands.readRequest(path));
    set({ openPath: path, openRequest: node, dirty: false });
  },

  toggleFolder: (path) => set((s) => ({ expanded: { ...s.expanded, [path]: !s.expanded[path] } })),

  patchOpenRequest: (request) =>
    set((s) => (s.openRequest ? { openRequest: { ...s.openRequest, request }, dirty: true } : s)),

  saveOpen: async () => {
    const { openPath, openRequest, dirty } = get();
    if (!openPath || !openRequest || !dirty) return;
    unwrap(await commands.saveRequest(openPath, openRequest));
    set({ dirty: false });
    // Keep the sidebar method badge in sync without a full reload.
    set((s) => ({
      tree: patchNode(s.tree, openPath, (node) =>
        node.kind === 'request' ? { ...node, method: openRequest.request.method } : node,
      ),
    }));
  },

  createRequest: async (parentDir) => {
    const { root } = get();
    if (!root) return;
    const dir = parentDir ?? `${root}/requests`;
    const created = unwrap(await commands.createRequest(dir, 'Untitled'));
    if (parentDir) set((s) => ({ expanded: { ...s.expanded, [parentDir]: true } }));
    await get().reload();
    useWebhook.getState().closePanel();
    set({
      selectedPaths: [created.path],
      anchorPath: created.path,
      openPath: created.path,
      openRequest: created.node,
      dirty: false,
      renamingPath: created.path,
    });
  },

  createFolder: async (parentDir) => {
    const { root } = get();
    if (!root) return;
    const dir = parentDir ?? `${root}/requests`;
    const path = unwrap(await commands.createFolder(dir, 'New Folder'));
    if (parentDir) set((s) => ({ expanded: { ...s.expanded, [parentDir]: true } }));
    await get().reload();
    set({ selectedPaths: [path], anchorPath: path, renamingPath: path });
  },

  moveNode: async (target, newParentDir) => {
    const roots = targetPaths(target);
    if (roots.length === 0) return;
    const moves: [string, string][] = [];
    for (const p of roots) {
      try {
        moves.push([p, unwrap(await commands.moveNode(p, newParentDir))]);
      } catch {
        // Invalid move (e.g. a folder into itself/its subtree) — skip it.
      }
    }
    await get().reload();
    const remap = (p: string | null): string | null => {
      if (p == null) return null;
      for (const [from, to] of moves) {
        if (p === from) return to;
        if (p.startsWith(`${from}/`)) return to + p.slice(from.length);
      }
      return p;
    };
    set((s) => ({ ...remapPaths(s, remap), dropTarget: null }));
  },

  reorder: async (dragged, target, pos) => {
    const clear = { dropTarget: null, reorderTarget: null };
    if (dragged === target) {
      set(clear);
      return;
    }
    const dir = dirOf(target);
    try {
      // Crossing directories: move first, then place at the drop position.
      let moved = dragged;
      if (dirOf(dragged) !== dir) {
        moved = unwrap(await commands.moveNode(dragged, dir));
      }
      // The displayed tree already reflects the effective order; rebuild the
      // sibling list around the drop point and persist it wholesale.
      const { tree, root } = get();
      const names = childrenOf(tree, dir, `${root}/requests`)
        .map((n) => baseOf(n.path))
        .filter((n) => n !== baseOf(dragged) && n !== baseOf(moved));
      const at = names.indexOf(baseOf(target));
      const insertAt = at === -1 ? names.length : pos === 'before' ? at : at + 1;
      names.splice(insertAt, 0, baseOf(moved));
      unwrap(await commands.setNodeOrder(dir, names));
      await get().reload();
      if (moved !== dragged) {
        const remap = pathRemapper(dragged, moved);
        set((s) => remapPaths(s, remap));
      }
    } catch {
      // Invalid move (e.g. folder into its own subtree) — leave things as-is.
    }
    set(clear);
  },

  setDropTarget: (path) => set({ dropTarget: path }),
  setReorderTarget: (target) => set({ reorderTarget: target }),

  beginRename: (path) => set({ renamingPath: path }),
  cancelRename: () => set({ renamingPath: null }),

  commitRename: async (path, name) => {
    set({ renamingPath: null });
    const current = findNode(get().tree, path);
    if (current && current.name === name.trim()) return;
    const newPath: string = unwrap(await commands.renameNode(path, name));
    await get().reload();
    // The stored name may differ from the requested one (blank → Untitled,
    // collision suffixes); read it back from the reloaded tree.
    const savedName = findNode(get().tree, newPath)?.name ?? name.trim();
    // Renaming a folder moves everything under it — remap all held paths,
    // exactly like moveNode, or autosaves would write to (and resurrect)
    // the old location.
    const remap = pathRemapper(path, newPath);
    set((s) => ({
      ...remapPaths(s, remap),
      // Keep the in-memory node in sync so the next autosave doesn't write
      // the old name back into the file.
      openRequest:
        s.openPath === path && s.openRequest
          ? { ...s.openRequest, name: savedName }
          : s.openRequest,
    }));
  },

  duplicate: async (target) => {
    const roots = targetPaths(target);
    if (roots.length === 0) return;
    const created: string[] = [];
    for (const p of roots) {
      try {
        created.push(unwrap(await commands.duplicateRequest(p)).path);
      } catch {
        // Skip a node that vanished mid-batch.
      }
    }
    await get().reload();
    // A single copy opens (the familiar ⌘D-on-a-request flow); several stay
    // selected so the next action can target them all.
    if (created.length === 1) {
      await get().selectRequest(created[0]);
    } else if (created.length > 1) {
      set({ selectedPaths: created, anchorPath: created.at(-1) ?? null });
    }
  },

  remove: async (target) => {
    const { root } = get();
    const roots = targetPaths(target);
    if (!root || roots.length === 0) return;
    // Deleting a request detaches routine references into isolated copies
    // (in Rust, against the files) — flush routine edits first so detaching
    // sees current state, then re-read the open routine to pick up any
    // conversions. Dynamic import: the routines store imports this one.
    const routines = (await import('./routines')).useRoutines.getState();
    await routines.save();
    for (const p of roots) {
      try {
        unwrap(await commands.deleteNode(root, p));
      } catch {
        // Already gone (e.g. a parent folder in the same batch removed it).
      }
    }
    await routines.refreshOpen();
    await get().reload();
    set((s) => {
      const gone = (p: string) => roots.some((r) => p === r || p.startsWith(`${r}/`));
      const openCleared = s.openPath != null && gone(s.openPath);
      return {
        selectedPaths: s.selectedPaths.filter((p) => !gone(p)),
        anchorPath: s.anchorPath && gone(s.anchorPath) ? null : s.anchorPath,
        openPath: openCleared ? null : s.openPath,
        openRequest: openCleared ? null : s.openRequest,
      };
    });
  },
}));
