import type { RoutineNode, TreeNode } from '@/ipc';
import { commands, unwrap } from '@/ipc';
import { useClipboard } from '@/stores/clipboard';
import { useRoutines } from '@/stores/routines';
import { focusRoutinePath, focusTreePath } from '@/stores/selection';
import { useWorkspace } from '@/stores/workspace';

// Sidebar copy/paste (⌘C/⌘V outside the routine canvas). Requests and routines
// are copied as snapshots (requests also as curl text to the OS clipboard);
// folders by path, deep-copied at paste time. A copied item pastes back into its
// own tree — cross-kind pastes are no-ops. Steps from the canvas are handled by
// the canvas itself.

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

function findRoutineNode(tree: RoutineNode[], path: string): RoutineNode | null {
  for (const node of tree) {
    if (node.path === path) return node;
    if (node.kind === 'folder') {
      const hit = findRoutineNode(node.children, path);
      if (hit) return hit;
    }
  }
  return null;
}

const dirOf = (p: string) => p.slice(0, p.lastIndexOf('/'));

/** Copy the sidebar-selected request or folder into Relay's clipboard. */
export async function copySelectedNode() {
  const ws = useWorkspace.getState();
  const path = ws.anchorPath ?? ws.selectedPaths.at(-1);
  if (!path) return;
  const node = findNode(ws.tree, path);
  if (!node) return;

  if (node.kind === 'folder') {
    useClipboard.getState().set({ kind: 'folder', path: node.path, name: node.name });
    return;
  }
  try {
    const snapshot = unwrap(await commands.readRequest(node.path));
    useClipboard.getState().set({ kind: 'request', node: snapshot });
    // Mirror to the OS clipboard as curl, so the copy is useful outside Relay.
    const curl = await commands.exportCurl(snapshot.request);
    await navigator.clipboard.writeText(curl).catch(() => {});
  } catch {
    // Unreadable request — copy nothing rather than something stale.
  }
}

/** Whether the clipboard holds something the requests tree can paste. */
export function requestsCanPaste(): boolean {
  const item = useClipboard.getState().item;
  return item?.kind === 'request' || item?.kind === 'folder';
}

/** Whether the clipboard holds something the routines tree can paste. */
export function routinesCanPaste(): boolean {
  const item = useClipboard.getState().item;
  return item?.kind === 'routine' || item?.kind === 'routine-folder';
}

/** Paste a request/folder into the sidebar, relative to the selection. */
export async function pasteIntoSidebar() {
  const ws = useWorkspace.getState();
  const item = useClipboard.getState().item;
  // Only request-tree items paste here; routines/steps are handled elsewhere.
  if (!ws.root || (item?.kind !== 'request' && item?.kind !== 'folder')) return;

  // Target: inside a selected folder, alongside a selected request, else root.
  const anchor = ws.anchorPath ?? ws.selectedPaths.at(-1);
  const selected = anchor ? findNode(ws.tree, anchor) : null;
  const destDir =
    selected?.kind === 'folder'
      ? selected.path
      : selected
        ? dirOf(selected.path)
        : `${ws.root}/requests`;

  try {
    if (item.kind === 'request') {
      const created = unwrap(await commands.pasteRequest(destDir, item.node));
      await ws.reload();
      await ws.selectRequest(created.path);
    } else {
      const path = unwrap(await commands.pasteFolder(item.path, destDir));
      await ws.reload();
      focusTreePath(path);
    }
  } catch {
    // Destination invalid (folder into itself, source gone) — leave as-is.
  }
}

/** Copy the sidebar-selected routine or folder into Relay's clipboard. */
export async function copySelectedRoutine() {
  const rs = useRoutines.getState();
  const path = rs.anchorPath ?? rs.selectedPaths.at(-1);
  if (!path) return;
  const node = findRoutineNode(rs.tree, path);
  if (!node) return;

  if (node.kind === 'folder') {
    useClipboard.getState().set({ kind: 'routine-folder', path: node.path, name: node.name });
    return;
  }
  try {
    const snapshot = unwrap(await commands.readRoutine(node.path));
    useClipboard.getState().set({ kind: 'routine', routine: snapshot });
  } catch {
    // Unreadable routine — copy nothing rather than something stale.
  }
}

/** Paste a routine/folder into the routines tree, relative to the selection. */
export async function pasteIntoRoutines() {
  const rs = useRoutines.getState();
  const root = useWorkspace.getState().root;
  const item = useClipboard.getState().item;
  if (!root || (item?.kind !== 'routine' && item?.kind !== 'routine-folder')) return;

  const anchor = rs.anchorPath ?? rs.selectedPaths.at(-1);
  const selected = anchor ? findRoutineNode(rs.tree, anchor) : null;
  const destDir =
    selected?.kind === 'folder'
      ? selected.path
      : selected
        ? dirOf(selected.path)
        : `${root}/routines`;

  try {
    if (item.kind === 'routine') {
      const created = unwrap(await commands.pasteRoutine(destDir, item.routine));
      await rs.load();
      await rs.open(created.path);
    } else {
      const path = unwrap(await commands.pasteRoutineFolder(item.path, destDir));
      await rs.load();
      focusRoutinePath(path);
    }
  } catch {
    // Destination invalid (folder into itself, source gone) — leave as-is.
  }
}
