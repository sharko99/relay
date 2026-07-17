// Shared helpers for the two sidebar trees (requests and routines). Both are
// folders-with-children plus document leaves, and every operation that
// renames, moves, or restores files must walk and remap paths the same way —
// one implementation keeps the trees from drifting apart.

/** The structural shape both `TreeNode` and `RoutineNode` satisfy. */
interface NodeLike {
  kind: string;
  id: string;
  path: string;
  children?: readonly NodeLike[];
}

/** Remaps one held path, or passes it through. */
export type Remap = (p: string | null) => string | null;

export const dirOf = (p: string) => p.slice(0, p.lastIndexOf('/'));
export const baseOf = (p: string) => p.slice(p.lastIndexOf('/') + 1);

/** Walk the tree, returning the first node whose path matches. */
export function findNode<N extends NodeLike>(tree: readonly N[], path: string): N | null {
  for (const node of tree) {
    if (node.path === path) return node;
    if (node.children) {
      const hit = findNode(node.children as readonly N[], path);
      if (hit) return hit;
    }
  }
  return null;
}

/** Walk the tree for the document leaf carrying this id — paths change under
 *  undo/redo and external edits; document ids don't (folder ids are paths,
 *  so only leaves count). */
export function findLeafById<N extends NodeLike>(tree: readonly N[], id: string): N | null {
  for (const node of tree) {
    if (node.kind !== 'folder' && node.id === id) return node;
    if (node.children) {
      const hit = findLeafById(node.children as readonly N[], id);
      if (hit) return hit;
    }
  }
  return null;
}

/** The displayed children of a directory (the tree root = the tree itself). */
export function childrenOf<N extends NodeLike>(
  tree: readonly N[],
  dir: string,
  root: string,
): readonly N[] {
  if (dir === root) return tree;
  return (findNode(tree, dir)?.children ?? []) as readonly N[];
}

/** Path remapper for a node that moved from `from` to `to` — covers the node
 *  itself and, for folders, everything underneath it. */
export const pathRemapper =
  (from: string, to: string): Remap =>
  (p) =>
    p === from ? to : p?.startsWith(`${from}/`) ? to + p.slice(from.length) : p;

/** Remapper over a batch move's (from → to) pairs. */
export const movesRemapper =
  (moves: readonly { from: string; to: string }[]): Remap =>
  (p) => {
    if (p == null) return null;
    for (const { from, to } of moves) {
      if (p === from) return to;
      if (p.startsWith(`${from}/`)) return to + p.slice(from.length);
    }
    return p;
  };

/** The path-holding fields a move/rename/restore must remap, as one object to
 *  spread into the state update. Open folders stay open (`expanded` keys are
 *  remapped too); the open document follows its file. */
export function remapPaths<
  S extends {
    selectedPaths: string[];
    anchorPath: string | null;
    openPath: string | null;
    expanded: Record<string, boolean>;
  },
>(s: S, remap: Remap) {
  return {
    selectedPaths: s.selectedPaths.map((p) => remap(p) ?? p),
    anchorPath: remap(s.anchorPath),
    openPath: remap(s.openPath),
    expanded: Object.fromEntries(Object.entries(s.expanded).map(([k, v]) => [remap(k) ?? k, v])),
  };
}

/** Normalize a one-or-many path argument to a de-duplicated top-level set —
 *  a folder already carries its descendants, so operating on both would
 *  double-act (and error). */
export function targetPaths(target: string | string[]): string[] {
  const paths = typeof target === 'string' ? [target] : target;
  return paths.filter((p) => !paths.some((q) => q !== p && p.startsWith(`${q}/`)));
}
