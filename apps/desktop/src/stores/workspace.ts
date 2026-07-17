import { create } from 'zustand';
import type { HttpRequest, RequestNode, TreeNode, Workspace, WorkspaceInfo } from '@/ipc';
import { commands, unwrap } from '@/ipc';
import {
  baseOf,
  childrenOf,
  dirOf,
  findLeafById,
  findNode,
  movesRemapper,
  pathRemapper,
  remapPaths,
  targetPaths,
} from './tree';
import { useWebhook } from './webhook';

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
  /** After an undo/redo rewrote files: follow the open request's id to its
   *  current path (or close if gone) and drop dead selection paths. */
  reconcile: () => Promise<void>;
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

  reconcile: async () => {
    const { tree, openPath, openRequest } = get();
    const live = (p: string | null) => p != null && findNode(tree, p) != null;
    set((s) => ({
      selectedPaths: s.selectedPaths.filter(live),
      anchorPath: live(s.anchorPath) ? s.anchorPath : null,
      renamingPath: live(s.renamingPath) ? s.renamingPath : null,
    }));
    if (!openPath || !openRequest) return;
    if (live(openPath)) {
      await get().refreshOpen();
      return;
    }
    const relocated = findLeafById(tree, openRequest.id);
    if (relocated) {
      set({ openPath: relocated.path });
      await get().refreshOpen();
    } else {
      set({ openPath: null, openRequest: null, dirty: false });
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
    // One command, one undo transaction; invalid moves (a folder into its
    // own subtree) are skipped Rust-side and simply absent from the result.
    const moves = unwrap(await commands.moveNodes(roots, newParentDir));
    await get().reload();
    set((s) => ({ ...remapPaths(s, movesRemapper(moves)), dropTarget: null }));
  },

  reorder: async (dragged, target, pos) => {
    const clear = { dropTarget: null, reorderTarget: null };
    if (dragged === target) {
      set(clear);
      return;
    }
    const dir = dirOf(target);
    // Crossing directories: move first, then place at the drop position.
    let moved = dragged;
    if (dirOf(dragged) !== dir) {
      const [move] = unwrap(await commands.moveNodes([dragged], dir));
      if (!move) {
        // Invalid move (e.g. folder into its own subtree) — leave things as-is.
        set(clear);
        return;
      }
      moved = move.to;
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
    // One command, one undo transaction; vanished sources are skipped Rust-side.
    const created = unwrap(await commands.duplicateRequests(roots)).map((c) => c.path);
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
    // One command, one undo transaction, one reference-detach pass.
    unwrap(await commands.deleteNodes(root, roots));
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
