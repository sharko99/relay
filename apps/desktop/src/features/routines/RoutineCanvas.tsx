import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { type MenuEntry, openContextMenu } from '@/design-system/ContextMenu';
import { cn } from '@/design-system/cn';
import {
  ArrowsOutSimpleIcon,
  BracketsCurlyIcon,
  CaretDownIcon,
  CaretRightIcon,
  CheckIcon,
  CopyIcon,
  LinkSimpleIcon,
  MinusIcon,
  PlayIcon,
  PlusIcon,
  SnowflakeIcon,
  WarningCircleIcon,
  XIcon,
} from '@/design-system/icons';
import { methodColor } from '@/design-system/MethodBadge';
import { OverlayModal } from '@/design-system/OverlayModal';
import { RefPeekPopover } from '@/design-system/RefPeek';
import { statusColor } from '@/design-system/StatusBadge';
import { useCopyRef } from '@/design-system/useCopyRef';
import { VarInput } from '@/design-system/VarInput';
import { importCurlText, isCurlCommand } from '@/features/requests/importCurl';
import { formatSize } from '@/features/requests/ResponsePane';
import { mergeParamsFromUrl } from '@/features/requests/urlParams';
import { offerVaultRefs, stepRequestTarget } from '@/features/requests/vaultify';
import { DRAG_MIME, ROUTINE_DRAG_MIME } from '@/features/sidebar/Sidebar';
import { tr, useI18n } from '@/i18n';
import type {
  Condition,
  HttpRequest,
  Routine,
  RoutineInput,
  RoutineNode,
  Rule,
  RuleOp,
  Step,
  StepRunRecord,
  TreeNode,
} from '@/ipc';
import { commands, unwrap } from '@/ipc';
import { type ClipboardItem, inEditable, useClipboard } from '@/stores/clipboard';
import { useDragState } from '@/stores/drag';
import { peekActiveRef } from '@/stores/refPeek';
import { useRoutines } from '@/stores/routines';
import { recordFor, useRun } from '@/stores/run';
import { focusNode, focusTreePath, nextSelection, setNodeSelection } from '@/stores/selection';
import { revealActiveSecret, useVaults } from '@/stores/vaults';
import { useWorkspace } from '@/stores/workspace';
import { maybeAutoNameSteps, useNodeNaming } from './autoNameSteps';
import {
  COMBINATORS,
  condOf,
  NO_RIGHT,
  OPS,
  opLabel,
  ruleText,
  runSuggestions,
  slugify,
  valueKind,
  valueSuggestions,
} from './conditions';
import { inputSuggestions, normalizeConfig } from './config';
import { missingDependencies } from './deps';
import { resolveRequestForExtraction } from './extractToSidebar';
import { FindReplace } from './FindReplace';
import { InputsEditor } from './InputsEditor';
import { JsonTree } from './JsonTree';
import { KIND_META, KindIcon, kindTint } from './kind';
import {
  edgePath,
  type InsertSlot,
  layoutRoutine,
  NODE_H,
  NODE_W,
  type PositionedNode,
} from './layout';
import {
  cloneStepWithFreshIds,
  flattenSteps,
  insertStep,
  moveStep,
  newStep,
  removeStep,
  renameStep,
  requestStep,
  seqOfStep,
  updateStep,
} from './ops';
import { ResponseViewer } from './ResponseViewer';
import { RoutineSettings } from './RoutineSettings';
import { StepRequestEditor } from './StepRequestEditor';

/** LocalStorage flag for the "don't show again" extraction warning. */
const HIDE_EXTRACT_WARNING_KEY = 'relay.hideExtractUnresolvedWarning';

/** Live resolution of a reference step against the workspace. */
type RefInfo =
  | { status: 'linked'; name: string; request: HttpRequest | null }
  | { status: 'missing' };

const ADD_KINDS: Step['kind'][] = [
  'request',
  'extract',
  'condition',
  'assert',
  'delay',
  'select',
  'prompt',
];

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 1.6;
const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, +z.toFixed(3)));

/** Build a step from a copied step or request (folders are filtered earlier). */
/** Clipboard kinds the canvas can turn into a step (a request or another step);
 *  routines and folders are sidebar-only. */
type StepPasteable = Extract<ClipboardItem, { kind: 'request' } | { kind: 'step' }>;
function stepPasteable(item: ClipboardItem | null): item is StepPasteable {
  return item?.kind === 'request' || item?.kind === 'step';
}

function stepFromClipboardItem(item: StepPasteable): Step {
  return item.kind === 'step'
    ? cloneStepWithFreshIds(item.step)
    : requestStep(item.node.name, structuredClone(item.node.request));
}

/** Nearest insert slot to a layout-space point, excluding slots inside the
 *  dragged step's own branches (a condition can't be dropped into itself). */
function nearestSlot(
  inserts: InsertSlot[],
  lx: number,
  ly: number,
  draggedId: string,
  steps: Step[],
): InsertSlot | null {
  const dragged = flattenSteps(steps).find((s) => s.id === draggedId);
  const ownConditions =
    dragged?.kind === 'condition'
      ? new Set(flattenSteps([dragged]).flatMap((s) => (s.kind === 'condition' ? [s.id] : [])))
      : null;
  let best: InsertSlot | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const slot of inserts) {
    if (ownConditions && slot.seq.path.some((p) => ownConditions.has(p.conditionId))) continue;
    const d = Math.hypot(slot.x - lx, slot.y - ly);
    if (d < bestDist) {
      bestDist = d;
      best = slot;
    }
  }
  return best;
}

function LinkIcon({ size = 11 }: { size?: number }) {
  return <LinkSimpleIcon size={size} aria-hidden />;
}

function CopyStepIcon() {
  return <CopyIcon size={11} aria-hidden />;
}

function MissingIcon() {
  return <WarningCircleIcon size={13} aria-hidden />;
}

export function RoutineCanvas() {
  const t = useI18n((s) => s.t);
  const routine = useRoutines((s) => s.openRoutine);
  const dirty = useRoutines((s) => s.dirty);
  const setSteps = useRoutines((s) => s.setSteps);
  const setConfig = useRoutines((s) => s.setConfig);
  const renameRoutine = useRoutines((s) => s.rename);
  const save = useRoutines((s) => s.save);
  const remove = useRoutines((s) => s.remove);
  const openPath = useRoutines((s) => s.openPath);
  const settingsOpen = useRoutines((s) => s.settingsOpen);
  const searchOpen = useRoutines((s) => s.searchOpen);

  // Node focus lives in the store so the global keymap can route by it
  // (see stores/selection.ts for the one-focus-at-a-time contract).
  const selectedIds = useRoutines((s) => s.selectedStepIds);
  const anchorId = useRoutines((s) => s.anchorStepId);
  // The "primary" node for single-target actions (paste-after, curl-copy).
  const selectedId = anchorId;
  const setSelectedId = focusNode;
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scaledRef = useRef<HTMLDivElement>(null);
  // A node being drag-reordered, and the insert slot it would land on.
  const [nodeDrag, setNodeDrag] = useState<{ id: string; slot: InsertSlot | null } | null>(null);
  // Set right after a drag commits so the trailing click doesn't re-select.
  const justDraggedRef = useRef(false);
  const [menu, setMenu] = useState<InsertSlot | null>(null);
  const [dragSlot, setDragSlot] = useState<string | null>(null);
  // A request is mid-drag from the sidebar — every insert slot morphs into a
  // drop zone so the valid targets are visible before the drag reaches one.
  const droppable = useDragState((s) => s.kind === 'request' || s.kind === 'routine');
  // A cancelled drag can skip dragleave — don't leave a slot marked hot.
  useEffect(() => {
    if (!droppable) setDragSlot(null);
  }, [droppable]);
  const [dropChoice, setDropChoice] = useState<{ slot: InsertSlot; path: string } | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingInputs, setEditingInputs] = useState(false);
  /** Confirmation for a single-step run that needs upstream steps re-run. */
  const [pendingRun, setPendingRun] = useState<{ target: Step; missing: Step[] } | null>(null);
  /** Step whose last response is open in the large viewer. */
  const [viewingId, setViewingId] = useState<string | null>(null);
  /** Extraction awaiting confirmation because of unresolved references. */
  const [pendingExtract, setPendingExtract] = useState<{
    name: string;
    request: HttpRequest;
    unresolved: string[];
  } | null>(null);

  const running = useRun((s) => s.running);
  const runError = useRun((s) => s.error);
  const report = useRun((s) => s.report);

  const steps = routine?.steps ?? [];
  const layout = useMemo(() => layoutRoutine(steps), [steps]);

  // Keep the (once-attached) wheel handler reading the current zoom.
  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  // Pinch / ⌘-scroll zoom, anchored on the cursor. A native non-passive
  // listener so we can preventDefault the browser's page-zoom (React's onWheel
  // is passive and can't).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      // Trackpad pinch arrives as a ctrl+wheel; ⌘-scroll is the mouse fallback.
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const prev = zoomRef.current;
      const next = clampZoom(prev * Math.exp(-e.deltaY * 0.002));
      if (next === prev) return;
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      // Content point under the cursor, held fixed across the zoom change.
      const cx = (el.scrollLeft + px) / prev;
      const cy = (el.scrollTop + py) / prev;
      zoomRef.current = next;
      setZoom(next);
      requestAnimationFrame(() => {
        el.scrollLeft = cx * next - px;
        el.scrollTop = cy * next - py;
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Drag a node onto the nearest insert slot to reorder the flow. Pointer
  // events (not HTML5 DnD) so the ghost math is zoom-aware and there's no
  // sealed-DataTransfer dance. A 5px threshold distinguishes drag from click.
  const beginNodeDrag = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0) return;
    const start = { x: e.clientX, y: e.clientY };
    let moved = false;
    let slot: InsertSlot | null = null;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 5) return;
      moved = true;
      const layer = scaledRef.current;
      if (!layer) return;
      const r = layer.getBoundingClientRect();
      slot = nearestSlot(
        layout.inserts,
        (ev.clientX - r.left) / zoomRef.current,
        (ev.clientY - r.top) / zoomRef.current,
        id,
        steps,
      );
      setNodeDrag({ id, slot });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (moved) {
        justDraggedRef.current = true;
        if (slot) setSteps(moveStep(steps, id, slot.seq, slot.index));
        // Release the click-suppression even if no click event follows.
        setTimeout(() => {
          justDraggedRef.current = false;
        }, 0);
      }
      setNodeDrag(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  // Vault keys resolve at run time (lowest priority), so they belong in the
  // same suggestion pool as step paths and extract vars.
  const vaultKeyList = useVaults((s) => {
    const active = s.vaults.find((v) => v.path === s.activeVaultPath);
    return active ? active.vault.keys.map((k) => k.key).join('\n') : '';
  });
  const suggestions = useMemo(
    () => [
      ...new Set([
        ...valueSuggestions(steps),
        ...runSuggestions(report),
        ...inputSuggestions(routine?.config),
        ...vaultKeyList.split('\n').filter(Boolean),
      ]),
    ],
    [steps, report, vaultKeyList, routine?.config],
  );

  // A run belongs to one routine — switching clears it. Keyed on the routine
  // id, not the path: saves move the file when the name changes, and that
  // must not wipe the run.
  // biome-ignore lint/correctness/useExhaustiveDependencies: routine identity is the trigger, not a value
  useEffect(() => {
    useRun.getState().clear();
    setSelectedId(null);
    setEditingId(null);
    setViewingId(null);
    setPendingRun(null);
    setPendingExtract(null);
  }, [routine?.id]);

  // Reference steps resolve live against the workspace tree (by request id).
  const tree = useWorkspace((s) => s.tree);
  const refTargets = useMemo(() => {
    const map = new Map<string, { path: string; name: string }>();
    const walk = (nodes: TreeNode[]) => {
      for (const n of nodes) {
        if (n.kind === 'folder') walk(n.children);
        else map.set(n.id, { path: n.path, name: n.name });
      }
    };
    walk(tree);
    return map;
  }, [tree]);

  const sourceIds = useMemo(
    () => [
      ...new Set(
        flattenSteps(steps).flatMap((s) =>
          s.kind === 'request' && s.sourceId ? [s.sourceId] : [],
        ),
      ),
    ],
    [steps],
  );

  // Full request content for linked steps (method/URL display).
  const [refRequests, setRefRequests] = useState<Record<string, HttpRequest>>({});
  useEffect(() => {
    let alive = true;
    void (async () => {
      const next: Record<string, HttpRequest> = {};
      for (const sid of sourceIds) {
        const target = refTargets.get(sid);
        if (!target) continue;
        try {
          next[sid] = unwrap(await commands.readRequest(target.path)).request;
        } catch {
          // Unreadable source — the node falls back to its snapshot.
        }
      }
      if (alive) setRefRequests(next);
    })();
    return () => {
      alive = false;
    };
  }, [sourceIds, refTargets]);

  // Subroutine steps resolve live against the routines tree (by routine id).
  const routineTree = useRoutines((s) => s.tree);
  const routineTargets = useMemo(() => {
    const map = new Map<string, { path: string; name: string }>();
    const walk = (nodes: RoutineNode[]) => {
      for (const n of nodes) {
        if (n.kind === 'folder') walk(n.children);
        else map.set(n.id, { path: n.path, name: n.name });
      }
    };
    walk(routineTree);
    return map;
  }, [routineTree]);

  const subIds = useMemo(
    () => [
      ...new Set(
        flattenSteps(steps).flatMap((s) =>
          s.kind === 'subroutine' && s.sourceId ? [s.sourceId] : [],
        ),
      ),
    ],
    [steps],
  );

  // Full source routine (for its declared inputs + name) per subroutine ref.
  const [refRoutines, setRefRoutines] = useState<Record<string, Routine>>({});
  useEffect(() => {
    let alive = true;
    void (async () => {
      const next: Record<string, Routine> = {};
      for (const sid of subIds) {
        const target = routineTargets.get(sid);
        if (!target) continue;
        try {
          next[sid] = unwrap(await commands.readRoutine(target.path));
        } catch {
          // Unreadable source routine — the node shows as linked-by-name only.
        }
      }
      if (alive) setRefRoutines(next);
    })();
    return () => {
      alive = false;
    };
  }, [subIds, routineTargets]);

  const refInfoFor = (step: Step): RefInfo | null => {
    if (step.kind === 'request' && step.sourceId) {
      const target = refTargets.get(step.sourceId);
      if (!target) return { status: 'missing' };
      return { status: 'linked', name: target.name, request: refRequests[step.sourceId] ?? null };
    }
    if (step.kind === 'subroutine' && step.sourceId) {
      const target = routineTargets.get(step.sourceId);
      return target
        ? { status: 'linked', name: target.name, request: null }
        : { status: 'missing' };
    }
    return null;
  };

  // Reference steps mirror their source's name so their `{{slug…}}` handle
  // stays truthful; renameStep rewrites existing references along the way.
  // One fix per pass — the effect re-runs until everything agrees.
  // biome-ignore lint/correctness/useExhaustiveDependencies: steps re-arms the check after each fix
  useEffect(() => {
    const current = useRoutines.getState().openRoutine?.steps ?? [];
    for (const s of flattenSteps(current)) {
      const name =
        s.kind === 'request' && s.sourceId
          ? refTargets.get(s.sourceId)?.name
          : s.kind === 'subroutine' && s.sourceId
            ? routineTargets.get(s.sourceId)?.name
            : undefined;
      if (name && name !== s.name) {
        setSteps(renameStep(current, s.id, name));
        break;
      }
    }
  }, [refTargets, routineTargets, steps, setSteps]);

  // Debounced autosave.
  useEffect(() => {
    if (!dirty) return;
    const t = setTimeout(() => void save(), 500);
    return () => clearTimeout(t);
  }, [dirty, routine, save]);

  // Auto-name steps once their content settles.
  // biome-ignore lint/correctness/useExhaustiveDependencies: steps re-arms the debounce on every edit
  useEffect(() => {
    const t = setTimeout(() => maybeAutoNameSteps(), 1200);
    return () => clearTimeout(t);
  }, [steps]);

  // ⌘C copies the selected node (⌘V lives on the paste listener below).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || inEditable(e.target)) return;
      if (e.key !== 'c' || window.getSelection()?.toString()) return;
      const current = useRoutines.getState().openRoutine?.steps ?? [];
      const step = selectedId && flattenSteps(current).find((s) => s.id === selectedId);
      if (step) {
        e.preventDefault();
        useClipboard.getState().set({ kind: 'step', step: structuredClone(step) });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId]);

  // ⌘V on the canvas, unified: a curl command in the OS clipboard becomes a
  // new request step (auto-naming christens it from the URL); otherwise the
  // internal clipboard's step/request pastes. Internal wins for requests —
  // copying a request also puts its curl on the OS clipboard, and the
  // internal copy is higher fidelity (name, exact body).
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (inEditable(e.target)) return;
      // A focused sidebar item owns ⌘V (routed by the App keymap).
      if (useWorkspace.getState().selectedPaths.length > 0) return;
      const text = e.clipboardData?.getData('text') ?? '';
      const item = useClipboard.getState().item;
      const isCurl = isCurlCommand(text);

      if (stepPasteable(item) && (!isCurl || item.kind === 'request')) {
        e.preventDefault();
        pasteFromClipboard(selectedId);
        return;
      }
      if (!isCurl) return;
      e.preventDefault();
      void importCurlText(text).then((request) => {
        if (!request) return;
        const current = useRoutines.getState().openRoutine?.steps ?? [];
        const step = requestStep('Request', request);
        const at = selectedId ? seqOfStep(current, selectedId) : null;
        setSteps(
          insertStep(current, at?.seq ?? { path: [] }, at ? at.index + 1 : current.length, step),
        );
        setSelectedId(step.id);
        offerVaultRefs(step.request, stepRequestTarget(step.id));
      });
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [selectedId, setSteps]);

  /** Effective request for a step (reference steps read their live source). */
  const effectiveRequest = (step: Extract<Step, { kind: 'request' }>) =>
    (step.sourceId && refRequests[step.sourceId]) || step.request;

  /** Run a single node — confirming first when upstream run data is missing. */
  const requestSingleRun = (stepId: string) => {
    const current = useRoutines.getState().openRoutine;
    const target = flattenSteps(current?.steps ?? []).find((s) => s.id === stepId);
    if (!target) return;
    const missing = missingDependencies(
      current?.steps ?? [],
      target,
      useRun.getState().report,
      current?.config,
      vaultKeyList.split('\n').filter(Boolean),
      effectiveRequest,
    );
    if (missing.length === 0) {
      void useRun.getState().runSteps([target.id]);
    } else {
      setPendingRun({ target, missing });
    }
  };

  /** Materialize a resolved step request as a standalone sidebar request. */
  const extractToSidebar = async (name: string, request: HttpRequest) => {
    const ws = useWorkspace.getState();
    if (!ws.root) return;
    try {
      const created = unwrap(
        await commands.pasteRequest(`${ws.root}/requests`, {
          schemaVersion: 1,
          id: crypto.randomUUID(),
          name,
          request,
        }),
      );
      await ws.reload();
      focusTreePath(created.path); // hand focus to the extracted request
    } catch {
      // Workspace unwritable — nothing to extract into.
    }
  };

  /** Extract a request step, warning first when references stay unresolved. */
  const requestExtractToSidebar = (stepId: string) => {
    const current = useRoutines.getState().openRoutine;
    const step = flattenSteps(current?.steps ?? []).find((s) => s.id === stepId);
    if (!step || step.kind !== 'request') return;
    const { request, unresolved } = resolveRequestForExtraction(
      effectiveRequest(step),
      useRun.getState().report,
      current?.config,
    );
    if (unresolved.length > 0 && localStorage.getItem(HIDE_EXTRACT_WARNING_KEY) !== '1') {
      setPendingExtract({ name: step.name, request, unresolved });
    } else {
      void extractToSidebar(step.name, request);
    }
  };

  /** Insert the clipboard's step/request after `afterId` (or at the end). */
  const pasteFromClipboard = (afterId: string | null) => {
    const item = useClipboard.getState().item;
    if (!stepPasteable(item)) return;
    const current = useRoutines.getState().openRoutine?.steps ?? [];
    const step = stepFromClipboardItem(item);
    const at = afterId ? seqOfStep(current, afterId) : null;
    const seq = at?.seq ?? { path: [] };
    const index = at ? at.index + 1 : current.length;
    setSteps(insertStep(current, seq, index, step));
    setSelectedId(step.id);
  };

  if (!routine) return null;

  // The inspector drawer is for editing one step — show it only when exactly
  // one node is selected.
  const selected =
    selectedIds.length === 1 ? (layout.nodes.find((n) => n.id === selectedIds[0]) ?? null) : null;

  const addStep = (slot: InsertSlot, kind: Step['kind']) => {
    setSteps(insertStep(steps, slot.seq, slot.index, newStep(kind)));
    setMenu(null);
  };

  const clipboardItem = useClipboard((s) => s.item);
  const pasteAt = (slot: InsertSlot) => {
    const item = useClipboard.getState().item;
    if (!stepPasteable(item)) return;
    const step = stepFromClipboardItem(item);
    setSteps(insertStep(steps, slot.seq, slot.index, step));
    setSelectedId(step.id);
    setMenu(null);
  };
  // Renames go through renameStep so `{{slug.…}}` references follow along.
  const patch = (id: string, p: Record<string, unknown>) => {
    let next = steps;
    let rest = p;
    if (typeof p.name === 'string') {
      next = renameStep(next, id, p.name);
      const { name: _name, ...others } = p;
      rest = others;
    }
    if (Object.keys(rest).length > 0) next = updateStep(next, id, rest);
    setSteps(next);
  };
  const del = (id: string) => {
    setSteps(removeStep(steps, id));
    if (selectedIds.includes(id)) {
      setNodeSelection(
        selectedIds.filter((x) => x !== id),
        anchorId === id ? null : anchorId,
      );
    }
  };

  /** Insert the request dropped from the sidebar, linked or as a snapshot. */
  const addDropped = async (mode: 'reference' | 'copy') => {
    const choice = dropChoice;
    setDropChoice(null);
    if (!choice) return;
    try {
      const node = unwrap(await commands.readRequest(choice.path));
      const step: Step = {
        ...requestStep(node.name, node.request),
        ...(mode === 'reference' ? { sourceId: node.id } : {}),
      };
      setSteps(insertStep(steps, choice.slot.seq, choice.slot.index, step));
    } catch {
      // Source unreadable — ignore the drop.
    }
  };

  // A dragged-in routine becomes a subroutine reference (always a reference,
  // never a copy) — no reference/copy chooser, unlike requests.
  const addRoutineRef = async (slot: InsertSlot, path: string) => {
    try {
      const child = unwrap(await commands.readRoutine(path));
      const step: Step = {
        kind: 'subroutine',
        id: crypto.randomUUID(),
        name: child.name,
        sourceId: child.id,
        inputs: [],
      };
      setSteps(insertStep(steps, slot.seq, slot.index, step));
    } catch {
      // Unreadable routine — ignore the drop.
    }
  };

  return (
    <div className="flex h-full min-w-0 flex-col bg-bg">
      <header className="flex h-11 shrink-0 items-center gap-3 border-b border-border px-3">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-method-patch">
          {t.routines.canvas.routineTag}
        </span>
        <input
          value={routine.name}
          onChange={(e) => renameRoutine(e.target.value)}
          className="min-w-0 flex-1 rounded-control bg-transparent px-1.5 py-1 text-sm font-semibold text-fg hover:bg-surface-2 focus-visible:bg-surface-2"
        />
        {/* Save state: a spinner (saving) crossfades with a check (saved). */}
        <span
          className="relative flex size-4 shrink-0 items-center justify-center text-subtle"
          title={dirty ? t.routines.canvas.saving : t.routines.canvas.saved}
        >
          <span
            className={cn(
              'absolute size-3 rounded-full border-[1.5px] border-current border-t-transparent transition-opacity duration-300',
              dirty ? 'animate-spin opacity-100' : 'opacity-0',
            )}
          />
          <CheckIcon
            size={13}
            weight="bold"
            aria-hidden
            className={cn(
              'absolute transition-opacity duration-300',
              dirty ? 'opacity-0' : 'opacity-100',
            )}
          />
        </span>
        {runError && !running && (
          <span
            title={runError}
            className="max-w-40 truncate font-mono text-[10px] text-status-server-error"
          >
            {runError}
          </span>
        )}
        <button
          type="button"
          disabled={!running && steps.length === 0}
          onClick={() => (running ? useRun.getState().cancel() : void useRun.getState().run())}
          title={running ? t.routines.canvas.stopRunTitle : t.routines.canvas.runRoutine}
          className={cn(
            'flex items-center gap-1.5 rounded-control border px-3 py-1 text-xs font-medium transition-colors',
            running
              ? 'border-border bg-surface-2 text-muted hover:border-status-server-error/60 hover:text-status-server-error'
              : 'border-accent/40 bg-accent-soft text-accent hover:border-accent',
          )}
        >
          {running ? (
            <span className="size-2 animate-pulse rounded-full bg-accent" />
          ) : (
            <PlayIcon size={10} aria-hidden />
          )}
          {running ? t.routines.canvas.stop : t.routines.canvas.run}
        </button>
        <div className="flex items-center rounded-control border border-border bg-surface p-0.5 text-muted">
          <ZoomButton onClick={() => setZoom((z) => clampZoom(z - 0.1))}>
            <MinusIcon size={11} aria-hidden />
          </ZoomButton>
          <span className="w-9 text-center font-mono text-[10.5px] text-subtle tabular-nums">
            {Math.round(zoom * 100)}%
          </span>
          <ZoomButton onClick={() => setZoom((z) => clampZoom(z + 0.1))}>
            <PlusIcon size={11} aria-hidden />
          </ZoomButton>
        </div>
        <button
          type="button"
          onClick={() => openPath && void remove(openPath)}
          className="rounded-control px-2 py-1 text-xs text-muted hover:bg-surface-2 hover:text-status-server-error"
        >
          {t.common.delete}
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Wrapper pins the run-progress strip to the canvas viewport —
            inside the scroll container it would scroll away with content. */}
        <div className="relative flex min-w-0 flex-1">
          <div
            ref={scrollRef}
            // select-none: cards/labels are chrome with context menus — WebKit
            // would select the word under a right-click otherwise.
            className="relative min-w-0 flex-1 select-none overflow-auto"
            onClick={() => {
              // A node drop lands as a background click — don't clear selection.
              if (justDraggedRef.current) return;
              setSelectedId(null);
              setMenu(null);
              setDropChoice(null);
            }}
            onDragOver={(e) => {
              // Requests and routines can land here; folders keep the forbidden cursor.
              const t = e.dataTransfer.types;
              if (droppable && (t.includes(DRAG_MIME) || t.includes(ROUTINE_DRAG_MIME))) {
                e.preventDefault();
              }
            }}
            onDrop={(e) => {
              // Dropping on open canvas appends at the end of the flow.
              const slot = layout.inserts.find(
                (s) => s.seq.path.length === 0 && s.index === steps.length,
              );
              if (!slot) return;
              const reqPath = e.dataTransfer.getData(DRAG_MIME);
              const routinePath = e.dataTransfer.getData(ROUTINE_DRAG_MIME);
              if (reqPath.endsWith('.relay.yaml')) {
                e.preventDefault();
                setDropChoice({ slot, path: reqPath });
              } else if (routinePath.endsWith('.routine.yaml')) {
                e.preventDefault();
                void addRoutineRef(slot, routinePath);
              }
            }}
            onContextMenu={(e) => {
              const clip = useClipboard.getState().item;
              openContextMenu(e, [
                {
                  label: t.routines.canvas.runRoutine,
                  disabled: running || steps.length === 0,
                  run: () => void useRun.getState().run(),
                },
                {
                  label: t.routines.canvas.findReplace,
                  hint: '⌘F',
                  disabled: steps.length === 0,
                  run: () => useRoutines.getState().setSearchOpen(true),
                },
                'separator',
                {
                  label:
                    clip?.kind === 'step'
                      ? t.routines.canvas.pasteStep
                      : t.routines.canvas.pasteRequest,
                  hint: '⌘V',
                  disabled: !stepPasteable(clip),
                  run: () => pasteFromClipboard(null),
                },
              ]);
            }}
          >
            <div
              className="flex"
              style={{
                width: `max(100%, ${layout.width * zoom}px)`,
                height: `max(100%, ${layout.height * zoom}px)`,
                backgroundImage:
                  'radial-gradient(color-mix(in srgb, var(--border-strong) 55%, transparent) 1px, transparent 1.5px)',
                backgroundSize: '22px 22px',
              }}
            >
              {/* my-auto centers the flow vertically when it fits the viewport. */}
              <div
                className="my-auto shrink-0"
                style={{ width: layout.width * zoom, height: layout.height * zoom }}
              >
                <div
                  ref={scaledRef}
                  style={{
                    width: layout.width,
                    height: layout.height,
                    transform: `scale(${zoom})`,
                    transformOrigin: 'top left',
                  }}
                  className="relative"
                >
                  <svg
                    width={layout.width}
                    height={layout.height}
                    className="absolute inset-0 overflow-visible"
                  >
                    {layout.edges.map((e) => (
                      <g key={e.id}>
                        <path
                          d={edgePath(e)}
                          fill="none"
                          stroke="var(--border-strong)"
                          strokeWidth={1.5}
                          strokeLinecap="round"
                          strokeDasharray={e.stub ? '2 5' : undefined}
                        />
                        {/* Port dots where edges meet cards. */}
                        <circle cx={e.x2} cy={e.y2} r={2.5} fill="var(--border-strong)" />
                        {!e.stub && (
                          <circle cx={e.x1} cy={e.y1} r={2.5} fill="var(--border-strong)" />
                        )}
                      </g>
                    ))}
                  </svg>

                  {layout.edges
                    .filter((e) => e.label)
                    .map((e) => (
                      <span
                        key={`label-${e.id}`}
                        style={{ left: (e.x1 + e.x2) / 2, top: (e.y1 + e.y2) / 2 }}
                        className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-pill border border-border bg-surface px-1.5 py-px font-mono text-[9px] uppercase tracking-wide text-muted shadow-pane"
                      >
                        {e.label}
                      </span>
                    ))}

                  <InputsCard
                    x={layout.inputs.x}
                    y={layout.inputs.y}
                    inputs={normalizeConfig(routine.config).inputs}
                    onOpen={() => setEditingInputs(true)}
                  />

                  {layout.nodes.map((n) => (
                    <NodeCard
                      key={n.id}
                      node={n}
                      selected={selectedIds.includes(n.id)}
                      dragging={nodeDrag?.id === n.id}
                      onDragPointerDown={(e) => beginNodeDrag(e, n.id)}
                      refInfo={refInfoFor(n.step)}
                      onSelect={(e) => {
                        e.stopPropagation();
                        // Suppress the click that ends a drag-reorder.
                        if (justDraggedRef.current) return;
                        // ⌘/ctrl toggles, shift ranges (in flow order); a plain
                        // click selects just this node.
                        const order = flattenSteps(steps).map((s) => s.id);
                        const { selection, anchor } = nextSelection(
                          selectedIds,
                          anchorId,
                          n.id,
                          order,
                          { toggle: e.metaKey || e.ctrlKey, range: e.shiftKey },
                        );
                        setNodeSelection(selection, anchor);
                        setMenu(null);
                      }}
                      onOpen={
                        n.step.kind === 'request' && !n.step.sourceId
                          ? () => setEditingId(n.id)
                          : null
                      }
                      onRun={() => requestSingleRun(n.id)}
                      onContextMenu={(e) => {
                        // Right-click acts on this node without selecting it, so
                        // the inspector drawer stays closed.
                        setMenu(null);
                        const clip = useClipboard.getState().item;
                        // Every other step is a "move before/after" target; a
                        // node can't move relative to itself or its own branches.
                        const inSubtree = new Set(flattenSteps([n.step]).map((s) => s.id));
                        const moveTargets = flattenSteps(steps).filter((s) => !inSubtree.has(s.id));
                        const moveList = (offset: 0 | 1): MenuEntry[] =>
                          moveTargets.map((target) => ({
                            label: target.name || t.routines.steps[target.kind],
                            run: () => {
                              const at = seqOfStep(steps, target.id);
                              if (at) setSteps(moveStep(steps, n.id, at.seq, at.index + offset));
                            },
                          }));
                        openContextMenu(e, [
                          {
                            label: t.routines.canvas.runThisStep,
                            disabled: running,
                            run: () => requestSingleRun(n.id),
                          },
                          {
                            label: t.routines.canvas.runToHere,
                            disabled: running,
                            run: () => void useRun.getState().run(n.id),
                          },
                          ...(recordFor(useRun.getState().report, n.id)?.response
                            ? [
                                {
                                  label: t.routines.canvas.viewLastResponse,
                                  run: () => setViewingId(n.id),
                                },
                              ]
                            : []),
                          // Freeze: serve the last response on re-runs instead
                          // of sending. Only offered once a response exists.
                          ...(n.step.kind === 'request' && n.step.frozen
                            ? [
                                {
                                  label: t.routines.canvas.unfreezeResponse,
                                  run: () => setSteps(updateStep(steps, n.id, { frozen: false })),
                                },
                              ]
                            : n.step.kind === 'request' &&
                                recordFor(useRun.getState().report, n.id)?.response
                              ? [
                                  {
                                    label: t.routines.canvas.freezeResponse,
                                    run: () => setSteps(updateStep(steps, n.id, { frozen: true })),
                                  },
                                ]
                              : []),
                          ...(n.step.kind === 'request' && !n.step.sourceId
                            ? [
                                {
                                  label: t.routines.canvas.openFullEditor,
                                  run: () => setEditingId(n.id),
                                },
                                {
                                  label: t.routines.canvas.extractToSidebar,
                                  run: () => requestExtractToSidebar(n.id),
                                },
                              ]
                            : []),
                          {
                            label: t.routines.canvas.move,
                            disabled: moveTargets.length === 0,
                            submenu: [
                              { label: t.routines.canvas.before, submenu: moveList(0) },
                              { label: t.routines.canvas.after, submenu: moveList(1) },
                            ],
                          },
                          'separator' as const,
                          {
                            label: t.routines.canvas.copyStep,
                            hint: '⌘C',
                            run: () =>
                              useClipboard
                                .getState()
                                .set({ kind: 'step', step: structuredClone(n.step) }),
                          },
                          {
                            label: t.routines.canvas.pasteAfter,
                            hint: '⌘V',
                            disabled: !stepPasteable(clip),
                            run: () => pasteFromClipboard(n.id),
                          },
                          'separator' as const,
                          {
                            label: t.routines.canvas.deleteStep,
                            danger: true,
                            run: () => del(n.id),
                          },
                        ]);
                      }}
                    />
                  ))}

                  {/* Drop indicator while drag-reordering a node. */}
                  {nodeDrag?.slot && (
                    <div
                      className="pointer-events-none absolute z-10 rounded-full bg-accent shadow-pop"
                      style={{
                        left: nodeDrag.slot.x - 2,
                        top: nodeDrag.slot.y - NODE_H / 2,
                        width: 4,
                        height: NODE_H,
                      }}
                    />
                  )}

                  {layout.inserts.map((slot) => {
                    const hot = dragSlot === slot.id;
                    return (
                      <button
                        key={slot.id}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMenu(menu?.id === slot.id ? null : slot);
                        }}
                        onDragOver={(e) => {
                          if (!droppable) return;
                          e.preventDefault();
                          e.stopPropagation();
                          setDragSlot(slot.id);
                        }}
                        onDragLeave={() => setDragSlot((cur) => (cur === slot.id ? null : cur))}
                        onDrop={(e) => {
                          e.stopPropagation();
                          setDragSlot(null);
                          const reqPath = e.dataTransfer.getData(DRAG_MIME);
                          const routinePath = e.dataTransfer.getData(ROUTINE_DRAG_MIME);
                          if (reqPath.endsWith('.relay.yaml')) {
                            e.preventDefault();
                            setMenu(null);
                            setDropChoice({ slot, path: reqPath });
                          } else if (routinePath.endsWith('.routine.yaml')) {
                            e.preventDefault();
                            setMenu(null);
                            void addRoutineRef(slot, routinePath);
                          }
                        }}
                        // Center-anchored so the hit box can grow in place; the
                        // box itself is invisible (visuals live on the layers
                        // below), so its width/height snapping doesn't show.
                        // left/top snap too — slot ids are positional and the
                        // buttons get recycled across routines/layout changes.
                        style={{ left: slot.x, top: slot.y }}
                        className={cn(
                          'group absolute z-10 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center',
                          droppable ? 'size-9' : 'size-5',
                        )}
                        title={t.routines.canvas.addStep}
                      >
                        {/* Dashed drop ring — scales in from the face's size and
                            spins while a request is airborne; the two layers
                            crossfade so it reads as one circle morphing. Both
                            are pointer-events-none: a drag crossing onto a
                            child would otherwise fire dragleave on the button
                            and flicker the hot state. */}
                        <span
                          aria-hidden
                          className={cn(
                            'pointer-events-none absolute flex size-7 items-center justify-center rounded-full transition duration-200',
                            !droppable && 'scale-[0.71] text-subtle opacity-0',
                            droppable &&
                              (hot
                                ? 'scale-110 bg-[color-mix(in_srgb,var(--accent)_12%,var(--bg))] text-accent'
                                : 'bg-bg text-subtle'),
                          )}
                        >
                          <svg
                            viewBox="0 0 28 28"
                            aria-hidden="true"
                            className={cn(
                              'size-full motion-reduce:animate-none',
                              // Spin only while airborne; the reset to 0° on
                              // drag end hides inside the fade — the dash
                              // pattern is rotationally symmetric.
                              droppable && 'animate-slot-spin',
                              hot && '[animation-duration:1.6s]',
                            )}
                          >
                            {/* 10 even dash segments over the circumference
                                (2π·12.5 ≈ 78.5) so the rotation loops with
                                no visible seam. */}
                            <circle
                              cx="14"
                              cy="14"
                              r="12.5"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="1.5"
                              strokeLinecap="round"
                              strokeDasharray="3 4.854"
                            />
                          </svg>
                        </span>
                        {/* “+” face — grows to the ring's diameter as it fades,
                            and back again when the drag ends. */}
                        <span
                          aria-hidden
                          className={cn(
                            'pointer-events-none absolute flex size-5 items-center justify-center rounded-full border transition duration-200',
                            droppable
                              ? 'scale-[1.4] opacity-0'
                              : menu?.id === slot.id
                                ? 'scale-110 border-accent bg-accent text-accent-fg'
                                : 'border-border bg-bg text-subtle group-hover:scale-110 group-hover:border-accent group-hover:bg-accent-soft group-hover:text-accent',
                          )}
                        >
                          <PlusIcon size={10} weight="bold" />
                        </span>
                      </button>
                    );
                  })}

                  {menu && (
                    <div
                      style={{ left: menu.x + 16, top: menu.y - 10 }}
                      className="absolute z-20 w-44 overflow-hidden rounded-card border border-border bg-surface py-1 shadow-pop"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <p className="px-3 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wider text-subtle">
                        {t.routines.canvas.insertStep}
                      </p>
                      {ADD_KINDS.map((kind) => (
                        <button
                          key={kind}
                          type="button"
                          onClick={() => addStep(menu, kind)}
                          className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-[13px] text-fg hover:bg-surface-2"
                        >
                          <span
                            className="flex size-5 shrink-0 items-center justify-center rounded-[6px]"
                            style={{
                              background: kindTint(KIND_META[kind].color),
                              color: KIND_META[kind].color,
                            }}
                          >
                            <KindIcon kind={kind} />
                          </span>
                          {t.routines.steps[kind]}
                        </button>
                      ))}
                      {stepPasteable(clipboardItem) && (
                        <>
                          <div className="mx-3 my-1 border-t border-border" />
                          <button
                            type="button"
                            onClick={() => pasteAt(menu)}
                            className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-[13px] text-fg hover:bg-surface-2"
                          >
                            <span className="flex size-5 shrink-0 items-center justify-center rounded-[6px] bg-surface-3 text-muted">
                              <CopyStepIcon />
                            </span>
                            <span className="min-w-0">
                              {clipboardItem.kind === 'request'
                                ? t.routines.canvas.pasteRequest
                                : t.routines.canvas.pasteStep}
                              <span className="block truncate text-[10.5px] text-subtle">
                                {clipboardItem.kind === 'request'
                                  ? clipboardItem.node.name
                                  : clipboardItem.step.name}
                              </span>
                            </span>
                          </button>
                        </>
                      )}
                    </div>
                  )}

                  {dropChoice && (
                    <div
                      style={{ left: dropChoice.slot.x + 16, top: dropChoice.slot.y - 10 }}
                      className="absolute z-20 w-56 overflow-hidden rounded-card border border-border bg-surface py-1 shadow-pop"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <p className="px-3 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wider text-subtle">
                        {t.routines.canvas.addRequest}
                      </p>
                      <button
                        type="button"
                        onClick={() => void addDropped('reference')}
                        className="block w-full px-3 py-1.5 text-left hover:bg-surface-2"
                      >
                        <span className="flex items-center gap-1.5 text-[13px] text-fg">
                          <span className="text-accent">
                            <LinkIcon />
                          </span>
                          {t.routines.canvas.reference}
                        </span>
                        <span className="block pl-[21px] text-[10.5px] text-subtle">
                          {t.routines.canvas.referenceHint}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void addDropped('copy')}
                        className="block w-full px-3 py-1.5 text-left hover:bg-surface-2"
                      >
                        <span className="flex items-center gap-1.5 text-[13px] text-fg">
                          <span className="text-muted">
                            <CopyStepIcon />
                          </span>
                          {t.common.copy}
                        </span>
                        <span className="block pl-[21px] text-[10.5px] text-subtle">
                          {t.routines.canvas.copySnapshotHint}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
          <RunProgressStrip steps={steps} />
        </div>

        {selected && (
          <Inspector
            step={selected.step}
            refInfo={refInfoFor(selected.step)}
            record={recordFor(report, selected.id)}
            suggestions={suggestions}
            sourceInputs={
              selected.step.kind === 'subroutine' && selected.step.sourceId
                ? (refRoutines[selected.step.sourceId]?.config?.inputs ?? [])
                : null
            }
            onExpandResponse={() => setViewingId(selected.id)}
            onPatch={(p) => patch(selected.id, p)}
            onOpenEditor={
              selected.step.kind === 'request' && !selected.step.sourceId
                ? () => setEditingId(selected.id)
                : null
            }
            onDelete={() => del(selected.id)}
          />
        )}
      </div>

      {(() => {
        const editing = editingId ? flattenSteps(steps).find((s) => s.id === editingId) : null;
        return editing?.kind === 'request' ? (
          <StepRequestEditor
            step={editing}
            suggestions={suggestions}
            onChange={(request) => patch(editing.id, { request })}
            onClose={() => setEditingId(null)}
          />
        ) : null;
      })()}

      {settingsOpen && <RoutineSettings />}

      {editingInputs && (
        <InputsOverlay
          inputs={normalizeConfig(routine.config).inputs}
          onChange={(inputs) => setConfig({ ...normalizeConfig(routine.config), inputs })}
          onClose={() => setEditingInputs(false)}
        />
      )}

      {searchOpen && (
        <FindReplace
          steps={steps}
          config={routine?.config}
          refTargets={refTargets}
          refRequests={refRequests}
          onClose={() => useRoutines.getState().setSearchOpen(false)}
        />
      )}

      {(() => {
        if (!viewingId) return null;
        const record = recordFor(report, viewingId);
        const step = flattenSteps(steps).find((s) => s.id === viewingId);
        return record?.response && step ? (
          <ResponseViewer stepName={step.name} record={record} onClose={() => setViewingId(null)} />
        ) : null;
      })()}

      {pendingExtract && (
        <ExtractWarning
          name={pendingExtract.name}
          unresolved={pendingExtract.unresolved}
          onCancel={() => setPendingExtract(null)}
          onConfirm={(dontShowAgain) => {
            if (dontShowAgain) localStorage.setItem(HIDE_EXTRACT_WARNING_KEY, '1');
            const { name, request } = pendingExtract;
            setPendingExtract(null);
            void extractToSidebar(name, request);
          }}
        />
      )}

      {pendingRun && (
        <OverlayModal
          onClose={() => setPendingRun(null)}
          panelClassName="w-96 overflow-hidden rounded-card border border-border bg-surface shadow-pop"
        >
          <header className="border-b border-border px-4 py-2.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-subtle">
              {t.routines.run.missingDataTitle}
            </span>
          </header>
          <div className="p-4">
            <p className="text-[12.5px] leading-relaxed text-muted">
              <span className="font-medium text-fg">{pendingRun.target.name}</span>{' '}
              {t.routines.run.missingDataBody}
            </p>
            <div className="mt-2.5 flex flex-col gap-1">
              {pendingRun.missing.map((s, i) => (
                <div key={s.id} className="flex items-center gap-2 text-[12.5px] text-fg">
                  <span className="w-4 text-right font-mono text-[10px] text-subtle">{i + 1}.</span>
                  <span
                    className="flex size-5 shrink-0 items-center justify-center rounded-[6px]"
                    style={{
                      background: kindTint(KIND_META[s.kind].color),
                      color: KIND_META[s.kind].color,
                    }}
                  >
                    <KindIcon kind={s.kind} />
                  </span>
                  <span className="truncate">{s.name}</span>
                </div>
              ))}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingRun(null)}
                className="rounded-control border border-border px-3 py-1.5 text-xs text-muted hover:bg-surface-2 hover:text-fg"
              >
                {t.common.cancel}
              </button>
              <button
                type="button"
                onClick={() => {
                  const ids = [...pendingRun.missing.map((s) => s.id), pendingRun.target.id];
                  setPendingRun(null);
                  void useRun.getState().runSteps(ids);
                }}
                className="flex items-center gap-1.5 rounded-control bg-accent px-3 py-1.5 text-xs font-medium text-accent-fg hover:opacity-90"
              >
                <PlayIcon size={9} aria-hidden />
                {t.routines.run.runNSteps(pendingRun.missing.length + 1)}
              </button>
            </div>
          </div>
        </OverlayModal>
      )}
    </div>
  );
}

/** Warning shown when an extraction leaves `{{…}}` references as plain text. */
function ExtractWarning({
  name,
  unresolved,
  onCancel,
  onConfirm,
}: {
  name: string;
  unresolved: string[];
  onCancel: () => void;
  onConfirm: (dontShowAgain: boolean) => void;
}) {
  const t = useI18n((s) => s.t);
  const [dontShowAgain, setDontShowAgain] = useState(false);
  return (
    <OverlayModal
      onClose={onCancel}
      panelClassName="w-96 overflow-hidden rounded-card border border-border bg-surface shadow-pop"
    >
      <header className="border-b border-border px-4 py-2.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-subtle">
          {t.routines.extract.title}
        </span>
      </header>
      <div className="p-4">
        <p className="text-[12.5px] leading-relaxed text-muted">
          {t.routines.extract.bodyBefore} <span className="font-medium text-fg">{name}</span>{' '}
          {t.routines.extract.bodyAfter}
        </p>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {unresolved.map((ref) => (
            <span
              key={ref}
              className="rounded-pill bg-surface-2 px-2 py-0.5 font-mono text-[11px] text-fg"
            >
              {ref}
            </span>
          ))}
        </div>
        <label className="mt-4 flex cursor-pointer items-center gap-2 text-[11.5px] text-muted">
          <input
            type="checkbox"
            checked={dontShowAgain}
            onChange={(e) => setDontShowAgain(e.target.checked)}
            className="accent-[var(--accent)]"
          />
          {t.routines.extract.dontShowAgain}
        </label>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-control border border-border px-3 py-1.5 text-xs text-muted hover:bg-surface-2 hover:text-fg"
          >
            {t.common.cancel}
          </button>
          <button
            type="button"
            onClick={() => onConfirm(dontShowAgain)}
            className="rounded-control bg-accent px-3 py-1.5 text-xs font-medium text-accent-fg hover:opacity-90"
          >
            {t.routines.extract.extractAsText}
          </button>
        </div>
      </div>
    </OverlayModal>
  );
}

function ZoomButton({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex size-6 items-center justify-center rounded-control hover:bg-surface-2 hover:text-fg"
    >
      {children}
    </button>
  );
}

/** Compact "time since" for a node's last run (exact time is in the tooltip). */
function formatAgo(ts: number): string {
  const r = tr().routines.result;
  const secs = Math.round((Date.now() - ts) / 1000);
  if (secs < 5) return r.justNow;
  if (secs < 60) return r.secondsAgo(secs);
  const mins = Math.round(secs / 60);
  if (mins < 60) return r.minutesAgo(mins);
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return r.hoursAgo(hrs);
  return r.daysAgo(Math.round(hrs / 24));
}

/** The full last-run detail shown on hover — exact time, result, and timing. */
function runTooltip(step: Step, record: StepRunRecord): string {
  const r = tr().routines.result;
  const lines: string[] = [];
  if (record.finishedAt != null) {
    lines.push(r.lastRun(new Date(record.finishedAt).toLocaleString()));
  }
  if (record.state === 'failed') {
    lines.push(r.failedDetail(record.detail));
  } else if (record.state === 'skipped') {
    lines.push(r.skippedDetail(record.detail));
  } else if (step.kind === 'request' && record.response) {
    lines.push(`${record.response.status} ${record.response.statusText}`.trim());
    lines.push(formatSize(record.response.sizeBytes));
  } else if (step.kind === 'condition' && record.conditionResult != null) {
    lines.push(r.branchTaken(record.conditionResult));
  } else if (step.kind === 'assert' && record.conditionResult != null) {
    lines.push(record.conditionResult ? r.assertPassed : r.assertFailed);
  } else if (step.kind === 'extract' && record.vars) {
    lines.push(r.varsCaptured(record.vars.length));
  } else if ((step.kind === 'select' || step.kind === 'prompt') && record.vars) {
    for (const v of record.vars) lines.push(`${v.name} = ${v.value}`);
  }
  if (record.durationMs != null) {
    lines.push(`${Math.round(record.durationMs)} ms`);
  }
  return lines.join('\n');
}

/** The last-run summary shown in a node's footer, if any. */
function RunResult({ step, record }: { step: Step; record: StepRunRecord }) {
  const t = useI18n((s) => s.t);
  if (record.state === 'failed') {
    return (
      <span className="truncate text-status-server-error">
        {record.detail ?? t.routines.result.failed}
      </span>
    );
  }
  if (record.state === 'skipped') {
    return (
      <span className="truncate text-subtle">{t.routines.result.skipped(record.detail ?? '')}</span>
    );
  }
  switch (step.kind) {
    case 'request':
      return record.response ? (
        <>
          <span className={cn('font-semibold', statusColor(record.response.status))}>
            {record.response.status}
          </span>
          <span className="text-muted">· {Math.round(record.durationMs ?? 0)} ms</span>
        </>
      ) : null;
    case 'condition':
      return (
        <span className="text-muted">
          →{' '}
          <span className="text-fg">
            {record.conditionResult ? t.routines.result.thenBranch : t.routines.result.elseBranch}
          </span>
        </span>
      );
    case 'assert':
      // A failed assert lands in the `failed` branch above; here it passed.
      return <span className="text-status-success">{t.routines.result.passed}</span>;
    case 'extract':
      return (
        <span className="truncate text-muted">
          {(record.vars ?? []).map((v) => `${v.name} = ${v.value}`).join('  ') ||
            t.routines.result.noVars}
        </span>
      );
    case 'delay':
      return <span className="text-muted">{t.routines.result.waited(record.durationMs ?? 0)}</span>;
    case 'select':
    case 'prompt':
      return (
        <span className="truncate text-muted">
          {(record.vars ?? []).map((v) => `${v.name} = ${v.value}`).join('  ') || '—'}
        </span>
      );
  }
}

// ── Run progress strip ───────────────────────────────────────────────────────

/** A planned step's place in the run, as the strip tells it. */
type SegmentState = 'queued' | 'running' | 'succeeded' | 'failed' | 'skipped';

const SEGMENT_BAR: Record<SegmentState, string> = {
  queued: 'bg-border-strong/70',
  running: 'animate-pulse bg-accent motion-reduce:animate-none',
  succeeded: 'bg-accent',
  failed: 'bg-status-server-error',
  skipped: 'border border-border-strong bg-transparent',
};

/**
 * One badge per planned step, pinned bottom-center of the canvas: filled as
 * steps finish, pulsing on the one in flight, hollow for steps the run never
 * reached (branch not taken, invalid reference, aborted by a failure).
 * Clicking a badge focuses its node. Lingers briefly after the run settles.
 */
function RunProgressStrip({ steps }: { steps: Step[] }) {
  const t = useI18n((s) => s.t);
  const running = useRun((s) => s.running);
  const plan = useRun((s) => s.plan);
  const live = useRun((s) => s.live);
  const [visible, setVisible] = useState(false);

  const segmentLabel: Record<SegmentState, string> = {
    queued: t.routines.run.queued,
    running: t.routines.run.running,
    succeeded: t.routines.run.succeeded,
    failed: t.routines.run.failed,
    skipped: t.routines.run.skipped,
  };

  useEffect(() => {
    if (running) {
      setVisible(true);
      return;
    }
    if (!visible) return;
    const t = window.setTimeout(() => setVisible(false), 2600);
    return () => window.clearTimeout(t);
  }, [running, visible]);

  const names = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of flattenSteps(steps)) map.set(s.id, s.name);
    return map;
  }, [steps]);

  // A single-step run gets its feedback on the node itself.
  if (plan.length < 2) return null;

  const stateOf = (id: string): SegmentState => live[id] ?? (running ? 'queued' : 'skipped');
  const done = plan.filter((id) => live[id] && live[id] !== 'running').length;
  const failed = plan.some((id) => live[id] === 'failed');
  // Badges shrink as routines grow so the strip never outgrows the canvas.
  const barWidth = plan.length <= 8 ? 26 : plan.length <= 16 ? 16 : 9;

  return (
    <div
      aria-hidden={!visible}
      className={cn(
        'pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center transition-all duration-300',
        visible ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0',
      )}
    >
      <div
        className={cn(
          // Right edge holds shapes, left edge text — shapes get the larger
          // padding (12px + the segments' own 2px vs the counter's 12px).
          'flex max-w-[min(85%,520px)] items-center gap-2 rounded-pill border border-border bg-surface/95 py-1 pl-3 pr-3 shadow-pop backdrop-blur-md',
          visible && 'pointer-events-auto',
        )}
      >
        <span
          className={cn(
            'shrink-0 font-mono text-[10px] tabular-nums',
            failed ? 'text-status-server-error' : 'text-subtle',
          )}
        >
          {done}/{plan.length}
        </span>
        <div className="flex min-w-0 items-center">
          {plan.map((id, i) => {
            const state = stateOf(id);
            return (
              <button
                key={id}
                type="button"
                tabIndex={-1}
                title={`${i + 1} · ${names.get(id) ?? t.routines.run.stepFallback} · ${segmentLabel[state]}`}
                onClick={() => focusNode(id)}
                className="group/seg px-0.5 py-2"
              >
                <span
                  style={{ width: barWidth }}
                  className={cn(
                    'block h-[5px] rounded-full transition-[background-color,transform] duration-300 group-hover/seg:scale-y-150',
                    SEGMENT_BAR[state],
                  )}
                />
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** The synthetic, always-present inputs node — pinned at the flow's start, not
 *  a persisted step. It can't be deleted, moved, or run; clicking it opens the
 *  inputs editor (the settings modal edits the same `config.inputs`). */
function InputsCard({
  x,
  y,
  inputs,
  onOpen,
}: {
  x: number;
  y: number;
  inputs: RoutineInput[];
  onOpen: () => void;
}) {
  const t = useI18n((s) => s.t);
  const named = inputs.filter((i) => i.name.trim());
  const color = 'var(--accent)';
  return (
    <div
      style={{ left: x, top: y - NODE_H / 2, width: NODE_W, height: NODE_H }}
      className="group absolute flex flex-col overflow-hidden rounded-card border border-dashed border-border bg-surface shadow-pane transition-[border-color,box-shadow] hover:border-border-strong hover:shadow-pop"
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onOpen();
        }}
        onDoubleClick={onOpen}
        title={t.routines.inputs.editTitle}
        className="flex min-h-0 min-w-0 flex-1 flex-col text-left"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 px-2.5">
          <span
            className="flex size-6 shrink-0 items-center justify-center rounded-[7px]"
            style={{ background: kindTint(color), color }}
          >
            <BracketsCurlyIcon size={14} aria-hidden />
          </span>
          <span className="flex min-w-0 flex-col">
            <span
              className="text-[9px] font-semibold uppercase leading-tight tracking-[0.08em]"
              style={{ color }}
            >
              {t.routines.inputs.title}
            </span>
            <span className="truncate text-[13px] font-semibold leading-tight text-fg">
              {named.length ? t.routines.inputs.count(named.length) : t.routines.inputs.none}
            </span>
          </span>
        </div>
        <div className="flex min-w-0 shrink-0 items-center border-t border-border bg-surface-2/50 px-2.5 py-[5px] font-mono text-[10.5px] leading-none text-subtle">
          <span className="truncate">
            {named.length ? named.map((i) => i.name.trim()).join(', ') : t.routines.inputs.declare}
          </span>
        </div>
      </button>
    </div>
  );
}

/** Focused editor for the routine's declared inputs, opened from the inputs
 *  node. The routine-settings modal edits the same list. */
function InputsOverlay({
  inputs,
  onChange,
  onClose,
}: {
  inputs: RoutineInput[];
  onChange: (inputs: RoutineInput[]) => void;
  onClose: () => void;
}) {
  const t = useI18n((s) => s.t);
  return (
    <OverlayModal
      onClose={onClose}
      panelClassName="flex max-h-full w-[460px] flex-col overflow-hidden rounded-card border border-border bg-surface shadow-pop"
    >
      <header className="flex shrink-0 items-center justify-between border-b border-border px-4 py-2.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-subtle">
          {t.routines.inputs.overlayTitle}
        </span>
        <button
          type="button"
          onClick={onClose}
          title={t.routines.closeEsc}
          className="rounded-control p-1 text-muted hover:bg-surface-2 hover:text-fg"
        >
          <XIcon size={13} aria-hidden />
        </button>
      </header>
      <div className="flex flex-col gap-3 overflow-y-auto p-4">
        <p className="text-[10.5px] leading-relaxed text-subtle">{t.routines.inputs.description}</p>
        <InputsEditor inputs={inputs} onChange={onChange} />
      </div>
    </OverlayModal>
  );
}

function NodeCard({
  node,
  selected,
  dragging,
  onDragPointerDown,
  refInfo,
  onSelect,
  onOpen,
  onRun,
  onContextMenu,
}: {
  node: PositionedNode;
  selected: boolean;
  dragging: boolean;
  onDragPointerDown: (e: React.PointerEvent) => void;
  refInfo: RefInfo | null;
  onSelect: (e: React.MouseEvent) => void;
  onOpen: (() => void) | null;
  onRun: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  const t = useI18n((s) => s.t);
  const { step } = node;
  const meta = KIND_META[step.kind];
  const namingVerb = useNodeNaming((s) => (s.stepId === step.id ? s.verb : null));
  const live = useRun((s) => s.live[step.id] ?? null);
  const running = useRun((s) => s.running);
  const record = useRun((s) => s.report?.steps.find((r) => r.stepId === step.id) ?? null);

  const missing = refInfo?.status === 'missing';
  const accent = missing ? 'var(--status-server-error)' : meta.color;
  const title = missing
    ? t.routines.canvas.invalidReference
    : refInfo?.status === 'linked'
      ? refInfo.name
      : step.name;
  // Linked steps display the live source request; snapshot as fallback.
  const shownStep: Step =
    refInfo?.status === 'linked' && refInfo.request && step.kind === 'request'
      ? { ...step, request: refInfo.request }
      : step;

  return (
    <div
      style={{ left: node.x, top: node.y - NODE_H / 2, width: NODE_W, height: NODE_H }}
      onContextMenu={onContextMenu}
      onPointerDown={onDragPointerDown}
      className={cn(
        'group absolute flex flex-col overflow-hidden rounded-card border bg-surface transition-[border-color,box-shadow]',
        'touch-none', // pointer-drag owns the gesture; don't let it scroll/pan
        live === 'running'
          ? 'animate-pulse border-accent shadow-pop'
          : live === 'failed'
            ? 'border-status-server-error/60 shadow-pane'
            : selected
              ? 'border-accent shadow-pop ring-2 ring-accent/20'
              : missing
                ? 'border-status-server-error/50 shadow-pane hover:shadow-pop'
                : 'border-border shadow-pane hover:border-border-strong hover:shadow-pop',
        live === 'skipped' && 'opacity-60',
        dragging && 'opacity-40 ring-2 ring-accent',
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        onDoubleClick={onOpen ?? undefined}
        className="flex min-h-0 min-w-0 flex-1 flex-col text-left"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 px-2.5">
          <span
            className="flex size-6 shrink-0 items-center justify-center rounded-[7px]"
            style={{ background: kindTint(accent), color: accent }}
          >
            {missing ? <MissingIcon /> : <KindIcon kind={step.kind} />}
          </span>
          <span className="flex min-w-0 flex-col">
            <span
              className="flex items-center gap-1 text-[9px] font-semibold uppercase leading-tight tracking-[0.08em]"
              style={{ color: accent }}
            >
              {missing ? t.routines.canvas.missing : t.routines.steps[step.kind]}
              {refInfo?.status === 'linked' && <LinkIcon size={9} />}
              {step.kind === 'request' && step.frozen && (
                <SnowflakeIcon size={9} aria-label={t.routines.canvas.frozenBadge} />
              )}
            </span>
            {namingVerb ? (
              <span className="animate-pulse truncate text-[13px] font-semibold leading-tight text-subtle">
                {namingVerb}…
              </span>
            ) : (
              <span
                className={cn(
                  'truncate text-[13px] font-semibold leading-tight',
                  missing ? 'text-muted' : 'text-fg',
                )}
              >
                {title}
              </span>
            )}
          </span>
        </div>
        <div
          title={record && live !== 'running' ? runTooltip(step, record) : undefined}
          className="flex min-w-0 shrink-0 items-center gap-1.5 border-t border-border bg-surface-2/50 px-2.5 py-[5px] font-mono text-[10.5px] leading-none"
        >
          {missing ? (
            <span className="truncate text-status-server-error">
              {t.routines.canvas.sourceDeleted}
            </span>
          ) : record && live !== 'running' ? (
            <>
              <RunResult step={step} record={record} />
              {record.finishedAt != null && (
                <span className="ml-auto shrink-0 text-subtle">{formatAgo(record.finishedAt)}</span>
              )}
            </>
          ) : (
            <StepMeta step={shownStep} />
          )}
        </div>
      </button>
      {!missing && !running && (
        <button
          type="button"
          title={t.routines.canvas.runThisStep}
          onClick={(e) => {
            e.stopPropagation();
            onRun();
          }}
          className="absolute right-1 top-1 hidden size-5 items-center justify-center rounded-full border border-border bg-surface text-muted shadow-pane hover:border-accent hover:text-accent group-hover:flex"
        >
          <PlayIcon size={8} aria-hidden />
        </button>
      )}
    </div>
  );
}

function StepMeta({ step }: { step: Step }) {
  const t = useI18n((s) => s.t);
  switch (step.kind) {
    case 'request':
      return (
        <>
          <span className={cn('shrink-0 font-semibold', methodColor(step.request.method))}>
            {step.request.method}
          </span>
          {step.request.url ? (
            <span className="truncate text-muted">
              {step.request.url.replace(/^https?:\/\//, '')}
            </span>
          ) : (
            <span className="text-subtle">{t.routines.meta.noUrl}</span>
          )}
        </>
      );
    case 'extract': {
      const captures = step.captures.filter((c) => c.var || c.path);
      return captures.length ? (
        <span className="truncate text-muted">
          {captures.map((c) => `${c.var || '·'} ← ${c.path}`).join('   ')}
        </span>
      ) : (
        <span className="text-subtle">{t.routines.meta.noCaptures}</span>
      );
    }
    case 'delay':
      return <span className="text-muted">{step.ms.toLocaleString()} ms</span>;
    case 'condition':
    case 'assert': {
      const rules = condOf(step).rules.filter((r) => r.left.trim());
      if (!rules.length) return <span className="text-subtle">{t.routines.meta.noCondition}</span>;
      if (rules.length === 1)
        return <span className="truncate text-muted">{ruleText(rules[0])}</span>;
      return (
        <span className="truncate text-muted">
          {t.routines.meta.rules(rules.length, condOf(step).combinator)}
        </span>
      );
    }
    case 'select':
      return step.source ? (
        <span className="truncate text-muted">
          {step.capture || '·'} ← {t.routines.meta.pickFrom(step.source)}
        </span>
      ) : (
        <span className="text-subtle">{t.routines.meta.noSource}</span>
      );
    case 'prompt':
      return step.var ? (
        <span className="truncate text-muted">
          {step.var} ← {step.label || t.routines.meta.askOperator}
        </span>
      ) : (
        <span className="text-subtle">{t.routines.meta.noVariable}</span>
      );
    case 'subroutine': {
      const bound = (step.inputs ?? []).filter((a) => a.name.trim() && a.value.trim());
      return bound.length ? (
        <span className="truncate text-muted">
          {bound.map((a) => `${a.name} = ${a.value}`).join('   ')}
        </span>
      ) : (
        <span className="text-subtle">{t.routines.meta.runsThisRoutine}</span>
      );
    }
  }
}

function Inspector({
  step,
  refInfo,
  record,
  suggestions,
  sourceInputs,
  onExpandResponse,
  onPatch,
  onOpenEditor,
  onDelete,
}: {
  step: Step;
  refInfo: RefInfo | null;
  record: StepRunRecord | null;
  suggestions: string[];
  /** Declared inputs of the referenced routine (subroutine steps only). */
  sourceInputs: RoutineInput[] | null;
  onExpandResponse: () => void;
  onPatch: (patch: Record<string, unknown>) => void;
  onOpenEditor: (() => void) | null;
  onDelete: () => void;
}) {
  const t = useI18n((s) => s.t);
  const { copied, copyRef, copyValue } = useCopyRef();
  return (
    <aside className="flex w-72 shrink-0 flex-col border-l border-border bg-surface">
      <div className="flex items-center justify-between border-b border-border px-3 py-2.5">
        <span className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-subtle">
          <span
            className="flex size-5 items-center justify-center rounded-[6px]"
            style={{
              background: kindTint(KIND_META[step.kind].color),
              color: KIND_META[step.kind].color,
            }}
          >
            <KindIcon kind={step.kind} />
          </span>
          {t.routines.inspector.title(t.routines.steps[step.kind])}
        </span>
        <button
          type="button"
          onClick={onDelete}
          className="rounded-control px-1.5 py-0.5 text-xs text-muted hover:bg-surface-2 hover:text-status-server-error"
        >
          {t.common.delete}
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-3">
        {refInfo?.status === 'linked' && step.kind === 'request' && (
          <div className="mb-3 rounded-control border border-border bg-surface-2 p-2.5">
            <p className="flex items-center gap-1.5 text-[11.5px] text-muted">
              <span className="shrink-0 text-accent">
                <LinkIcon />
              </span>
              <span className="min-w-0 truncate">
                {t.routines.inspector.linkedTo}{' '}
                <span className="font-medium text-fg">{refInfo.name}</span>
              </span>
            </p>
            <p className="mt-1 text-[10.5px] text-subtle">{t.routines.inspector.followsOriginal}</p>
            <button
              type="button"
              onClick={() =>
                onPatch({
                  sourceId: null,
                  request: refInfo.request ?? step.request,
                  name: refInfo.name,
                })
              }
              className="mt-2 rounded-control border border-border bg-surface px-2 py-1 text-[11px] text-muted hover:text-fg"
            >
              {t.routines.inspector.detachAsCopy}
            </button>
          </div>
        )}

        {refInfo?.status === 'linked' && step.kind === 'subroutine' && (
          <div className="mb-3 rounded-control border border-border bg-surface-2 p-2.5">
            <p className="flex items-center gap-1.5 text-[11.5px] text-muted">
              <span className="shrink-0 text-accent">
                <LinkIcon />
              </span>
              <span className="min-w-0 truncate">
                {t.routines.inspector.runs}{' '}
                <span className="font-medium text-fg">{refInfo.name}</span>
              </span>
            </p>
            <p className="mt-1 text-[10.5px] text-subtle">
              {t.routines.inspector.exposesAs}{' '}
              <span className="font-mono">
                {'{{'}
                {slugify(step.name)}.…{'}}'}
              </span>
              .
            </p>
          </div>
        )}

        {refInfo?.status === 'missing' && (
          <div className="mb-3 rounded-control border border-status-server-error/30 bg-status-server-error/5 p-2.5">
            <p className="text-[11.5px] text-status-server-error">
              {t.routines.inspector.missingRef(step.kind === 'subroutine')}
            </p>
            <p className="mt-1 text-[10.5px] text-subtle">{t.routines.inspector.skippedWhenRun}</p>
          </div>
        )}

        {!refInfo && (
          <Field label={t.common.name}>
            <input
              value={step.name}
              onChange={(e) => onPatch({ name: e.target.value })}
              className="w-full rounded-control border border-border bg-surface-2 px-2 py-1.5 text-[13px] text-fg focus-visible:border-accent"
            />
          </Field>
        )}

        {(step.kind === 'request' || step.kind === 'subroutine') && (
          <button
            type="button"
            title={t.routines.inspector.copyReference}
            onClick={() => copyRef(`${slugify(step.name)}.body`)}
            className="-mt-2 mb-3 block max-w-full truncate font-mono text-[10.5px] text-subtle hover:text-accent"
          >
            {'{{'}
            {slugify(refInfo?.status === 'linked' ? refInfo.name : step.name)}.…{'}}'}
          </button>
        )}

        {step.kind === 'subroutine' && (
          <Field label={t.routines.inputs.title}>
            <div className="flex flex-col gap-2">
              {(sourceInputs ?? []).map((input) => {
                const bound = (step.inputs ?? []).find((a) => a.name === input.name);
                return (
                  <div key={input.name}>
                    <span className="mb-0.5 block font-mono text-[10.5px] text-subtle">
                      {input.name}
                    </span>
                    <VarInput
                      value={bound?.value ?? ''}
                      spellCheck={false}
                      placeholder={
                        input.default
                          ? t.routines.inspector.defaultHint(input.default)
                          : t.routines.inspector.valueOrRef
                      }
                      extraSuggestions={suggestions}
                      onChange={(value) => {
                        const others = (step.inputs ?? []).filter((a) => a.name !== input.name);
                        onPatch({
                          inputs: value.trim() ? [...others, { name: input.name, value }] : others,
                        });
                      }}
                      className="w-full"
                      inputClassName="w-full rounded-control border border-border bg-surface-2 px-2 py-1.5 font-mono text-[12px] text-fg placeholder:text-subtle focus-visible:border-accent"
                    />
                  </div>
                );
              })}
            </div>
            <p className="mt-1.5 text-[10.5px] leading-relaxed text-subtle">
              {sourceInputs && sourceInputs.length > 0
                ? t.routines.inspector.bindInputsHint
                : t.routines.inspector.noDeclaredInputs}
            </p>
          </Field>
        )}

        {step.kind === 'request' && !refInfo && (
          <>
            <Field label={t.routines.inspector.method}>
              <select
                value={step.request.method}
                onChange={(e) => onPatch({ request: { ...step.request, method: e.target.value } })}
                className={cn(
                  'w-full rounded-control border border-border bg-surface-2 px-2 py-1.5 font-mono text-xs font-semibold',
                  methodColor(step.request.method),
                )}
              >
                {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => (
                  <option key={m} value={m} className="text-fg">
                    {m}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t.routines.inspector.url}>
              <VarInput
                value={step.request.url}
                spellCheck={false}
                placeholder={t.routines.inspector.urlPlaceholder}
                extraSuggestions={suggestions}
                onChange={(url) =>
                  onPatch({
                    request: {
                      ...step.request,
                      url,
                      query: mergeParamsFromUrl(step.request.query, url),
                    },
                  })
                }
                onPaste={(e) => {
                  // Pasting a curl command replaces the whole step request.
                  const text = e.clipboardData.getData('text');
                  if (!isCurlCommand(text)) return;
                  e.preventDefault();
                  void importCurlText(text).then((request) => {
                    if (!request) return;
                    onPatch({ request });
                    offerVaultRefs(request, stepRequestTarget(step.id));
                  });
                }}
                inputClassName="w-full rounded-control border border-border bg-surface-2 px-2 py-1.5 font-mono text-[12px] text-fg placeholder:text-subtle focus-visible:border-accent"
              />
            </Field>
            {onOpenEditor && (
              <button
                type="button"
                onClick={onOpenEditor}
                className="mb-3 w-full rounded-control border border-border bg-surface-2 px-2 py-1.5 text-[11.5px] text-muted transition-colors hover:border-accent hover:text-accent"
              >
                {t.routines.canvas.openFullEditor}
              </button>
            )}
          </>
        )}

        {step.kind === 'delay' && (
          <Field label={t.routines.inspector.waitMs}>
            <input
              type="number"
              value={step.ms}
              onChange={(e) => onPatch({ ms: Number(e.target.value) || 0 })}
              className="w-full rounded-control border border-border bg-surface-2 px-2 py-1.5 font-mono text-[13px] text-fg focus-visible:border-accent"
            />
          </Field>
        )}

        {(step.kind === 'condition' || step.kind === 'assert') && (
          <ConditionEditor
            condition={condOf(step)}
            suggestions={suggestions}
            onChange={(condition) => onPatch({ condition })}
          />
        )}

        {step.kind === 'extract' && (
          <Field label={t.routines.inspector.captures}>
            <div className="flex flex-col gap-1.5">
              {step.captures.map((c, i) => (
                <div key={i} className="flex items-center gap-1">
                  <input
                    value={c.var}
                    placeholder="var"
                    onChange={(e) => {
                      const captures = step.captures.map((x, j) =>
                        j === i ? { ...x, var: e.target.value } : x,
                      );
                      onPatch({ captures });
                    }}
                    className="w-20 shrink-0 rounded-control border border-border bg-surface-2 px-1.5 py-1 font-mono text-[11px] text-fg focus-visible:border-accent"
                  />
                  <span className="text-subtle">←</span>
                  <ValueInput
                    value={c.path}
                    suggestions={suggestions}
                    placeholder="login.body.access_token"
                    className="min-w-0 flex-1"
                    onChange={(path) => {
                      const captures = step.captures.map((x, j) => (j === i ? { ...x, path } : x));
                      onPatch({ captures });
                    }}
                  />
                </div>
              ))}
              <button
                type="button"
                onClick={() => onPatch({ captures: [...step.captures, { var: '', path: '' }] })}
                className="self-start text-[11px] text-muted hover:text-fg"
              >
                {t.routines.inspector.addCapture}
              </button>
            </div>
          </Field>
        )}

        {step.kind === 'select' && (
          <>
            <Field label={t.routines.inspector.sourceList}>
              <ValueInput
                value={step.source}
                suggestions={suggestions}
                placeholder="listBookings.body.items"
                onChange={(source) => onPatch({ source })}
              />
            </Field>
            <Field label={t.routines.inspector.itemLabel}>
              <VarInput
                value={step.label}
                extraSuggestions={suggestions}
                allowExtract={false}
                placeholder="{{item.name}} · {{item.state}}"
                onChange={(label) => onPatch({ label })}
              />
            </Field>
            <Field label={t.routines.inspector.storePickAs}>
              <input
                value={step.capture}
                placeholder={t.routines.inspector.pickedPlaceholder}
                onChange={(e) => onPatch({ capture: e.target.value })}
                className="w-full rounded-control border border-border bg-surface-2 px-2 py-1.5 font-mono text-[13px] text-fg focus-visible:border-accent"
              />
            </Field>
          </>
        )}

        {step.kind === 'prompt' && (
          <>
            <Field label={t.routines.inspector.question}>
              <VarInput
                value={step.label}
                extraSuggestions={suggestions}
                allowExtract={false}
                placeholder={t.routines.inspector.questionPlaceholder}
                onChange={(label) => onPatch({ label })}
              />
            </Field>
            <Field label={t.routines.inspector.storeAs}>
              <input
                value={step.var}
                placeholder={t.routines.inspector.answerPlaceholder}
                onChange={(e) => onPatch({ var: e.target.value })}
                className="w-full rounded-control border border-border bg-surface-2 px-2 py-1.5 font-mono text-[13px] text-fg focus-visible:border-accent"
              />
            </Field>
            <Field label={t.routines.inspector.defaultLabel}>
              <input
                value={step.default ?? ''}
                placeholder={t.routines.inspector.optionalPlaceholder}
                onChange={(e) => onPatch({ default: e.target.value })}
                className="w-full rounded-control border border-border bg-surface-2 px-2 py-1.5 text-[13px] text-fg focus-visible:border-accent"
              />
            </Field>
          </>
        )}

        {record && (
          <div className="mt-1 border-t border-border pt-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-subtle">
                {t.routines.inspector.lastRun}
                {record.response && (
                  <button
                    type="button"
                    title={t.routines.inspector.exploreResponse}
                    onClick={onExpandResponse}
                    className="rounded-control p-0.5 text-subtle hover:bg-surface-2 hover:text-accent"
                  >
                    <ArrowsOutSimpleIcon size={11} aria-hidden />
                  </button>
                )}
              </span>
              <span className="font-mono text-[10.5px]">
                {record.state === 'succeeded' && record.response ? (
                  <span className={statusColor(record.response.status)}>
                    {record.response.status} · {Math.round(record.durationMs ?? 0)} ms
                  </span>
                ) : (
                  <span
                    className={
                      record.state === 'failed' ? 'text-status-server-error' : 'text-subtle'
                    }
                  >
                    {t.routines.inspector.state(record.state)}
                  </span>
                )}
              </span>
            </div>

            {record.detail && (
              <p className="mb-2 break-words font-mono text-[10.5px] text-status-server-error">
                {record.detail}
              </p>
            )}

            {record.resolvedRequest && (
              <p
                className="mb-2 truncate font-mono text-[10.5px] text-muted"
                title={record.resolvedRequest.url}
              >
                <span className={methodColor(record.resolvedRequest.method)}>
                  {record.resolvedRequest.method}
                </span>{' '}
                {record.resolvedRequest.url}
              </p>
            )}

            {record.conditionResult != null && (
              <p className="mb-2 font-mono text-[11px] text-muted">
                {t.routines.inspector.tookBranch}{' '}
                <span className="text-fg">
                  {record.conditionResult
                    ? t.routines.result.thenBranch
                    : t.routines.result.elseBranch}
                </span>
                {t.routines.inspector.tookBranchSuffix
                  ? ` ${t.routines.inspector.tookBranchSuffix}`
                  : ''}
              </p>
            )}

            {record.vars && record.vars.length > 0 && (
              <div className="mb-2 flex flex-col gap-0.5 font-mono text-[10.5px]">
                {record.vars.map((v) => (
                  <VarRow
                    key={v.name}
                    name={v.name}
                    value={v.value}
                    onCopyRef={copyRef}
                    onCopyValue={copyValue}
                  />
                ))}
              </div>
            )}

            <ResponseOutput record={record} onCopy={copyRef} />

            {copied ? (
              <p className="mt-2 truncate font-mono text-[10px] text-status-success">
                {t.routines.copiedRef(copied)}
              </p>
            ) : (
              record.response && (
                <p className="mt-2 text-[10px] text-subtle">{t.routines.inspector.clickToCopy}</p>
              )
            )}
          </div>
        )}
      </div>
    </aside>
  );
}

/** An extracted variable: click copies `{{name}}`, the caret expands the full
 *  value — as a click-to-copy tree when it's JSON, wrapped text otherwise. */
function VarRow({
  name,
  value,
  onCopyRef,
  onCopyValue,
}: {
  name: string;
  value: string;
  onCopyRef: (path: string) => void;
  onCopyValue: (text: string) => void;
}) {
  const t = useI18n((s) => s.t);
  const [expanded, setExpanded] = useState(false);
  const parsed = useMemo(() => {
    if (!expanded) return undefined;
    try {
      const p: unknown = JSON.parse(value);
      return p !== null && typeof p === 'object' ? p : undefined;
    } catch {
      return undefined;
    }
  }, [expanded, value]);

  return (
    <div>
      <div className="flex items-center">
        <button
          type="button"
          title={expanded ? t.routines.inspector.hideFullValue : t.routines.inspector.showFullValue}
          onClick={() => setExpanded(!expanded)}
          className="flex size-4 shrink-0 items-center justify-center rounded text-subtle hover:bg-surface-2 hover:text-fg"
        >
          {expanded ? (
            <CaretDownIcon size={8} aria-hidden />
          ) : (
            <CaretRightIcon size={8} aria-hidden />
          )}
        </button>
        <button
          type="button"
          title={t.routines.copyRefTitle(name)}
          onClick={() => onCopyRef(name)}
          className="min-w-0 flex-1 truncate rounded px-1 py-px text-left text-muted hover:bg-accent-soft hover:text-fg"
        >
          <span className="text-accent">{name}</span> = {value}
        </button>
      </div>
      {expanded &&
        (parsed !== undefined ? (
          <JsonTree
            value={parsed}
            rootPath={name}
            onCopy={onCopyRef}
            className="ml-4 mt-1 max-h-48"
          />
        ) : (
          <div className="ml-4 mt-1 rounded-control border border-border bg-surface-2 p-1.5">
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all text-[10.5px] leading-relaxed text-fg">
              {value}
            </pre>
            <button
              type="button"
              onClick={() => onCopyValue(value)}
              className="mt-1 text-[10px] text-muted hover:text-accent"
            >
              {t.routines.inspector.copyRawValue}
            </button>
          </div>
        ))}
    </div>
  );
}

/** Response body as a click-to-copy tree (JSON) or a plain preview. */
function ResponseOutput({
  record,
  onCopy,
}: {
  record: StepRunRecord;
  onCopy: (path: string) => void;
}) {
  const t = useI18n((s) => s.t);
  const body = record.response?.body;
  if (!body || body === 'empty') return null;
  if (typeof body === 'object' && 'text' in body) {
    try {
      return (
        <JsonTree
          value={JSON.parse(body.text.text)}
          rootPath={`${record.slug}.body`}
          onCopy={onCopy}
        />
      );
    } catch {
      return (
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-control border border-border bg-surface-2 p-1.5 font-mono text-[10.5px] text-muted">
          {body.text.text.slice(0, 2000)}
        </pre>
      );
    }
  }
  return (
    <p className="font-mono text-[10.5px] text-subtle">{t.routines.inspector.binaryResponse}</p>
  );
}

function ConditionEditor({
  condition,
  suggestions,
  onChange,
}: {
  condition: Condition;
  suggestions: string[];
  onChange: (condition: Condition) => void;
}) {
  const t = useI18n((s) => s.t);
  const patchRule = (i: number, p: Partial<Rule>) =>
    onChange({
      ...condition,
      rules: condition.rules.map((r, j) => (j === i ? { ...r, ...p } : r)),
    });
  const removeRule = (i: number) =>
    onChange({ ...condition, rules: condition.rules.filter((_, j) => j !== i) });
  const addRule = () =>
    onChange({ ...condition, rules: [...condition.rules, { left: '', op: 'eq', right: '' }] });

  return (
    <div className="mb-3">
      <div className="mb-1 flex items-center justify-between">
        <span className="text-[11px] font-medium text-subtle">
          {t.routines.conditions.passWhen}
        </span>
        <div className="flex gap-0.5 rounded-pill border border-border bg-surface-2 p-0.5">
          {COMBINATORS.map((c) => (
            <button
              key={c}
              type="button"
              title={t.routines.conditions.combinatorHints[c]}
              onClick={() => onChange({ ...condition, combinator: c })}
              className={cn(
                'rounded-pill px-2 py-0.5 font-mono text-[10px] font-semibold uppercase transition-colors',
                condition.combinator === c
                  ? 'bg-accent text-accent-fg'
                  : 'text-muted hover:text-fg',
              )}
            >
              {c}
            </button>
          ))}
        </div>
      </div>
      <p className="mb-2 text-right text-[10.5px] text-subtle">
        {t.routines.conditions.combinatorHints[condition.combinator]}
      </p>

      <div className="flex flex-col">
        {condition.rules.map((rule, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rules carry no stable id; rows are fully controlled
          <div key={i}>
            {i > 0 && (
              <div className="flex justify-center py-1">
                <span className="rounded-pill bg-surface-2 px-1.5 py-px font-mono text-[9px] font-semibold uppercase text-subtle">
                  {condition.combinator}
                </span>
              </div>
            )}
            <div className="flex flex-col gap-1.5 rounded-control border border-border bg-surface-2 p-1.5">
              <ValueInput
                value={rule.left}
                suggestions={suggestions}
                placeholder={t.routines.conditions.leftPlaceholder}
                onChange={(left) => patchRule(i, { left })}
              />
              <div className="flex items-center gap-1.5">
                <select
                  value={rule.op}
                  onChange={(e) => patchRule(i, { op: e.target.value as RuleOp })}
                  className="w-[88px] shrink-0 rounded-control border border-border bg-surface px-1.5 py-1.5 font-mono text-[11.5px] text-fg focus-visible:border-accent"
                >
                  {OPS.map((o) => (
                    <option key={o} value={o}>
                      {opLabel(o)}
                    </option>
                  ))}
                </select>
                {NO_RIGHT.includes(rule.op) ? (
                  <span className="min-w-0 flex-1 truncate text-[10.5px] text-subtle">
                    {t.routines.conditions.noValueNeeded}
                  </span>
                ) : (
                  <ValueInput
                    value={rule.right ?? ''}
                    suggestions={suggestions}
                    placeholder={t.routines.conditions.rightPlaceholder}
                    className="min-w-0 flex-1"
                    onChange={(right) => patchRule(i, { right })}
                  />
                )}
                <button
                  type="button"
                  title={t.routines.conditions.removeRule}
                  onClick={() => removeRule(i)}
                  className="shrink-0 rounded-control px-1 py-0.5 text-subtle hover:bg-surface-3 hover:text-status-server-error"
                >
                  <XIcon size={11} aria-hidden />
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>

      {condition.rules.length === 0 && (
        <p className="mb-1.5 text-[10.5px] text-subtle">{t.routines.conditions.noRules}</p>
      )}
      <button
        type="button"
        onClick={addRule}
        className="mt-1.5 text-[11px] text-muted hover:text-fg"
      >
        {t.routines.conditions.addRule}
      </button>
    </div>
  );
}

/** Free text that reads as a literal or a run-context path, with suggestions. */
function ValueInput({
  value,
  suggestions,
  placeholder,
  className,
  onChange,
}: {
  value: string;
  suggestions: string[];
  placeholder: string;
  className?: string;
  onChange: (value: string) => void;
}) {
  const t = useI18n((s) => s.t);
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [peeking, setPeeking] = useState(false);
  const q = value.trim().toLowerCase();

  // Prefix matches first (typing a path left-to-right), substrings after.
  const startsWith = suggestions.filter((s) => s !== value.trim() && s.toLowerCase().startsWith(q));
  const contains = suggestions.filter(
    (s) => s !== value.trim() && !s.toLowerCase().startsWith(q) && s.toLowerCase().includes(q),
  );
  const matches = [...startsWith, ...contains].slice(0, 8);

  // Explain empty dropdowns instead of silently vanishing: a dot-path deeper
  // than the known data means the flow hasn't produced that shape yet.
  const hint =
    matches.length > 0
      ? null
      : q.startsWith('$.')
        ? t.routines.conditions.legacyPathHint
        : suggestions.some((s) => q.startsWith(`${s.toLowerCase()}.`) || q === s.toLowerCase())
          ? t.routines.conditions.runOnceHint
          : null;

  useLayoutEffect(() => {
    if (open) setAnchor(inputRef.current?.getBoundingClientRect() ?? null);
  }, [open]);

  const kind = valueKind(value);
  const showDropdown = open && anchor && (matches.length > 0 || hint);

  return (
    <div className={cn('relative', className)}>
      <input
        ref={inputRef}
        value={value}
        spellCheck={false}
        placeholder={placeholder}
        onChange={(e) => {
          onChange(e.target.value);
          setPeeking(false);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={(e) => {
          // ⌘-click peeks what the path side resolves to right now.
          if (!(e.metaKey || e.ctrlKey) || valueKind(value) !== 'path') return;
          setAnchor(e.currentTarget.getBoundingClientRect());
          setOpen(false);
          setPeeking(true);
        }}
        className="w-full rounded-control border border-border bg-surface py-1.5 pl-2 pr-12 font-mono text-[11.5px] text-fg placeholder:text-subtle focus-visible:border-accent"
      />
      {kind !== 'empty' && (
        <span
          className={cn(
            'pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 rounded-pill px-1 py-px text-[8.5px] font-semibold uppercase',
            kind === 'path' ? 'bg-accent-soft text-accent' : 'bg-surface-3 text-subtle',
          )}
        >
          {t.routines.conditions.valueKind[kind]}
        </span>
      )}
      {showDropdown &&
        createPortal(
          <div
            style={{
              left: Math.max(8, Math.min(anchor.left, window.innerWidth - 248)),
              top: anchor.bottom + 4,
              width: Math.max(anchor.width, 240),
            }}
            className="fixed z-50 overflow-hidden rounded-control border border-border bg-surface py-0.5 shadow-pop"
          >
            {matches.map((s) => (
              <button
                key={s}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  onChange(s);
                  setOpen(false);
                }}
                className="block w-full truncate px-2 py-1 text-left font-mono text-[11px] text-muted hover:bg-surface-2 hover:text-fg"
              >
                {s}
              </button>
            ))}
            {hint && <p className="px-2 py-1.5 text-[10.5px] italic text-subtle">{hint}</p>}
          </div>,
          document.body,
        )}
      {peeking && anchor && (
        <RefPeekPopover
          path={value.trim()}
          result={peekActiveRef(value.trim())}
          anchor={anchor}
          onClose={() => setPeeking(false)}
          onReveal={revealActiveSecret}
        />
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="mb-3 block">
      <span className="mb-1 block text-[11px] font-medium text-subtle">{label}</span>
      {children}
    </label>
  );
}
