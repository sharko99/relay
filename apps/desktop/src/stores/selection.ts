import { useRoutines } from './routines';
import { useWorkspace } from './workspace';

// One *domain* holds focus at a time — a set of request-tree items, a set of
// routine-tree items, or a set of canvas nodes. Selecting in one domain clears
// the others; that cross-domain exclusivity is what these setters enforce.
// Within a domain, multiple same-type items can be selected (⌘-click / shift).
//
//   nodes selected         → step actions (duplicate/delete the selected steps)
//   request tree selected  → request sidebar actions
//   routine tree selected  → routine sidebar actions (even while a routine is open)
//
// The three live in two stores: request-tree selection on `useWorkspace`
// (`selectedPaths`), routine-tree selection and node selection on `useRoutines`
// (`selectedPaths` and `selectedStepIds`). Never set any of them directly when
// moving focus — go through these so the other domains clear.

/** Clear the routine-tree + canvas-node selection (the `useRoutines` domains). */
const clearRoutineDomains = {
  selectedPaths: [],
  anchorPath: null,
  selectedStepIds: [],
  anchorStepId: null,
};

/** Replace the request-tree selection (clears routine-tree + node focus). */
export function setTreeSelection(paths: string[], anchor: string | null) {
  if (paths.length > 0) useRoutines.setState(clearRoutineDomains);
  useWorkspace.setState({ selectedPaths: paths, anchorPath: anchor });
}

/** Replace the routine-tree selection (clears request-tree + node focus). */
export function setRoutineTreeSelection(paths: string[], anchor: string | null) {
  if (paths.length > 0) useWorkspace.setState({ selectedPaths: [], anchorPath: null });
  useRoutines.setState({
    selectedPaths: paths,
    anchorPath: anchor,
    ...(paths.length > 0 ? { selectedStepIds: [], anchorStepId: null } : {}),
  });
}

/** Replace the canvas node selection (clears both tree domains). */
export function setNodeSelection(ids: string[], anchor: string | null) {
  if (ids.length > 0) useWorkspace.setState({ selectedPaths: [], anchorPath: null });
  useRoutines.setState({
    selectedStepIds: ids,
    anchorStepId: anchor,
    ...(ids.length > 0 ? { selectedPaths: [], anchorPath: null } : {}),
  });
}

/** Focus a single request-tree item (or clear its focus with null). */
export function focusTreePath(path: string | null) {
  setTreeSelection(path === null ? [] : [path], path);
}

/** Focus a single routine-tree item (or clear its focus with null). */
export function focusRoutinePath(path: string | null) {
  setRoutineTreeSelection(path === null ? [] : [path], path);
}

/** Focus a single canvas node (or clear node focus with null). */
export function focusNode(stepId: string | null) {
  setNodeSelection(stepId === null ? [] : [stepId], stepId);
}

/** Modifier keys of a selecting click. */
export interface SelectMods {
  /** ⌘/Ctrl — toggle the clicked item in/out of the selection. */
  toggle: boolean;
  /** Shift — select the contiguous range from the anchor to the clicked item. */
  range: boolean;
}

/**
 * The selection that results from clicking `clicked` with the given modifiers.
 * `order` is the currently-visible items in display order (for range math).
 * Range replaces with the anchor→clicked slice; toggle adds/removes; a plain
 * click selects just the clicked item.
 */
export function nextSelection(
  current: string[],
  anchor: string | null,
  clicked: string,
  order: string[],
  mods: SelectMods,
): { selection: string[]; anchor: string | null } {
  if (mods.range && anchor) {
    const a = order.indexOf(anchor);
    const b = order.indexOf(clicked);
    if (a !== -1 && b !== -1) {
      const [lo, hi] = a <= b ? [a, b] : [b, a];
      return { selection: order.slice(lo, hi + 1), anchor };
    }
  }
  if (mods.toggle) {
    return current.includes(clicked)
      ? { selection: current.filter((p) => p !== clicked), anchor: clicked }
      : { selection: [...current, clicked], anchor: clicked };
  }
  return { selection: [clicked], anchor: clicked };
}
