import type { Step } from '@/ipc';

// Structure-driven layout: the routine tree determines positions, so there is
// no free placement. A sequence flows left→right on a single Y; a condition
// fans its then/else branches into stacked lanes, then the flow merges and
// continues. Everything is computed from the data.

export const NODE_W = 200;
export const NODE_H = 72;
const H_GAP = 64;
const V_GAP = 36;

/** Id of the synthetic, always-present inputs node (never a persisted step). */
export const INPUTS_ID = '__inputs__';

/** Identifies a sequence within the tree: empty path = the root sequence. */
export interface SeqRef {
  path: { conditionId: string; branch: 'then' | 'else' }[];
}

export interface PositionedNode {
  id: string;
  step: Step;
  x: number;
  y: number;
}

export interface Edge {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  label?: string;
  /** A dashed open end of the flow (leads to an insert slot, not a node).
   *  By convention `(x2, y2)` is the node side. */
  stub?: boolean;
}

export interface InsertSlot {
  id: string;
  x: number;
  y: number;
  seq: SeqRef;
  index: number;
}

export interface Layout {
  nodes: PositionedNode[];
  edges: Edge[];
  inserts: InsertSlot[];
  /** The synthetic inputs node, pinned at the flow's start (not a step). */
  inputs: { id: string; x: number; y: number };
  width: number;
  height: number;
  minX: number;
  minY: number;
}

interface SeqLayout {
  nodes: PositionedNode[];
  edges: Edge[];
  inserts: InsertSlot[];
  top: number;
  bottom: number;
  entryX: number;
  exitX: number;
}

function seqKey(seq: SeqRef): string {
  return seq.path.map((p) => `${p.conditionId}.${p.branch}`).join('/') || 'root';
}

function sub(seq: SeqRef, conditionId: string, branch: 'then' | 'else'): SeqRef {
  return { path: [...seq.path, { conditionId, branch }] };
}

function shiftY(layout: SeqLayout, dy: number): SeqLayout {
  return {
    ...layout,
    top: layout.top + dy,
    bottom: layout.bottom + dy,
    nodes: layout.nodes.map((n) => ({ ...n, y: n.y + dy })),
    edges: layout.edges.map((e) => ({ ...e, y1: e.y1 + dy, y2: e.y2 + dy })),
    inserts: layout.inserts.map((s) => ({ ...s, y: s.y + dy })),
  };
}

let edgeSeq = 0;
function edge(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  label?: string,
  stub?: boolean,
): Edge {
  return { id: `e${edgeSeq++}`, x1, y1, x2, y2, label, stub };
}

function layoutSeq(steps: Step[], x0: number, yC: number, seq: SeqRef): SeqLayout {
  const nodes: PositionedNode[] = [];
  const edges: Edge[] = [];
  const inserts: InsertSlot[] = [];
  let top = yC - NODE_H / 2;
  let bottom = yC + NODE_H / 2;

  const items: { entryX: number; exitX: number }[] = [];
  let cursorX = x0;

  for (const step of steps) {
    const startX = cursorX;
    if (step.kind !== 'condition') {
      nodes.push({ id: step.id, step, x: startX, y: yC });
      const exitX = startX + NODE_W;
      items.push({ entryX: startX, exitX });
      cursorX = exitX + H_GAP;
    } else {
      nodes.push({ id: step.id, step, x: startX, y: yC });
      const condExitX = startX + NODE_W;
      const bx = condExitX + H_GAP;

      const rawThen = layoutSeq(step.thenBranch, bx, 0, sub(seq, step.id, 'then'));
      const rawElse = layoutSeq(step.elseBranch, bx, 0, sub(seq, step.id, 'else'));
      const thenH = rawThen.bottom - rawThen.top;
      const elseH = rawElse.bottom - rawElse.top;
      const totalH = thenH + V_GAP + elseH;
      const blockTop = yC - totalH / 2;
      const thenC = blockTop + thenH / 2;
      const elseC = blockTop + thenH + V_GAP + elseH / 2;

      const thenL = shiftY(rawThen, thenC);
      const elseL = shiftY(rawElse, elseC);
      nodes.push(...thenL.nodes, ...elseL.nodes);
      edges.push(...thenL.edges, ...elseL.edges);
      inserts.push(...thenL.inserts, ...elseL.inserts);

      const branchExit = Math.max(thenL.exitX, elseL.exitX);
      const mergeX = branchExit + H_GAP;

      edges.push(edge(condExitX, yC, bx, thenC, 'then'));
      edges.push(edge(condExitX, yC, bx, elseC, 'else'));
      edges.push(edge(thenL.exitX, thenC, mergeX, yC));
      edges.push(edge(elseL.exitX, elseC, mergeX, yC));

      items.push({ entryX: startX, exitX: mergeX });
      cursorX = mergeX + H_GAP;
      top = Math.min(top, blockTop);
      bottom = Math.max(bottom, blockTop + totalH);
    }
  }

  // Connectors + insert slots between items (and at the ends).
  inserts.push({ id: `${seqKey(seq)}#0`, x: x0 - H_GAP / 2, y: yC, seq, index: 0 });
  for (let i = 1; i < items.length; i++) {
    const prev = items[i - 1];
    const cur = items[i];
    edges.push(edge(prev.exitX, yC, cur.entryX, yC));
    inserts.push({
      id: `${seqKey(seq)}#${i}`,
      x: (prev.exitX + cur.entryX) / 2,
      y: yC,
      seq,
      index: i,
    });
  }
  const lastExit = items.length ? items[items.length - 1].exitX : x0;
  // An empty sequence keeps just the leading slot (same index, same spot).
  if (steps.length > 0) {
    inserts.push({
      id: `${seqKey(seq)}#${steps.length}`,
      x: lastExit + H_GAP / 2,
      y: yC,
      seq,
      index: steps.length,
    });
  }

  // At the root, tie the trailing end slot into the flow with a short open
  // stub (the inputs node anchors the leading end — see layoutRoutine); branch
  // sequences are already flanked by their fan-in/fan-out edges.
  if (items.length > 0 && seq.path.length === 0) {
    edges.push(edge(lastExit + H_GAP / 2, yC, lastExit, yC, undefined, true));
  }

  return { nodes, edges, inserts, top, bottom, entryX: x0, exitX: lastExit };
}

/** Lay out a whole routine, normalized so the top-left sits at a small margin.
 *  The flow is preceded by the synthetic inputs node, which sits at the far
 *  left on the root center and feeds the first step. */
export function layoutRoutine(steps: Step[]): Layout {
  edgeSeq = 0;
  const margin = 48;
  // Reserve the leftmost card + a gap for the inputs node; steps begin after it.
  const startX = margin + NODE_W + H_GAP;
  const seq = layoutSeq(steps, startX, 0, { path: [] });

  const minY = seq.top;
  const dy = margin - minY;
  const rootY = dy; // the root sequence's center after normalization
  const nodes = seq.nodes.map((n) => ({ ...n, y: n.y + dy }));
  const edges = seq.edges.map((e) => ({ ...e, y1: e.y1 + dy, y2: e.y2 + dy }));
  const inserts = seq.inserts.map((s) => ({ ...s, y: s.y + dy }));

  // Connect the inputs node into the flow: a solid edge to the first step, or
  // (empty routine) a short open stub toward the leading insert slot.
  const inputsExitX = margin + NODE_W;
  edges.push(
    steps.length > 0
      ? edge(inputsExitX, rootY, startX, rootY)
      : edge(inputsExitX, rootY, startX - H_GAP / 2, rootY, undefined, true),
  );

  const inputs = { id: INPUTS_ID, x: margin, y: rootY };
  const maxX = Math.max(seq.exitX, startX) + NODE_W + margin;
  const height = seq.bottom - seq.top + margin * 2;

  return { nodes, edges, inserts, inputs, width: maxX, height, minX: 0, minY: 0 };
}

/** Bezier path string for a horizontal-flow edge. */
export function edgePath(e: Edge): string {
  const dx = Math.max(24, Math.abs(e.x2 - e.x1) / 2);
  return `M ${e.x1} ${e.y1} C ${e.x1 + dx} ${e.y1}, ${e.x2 - dx} ${e.y2}, ${e.x2} ${e.y2}`;
}
