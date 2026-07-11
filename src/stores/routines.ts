import { create } from 'zustand';
import {
  cloneStepWithFreshIds,
  flattenSteps,
  insertStep,
  removeStep,
  seqOfStep,
} from '@/features/routines/ops';
import type { Routine, RoutineConfig, RoutineNode, Step } from '@/ipc';
import { commands, unwrap } from '@/ipc';
import { useWebhook } from './webhook';
import { useWorkspace } from './workspace';

/** Walk the routine tree, returning the first node whose path matches. */
function findNode(tree: RoutineNode[], path: string): RoutineNode | null {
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

/** The path-holding fields a move/rename must remap (the open routine follows
 *  its file, so `openPath` is remapped too). Spread into the state update. */
function remapPaths(
  s: Pick<RoutinesState, 'selectedPaths' | 'anchorPath' | 'openPath' | 'expanded'>,
  remap: (p: string | null) => string | null,
) {
  return {
    selectedPaths: s.selectedPaths.map((p) => remap(p) ?? p),
    anchorPath: remap(s.anchorPath),
    openPath: remap(s.openPath),
    expanded: remapExpanded(s.expanded, remap),
  };
}

/** Normalize a one-or-many path argument to a de-duplicated top-level set — a
 *  folder already carries its descendants, so operating on both double-acts. */
function targetPaths(target: string | string[]): string[] {
  const paths = typeof target === 'string' ? [target] : target;
  return paths.filter((p) => !paths.some((q) => q !== p && p.startsWith(`${q}/`)));
}

/** The displayed children of a directory (top level = the tree itself). */
function childrenOf(tree: RoutineNode[], dir: string, routinesRoot: string): RoutineNode[] {
  if (dir === routinesRoot) return tree;
  const node = findNode(tree, dir);
  return node?.kind === 'folder' ? node.children : [];
}

/** Hand the main view + sidebar focus over to a routine (open/create/duplicate)
 *  — clears the open request, the requests-tree selection, and the webhook panel. */
function takeOverForRoutine() {
  useWorkspace.setState({ openRequest: null, openPath: null, selectedPaths: [], anchorPath: null });
  useWebhook.getState().closePanel();
}

interface RoutinesState {
  /** The routines sidebar tree (folders + routine leaves), from Rust. */
  tree: RoutineNode[];
  expanded: Record<string, boolean>;
  /** Sidebar routine-tree multi-selection (routines/folders), display order. */
  selectedPaths: string[];
  /** Shift-range anchor for the routine-tree selection. */
  anchorPath: string | null;

  openPath: string | null;
  openRoutine: Routine | null;
  dirty: boolean;
  /** Whether the routine-settings popup is showing (for the open routine). */
  settingsOpen: boolean;
  /** Whether the ⌘F find & replace modal is showing (for the open routine). */
  searchOpen: boolean;
  /** The selected canvas nodes (see stores/selection.ts). */
  selectedStepIds: string[];
  /** Shift-range anchor for the node selection. */
  anchorStepId: string | null;

  /** Path of the row currently in inline-rename mode, if any. */
  renamingPath: string | null;
  /** Folder path currently hovered as a drag drop target, if any. */
  dropTarget: string | null;
  /** Row edge currently hovered as a reorder drop target, if any. */
  reorderTarget: { path: string; pos: 'before' | 'after' } | null;

  load: () => Promise<void>;
  open: (path: string) => Promise<void>;
  close: () => void;
  create: (parentDir?: string) => Promise<void>;
  createFolder: (parentDir?: string) => Promise<void>;
  /** Duplicate one or many routines; a single copy opens, several stay selected. */
  duplicate: (target: string | string[]) => Promise<void>;
  /** Delete one or many routines/folders (folders carry their contents). */
  remove: (target: string | string[]) => Promise<void>;
  /** Re-read the open routine from disk (e.g. after reference detaching). */
  refreshOpen: () => Promise<void>;

  toggleFolder: (path: string) => void;
  /** Move one or many routines/folders into `newParentDir`. */
  moveNode: (target: string | string[], newParentDir: string) => Promise<void>;
  reorder: (draggedPath: string, targetPath: string, pos: 'before' | 'after') => Promise<void>;
  setDropTarget: (path: string | null) => void;
  setReorderTarget: (target: { path: string; pos: 'before' | 'after' } | null) => void;
  beginRename: (path: string) => void;
  commitRename: (path: string, name: string) => Promise<void>;
  cancelRename: () => void;

  setSteps: (steps: Step[]) => void;
  /** Duplicate every selected step in place (⌘D with node focus). */
  duplicateSelectedSteps: () => void;
  /** Delete every selected step (⌘⌫ with node focus). */
  removeSelectedSteps: () => void;
  rename: (name: string) => void;
  setConfig: (config: RoutineConfig) => void;
  /** Open a routine's settings popup (opening the routine first if needed). */
  openSettings: (path: string) => Promise<void>;
  closeSettings: () => void;
  setSearchOpen: (open: boolean) => void;
  save: () => Promise<void>;
}

/** The routines directory under the workspace root. */
function routinesRoot(): string | null {
  const root = useWorkspace.getState().root;
  return root ? `${root}/routines` : null;
}

export const useRoutines = create<RoutinesState>((set, get) => ({
  tree: [],
  expanded: {},
  selectedPaths: [],
  anchorPath: null,
  openPath: null,
  openRoutine: null,
  dirty: false,
  settingsOpen: false,
  searchOpen: false,
  selectedStepIds: [],
  anchorStepId: null,
  renamingPath: null,
  dropTarget: null,
  reorderTarget: null,

  load: async () => {
    const root = useWorkspace.getState().root;
    if (!root) return;
    set({ tree: unwrap(await commands.listRoutines(root)) });
  },

  open: async (path) => {
    const routine = unwrap(await commands.readRoutine(path));
    // Opening a routine takes over the main view and the focus; clear any open
    // request, the requests-tree selection, and the canvas node selection. The
    // opened routine becomes the sole routine-tree selection.
    takeOverForRoutine();
    set({
      openPath: path,
      openRoutine: routine,
      dirty: false,
      settingsOpen: false,
      searchOpen: false,
      selectedPaths: [path],
      anchorPath: path,
      selectedStepIds: [],
      anchorStepId: null,
    });
    // Restore this routine's last run onto the canvas. Dynamic import: the run
    // store imports this one.
    const { useRun } = await import('./run');
    void useRun.getState().loadFor(routine.id);
  },

  close: () =>
    // Called on the request focus-handoff — clear the routine-tree selection
    // too, so the requests domain is the only one holding focus.
    set({
      openPath: null,
      openRoutine: null,
      dirty: false,
      settingsOpen: false,
      searchOpen: false,
      selectedPaths: [],
      anchorPath: null,
      selectedStepIds: [],
      anchorStepId: null,
    }),

  create: async (parentDir) => {
    const dir = parentDir ?? routinesRoot();
    if (!dir) return;
    const created = unwrap(await commands.createRoutine(dir, 'New Routine'));
    if (parentDir) set((s) => ({ expanded: { ...s.expanded, [parentDir]: true } }));
    await get().load();
    takeOverForRoutine();
    set({
      openPath: created.path,
      openRoutine: created.routine,
      dirty: false,
      selectedPaths: [created.path],
      anchorPath: created.path,
      selectedStepIds: [],
      anchorStepId: null,
      renamingPath: created.path,
    });
    // A brand-new routine has no run yet — clear any prior routine's report.
    const { useRun } = await import('./run');
    useRun.getState().clear();
  },

  createFolder: async (parentDir) => {
    const dir = parentDir ?? routinesRoot();
    if (!dir) return;
    const path = unwrap(await commands.createRoutineFolder(dir, 'New Folder'));
    if (parentDir) set((s) => ({ expanded: { ...s.expanded, [parentDir]: true } }));
    await get().load();
    // A new folder is a sidebar action — take the routine-tree focus.
    useWorkspace.setState({ selectedPaths: [], anchorPath: null });
    set({ selectedPaths: [path], anchorPath: path, selectedStepIds: [], renamingPath: path });
  },

  duplicate: async (target) => {
    // Flush pending edits so a copy of the open routine reflects the screen —
    // the save can move the open routine's file (name follows it).
    const before = get().openPath;
    await get().save();
    const afterOpen = get().openPath;
    const roots = targetPaths(target).map((p) => (p === before ? (afterOpen ?? p) : p));
    const created: string[] = [];
    for (const p of roots) {
      try {
        created.push(unwrap(await commands.duplicateRoutine(p)).path);
      } catch {
        // Skip a routine that vanished mid-batch.
      }
    }
    await get().load();
    const { useRun } = await import('./run');
    if (created.length === 1) {
      // The familiar ⌘D flow: open the single copy (fresh identity, no run).
      await get().open(created[0]);
      useRun.getState().clear();
    } else if (created.length > 1) {
      // Several copies stay selected so the next action can target them all.
      useWorkspace.setState({ selectedPaths: [], anchorPath: null });
      set({ selectedPaths: created, anchorPath: created.at(-1) ?? null, selectedStepIds: [] });
    }
  },

  remove: async (target) => {
    const roots = targetPaths(target);
    if (roots.length === 0) return;
    for (const p of roots) {
      try {
        unwrap(await commands.deleteRoutine(p));
      } catch {
        // Already gone (e.g. a parent folder in the same batch removed it).
      }
    }
    await get().load();
    set((s) => {
      const gone = (p: string) => roots.some((r) => p === r || p.startsWith(`${r}/`));
      const openCleared = s.openPath != null && gone(s.openPath);
      return {
        selectedPaths: s.selectedPaths.filter((p) => !gone(p)),
        anchorPath: s.anchorPath && gone(s.anchorPath) ? null : s.anchorPath,
        openPath: openCleared ? null : s.openPath,
        openRoutine: openCleared ? null : s.openRoutine,
      };
    });
  },

  refreshOpen: async () => {
    const { openPath } = get();
    if (!openPath) return;
    try {
      const routine = unwrap(await commands.readRoutine(openPath));
      set({ openRoutine: routine, dirty: false });
    } catch {
      // Routine unreadable (e.g. deleted meanwhile); keep the in-memory copy.
    }
  },

  toggleFolder: (path) => set((s) => ({ expanded: { ...s.expanded, [path]: !s.expanded[path] } })),

  moveNode: async (target, newParentDir) => {
    const roots = targetPaths(target);
    if (roots.length === 0) return;
    const moves: [string, string][] = [];
    for (const p of roots) {
      try {
        moves.push([p, unwrap(await commands.moveRoutineNode(p, newParentDir))]);
      } catch {
        // Invalid move (e.g. a folder into its own subtree) — skip it.
      }
    }
    await get().load();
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
    const root = routinesRoot();
    if (!root) {
      set(clear);
      return;
    }
    const dir = dirOf(target);
    try {
      // Crossing directories: move first, then place at the drop position.
      let moved = dragged;
      if (dirOf(dragged) !== dir) {
        moved = unwrap(await commands.moveRoutineNode(dragged, dir));
      }
      // The displayed tree already reflects the effective order; rebuild the
      // sibling list around the drop point and persist it wholesale.
      const names = childrenOf(get().tree, dir, root)
        .map((n) => baseOf(n.path))
        .filter((n) => n !== baseOf(dragged) && n !== baseOf(moved));
      const at = names.indexOf(baseOf(target));
      const insertAt = at === -1 ? names.length : pos === 'before' ? at : at + 1;
      names.splice(insertAt, 0, baseOf(moved));
      unwrap(await commands.setRoutineOrder(dir, names));
      await get().load();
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
    const newPath: string = unwrap(await commands.renameRoutineNode(path, name));
    await get().load();
    // The stored name may differ (blank → fallback, collision suffixes); read
    // it back from the reloaded tree.
    const savedName = findNode(get().tree, newPath)?.name ?? name.trim();
    // Renaming a folder moves everything under it — remap all held paths (the
    // open routine included) so autosaves don't resurrect the old location.
    const remap = pathRemapper(path, newPath);
    set((s) => ({
      ...remapPaths(s, remap),
      // Keep the open routine's in-memory name in sync so the next autosave
      // doesn't write the old name back into the file.
      openRoutine:
        s.openPath === path && s.openRoutine
          ? { ...s.openRoutine, name: savedName }
          : s.openRoutine,
    }));
  },

  setSteps: (steps) =>
    set((s) => (s.openRoutine ? { openRoutine: { ...s.openRoutine, steps }, dirty: true } : s)),

  duplicateSelectedSteps: () => {
    const { openRoutine, selectedStepIds } = get();
    if (!openRoutine || selectedStepIds.length === 0) return;
    let steps = openRoutine.steps;
    const newIds: string[] = [];
    for (const id of selectedStepIds) {
      const step = flattenSteps(steps).find((s) => s.id === id);
      const at = seqOfStep(steps, id);
      if (!step || !at) continue;
      const clone = cloneStepWithFreshIds(step);
      steps = insertStep(steps, at.seq, at.index + 1, clone);
      newIds.push(clone.id);
    }
    if (newIds.length === 0) return;
    get().setSteps(steps);
    set({ selectedStepIds: newIds, anchorStepId: newIds.at(-1) ?? null });
  },

  removeSelectedSteps: () => {
    const { openRoutine, selectedStepIds } = get();
    if (!openRoutine || selectedStepIds.length === 0) return;
    // removeStep is by-id and idempotent, so deleting a condition that also
    // holds another selected step just no-ops on the second pass.
    let steps = openRoutine.steps;
    for (const id of selectedStepIds) steps = removeStep(steps, id);
    get().setSteps(steps);
    set({ selectedStepIds: [], anchorStepId: null });
  },

  rename: (name) =>
    set((s) => (s.openRoutine ? { openRoutine: { ...s.openRoutine, name }, dirty: true } : s)),

  setConfig: (config) =>
    set((s) => (s.openRoutine ? { openRoutine: { ...s.openRoutine, config }, dirty: true } : s)),

  openSettings: async (path) => {
    if (get().openPath !== path) await get().open(path);
    set({ settingsOpen: true });
  },

  closeSettings: () => set({ settingsOpen: false }),

  setSearchOpen: (open) => set(open && !get().openRoutine ? {} : { searchOpen: open }),

  save: async () => {
    const { openPath, openRoutine, dirty } = get();
    if (!openPath || !openRoutine || !dirty) return;
    const saved = unwrap(await commands.saveRoutine(openPath, openRoutine));
    // The file follows the routine's name — adopt the settled identity (the
    // path can move; a name collision comes back wearing a visible suffix).
    set((s) => {
      if (s.openPath !== openPath) return s; // switched away mid-save
      const remap = pathRemapper(openPath, saved.path);
      return {
        ...remapPaths(s, remap),
        // Edits that landed while the save was in flight stay dirty.
        dirty: s.openRoutine !== openRoutine ? s.dirty : false,
        openRoutine:
          s.openRoutine && saved.routine.name !== openRoutine.name
            ? { ...s.openRoutine, name: saved.routine.name }
            : s.openRoutine,
      };
    });
    await get().load(); // refresh sidebar names/counts
  },
}));
