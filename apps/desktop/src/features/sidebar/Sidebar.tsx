import { type MenuEntry, openContextMenu } from '@/design-system/ContextMenu';
import { cn } from '@/design-system/cn';
import {
  CaretDownIcon,
  CaretRightIcon,
  FlowArrowIcon,
  GearIcon,
  FolderPlusIcon as PhFolderPlusIcon,
  PlusIcon,
} from '@/design-system/icons';
import { MethodBadge } from '@/design-system/MethodBadge';
import { SplitPane } from '@/design-system/SplitPane';
import { useAutoName } from '@/features/requests/autoName';
import { ClaudeLauncher } from '@/features/shell/ClaudeLauncher';
import { editorLabel, installedEditors } from '@/features/shell/editors';
import { forgetWorkspace, pickWorkspace, switchWorkspace } from '@/features/shell/session';
import { tr, useI18n } from '@/i18n';
import type { RoutineNode, TreeNode, WorkspaceInfo } from '@/ipc';
import { commands } from '@/ipc';
import { useDragState } from '@/stores/drag';
import { useExportCode } from '@/stores/exportCode';
import { useRoutines } from '@/stores/routines';
import {
  focusRoutinePath,
  focusTreePath,
  nextSelection,
  setRoutineTreeSelection,
  setTreeSelection,
} from '@/stores/selection';
import { useSends } from '@/stores/sends';
import { useWorkspace } from '@/stores/workspace';
import {
  copySelectedNode,
  copySelectedRoutine,
  pasteIntoRoutines,
  pasteIntoSidebar,
  requestsCanPaste,
  routinesCanPaste,
} from './clipboardActions';
import { InlineNameInput } from './InlineNameInput';

/** File-level actions — the workspace is plain YAML on disk, hand items back
 *  to the OS. Editors only make sense for files, not folders. */
function fileEntries(path: string, withEditors: boolean): MenuEntry[] {
  return [
    {
      label: tr().sidebar.fileActions.revealInFinder,
      run: () => void commands.revealInFinder(path),
    },
    ...(withEditors
      ? installedEditors().map((id) => ({
          label: tr().sidebar.fileActions.openIn(editorLabel(id)),
          run: () => void commands.openInEditor(id, path),
        }))
      : []),
  ];
}

/** Workspace-level file actions for the sidebar's empty area: reveal the
 *  workspace folder, or open the whole workspace in an installed editor.
 *  Unlike per-request rows these always offer editors — opening the workspace
 *  root folder is exactly what an editor is for. Leads with a separator so it
 *  appends cleanly under the create/paste entries. */
function workspaceEntries(root: string | null): MenuEntry[] {
  return root ? ['separator', ...fileEntries(root, true)] : [];
}

/** The workspace switcher menu: quick-switch to a recent root, open/create a
 *  new one, and clean up the recent list. Opened from the header name. */
function openWorkspaceSwitcher(
  e: React.MouseEvent,
  workspaces: WorkspaceInfo[],
  root: string | null,
) {
  const t = tr().sidebar;
  const entries: MenuEntry[] = workspaces.map((w) => ({
    label: w.name,
    // ✓ marks the open one; missing folders are flagged (a click re-scaffolds).
    hint: w.path === root ? '✓' : w.exists ? undefined : t.workspace.missing,
    run: () => void switchWorkspace(w.path),
  }));
  entries.push(
    'separator',
    { label: t.workspace.openWorkspace, run: () => void pickWorkspace('open') },
    { label: t.workspace.newWorkspace, run: () => void pickWorkspace('new') },
  );
  if (root) {
    entries.push('separator', {
      label: t.fileActions.revealInFinder,
      run: () => void commands.revealInFinder(root),
    });
  }
  const removable = workspaces.filter((w) => w.path !== root);
  if (removable.length > 0) {
    entries.push({
      label: t.workspace.removeFromRecent,
      submenu: removable.map((w) => ({
        label: w.name,
        run: () => void forgetWorkspace(w.path),
      })),
    });
  }
  openContextMenu(e, entries);
}

/** DataTransfer type carrying a workspace tree path during drags. */
export const DRAG_MIME = 'text/relay-path';

/** Visible tree rows in display order — the axis for shift-range selection. */
function visibleTreePaths(tree: TreeNode[], expanded: Record<string, boolean>): string[] {
  const out: string[] = [];
  const walk = (nodes: TreeNode[]) => {
    for (const n of nodes) {
      out.push(n.path);
      if (n.kind === 'folder' && expanded[n.path]) walk(n.children);
    }
  };
  walk(tree);
  return out;
}

/** DataTransfer type for routine-tree drags — kept distinct from request drags
 *  so the two trees never accept each other's items. */
export const ROUTINE_DRAG_MIME = 'text/relay-routine-path';

/** Visible routine-tree rows in display order (shift-range axis). */
function visibleRoutinePaths(tree: RoutineNode[], expanded: Record<string, boolean>): string[] {
  const out: string[] = [];
  const walk = (nodes: RoutineNode[]) => {
    for (const n of nodes) {
      out.push(n.path);
      if (n.kind === 'folder' && expanded[n.path]) walk(n.children);
    }
  };
  walk(tree);
  return out;
}

export function Sidebar() {
  const t = useI18n((s) => s.t);
  const name = useWorkspace((s) => s.name);
  const workspaces = useWorkspace((s) => s.workspaces);
  const tree = useWorkspace((s) => s.tree);
  const root = useWorkspace((s) => s.root);
  const dropTarget = useWorkspace((s) => s.dropTarget);
  const createRequest = useWorkspace((s) => s.createRequest);
  const createFolder = useWorkspace((s) => s.createFolder);
  const moveNode = useWorkspace((s) => s.moveNode);
  const setDropTarget = useWorkspace((s) => s.setDropTarget);
  const setReorderTarget = useWorkspace((s) => s.setReorderTarget);

  const requestsRoot = root ? `${root}/requests` : null;

  // select-none: right-click opens our menus — WebKit would otherwise select
  // the word under the cursor first. Renaming opts back in (select-text).
  return (
    <aside className="flex w-64 shrink-0 select-none flex-col border-r border-border bg-surface">
      <div
        data-tauri-drag-region
        className="drag-region flex items-center justify-between gap-2 px-3 py-2.5"
      >
        {/* The name is its own (non-drag) button so the header still drags from
            the empty area but a click opens the workspace switcher. */}
        <button
          type="button"
          onClick={(e) => openWorkspaceSwitcher(e, workspaces, root)}
          title={t.sidebar.workspace.switchTooltip}
          className="flex min-w-0 items-center gap-1 rounded-control px-1 py-0.5 text-subtle transition-colors hover:bg-surface-2 hover:text-fg"
        >
          <span className="min-w-0 truncate text-[11px] font-semibold uppercase tracking-wider">
            {name}
          </span>
          <CaretDownIcon size={9} aria-hidden className="shrink-0 opacity-60" />
        </button>
        <div className="flex items-center gap-0.5">
          <ClaudeLauncher />
          <button
            type="button"
            onClick={() => void createFolder()}
            className="flex size-5 items-center justify-center rounded-control text-muted transition-colors hover:bg-surface-2 hover:text-fg"
            title={t.sidebar.tree.newFolderTooltip}
          >
            <FolderPlusIcon />
          </button>
          <button
            type="button"
            onClick={() => void createRequest()}
            className="flex size-5 items-center justify-center rounded-control text-muted transition-colors hover:bg-surface-2 hover:text-fg"
            title={t.sidebar.tree.newRequestTooltip}
          >
            <PlusIcon size={12} aria-hidden />
          </button>
        </div>
      </div>

      {/* Draggable split: requests tree on top, routines below. The ratio
          persists across sessions; both panes keep a usable minimum height. */}
      <SplitPane
        storageKey="relay.sidebarSplit"
        initial={72}
        min={30}
        max={82}
        top={
          // The nav is the root drop zone — drop here to move out of any folder.
          <nav
            className={cn(
              'flex-1 overflow-y-auto px-1.5 pb-2',
              requestsRoot && dropTarget === requestsRoot && 'bg-accent-soft',
            )}
            onDragOver={(e) => {
              if (!requestsRoot || !e.dataTransfer.types.includes(DRAG_MIME)) return;
              e.preventDefault();
              setDropTarget(requestsRoot);
              setReorderTarget(null);
            }}
            onDrop={(e) => {
              if (!requestsRoot) return;
              e.preventDefault();
              const dragged = e.dataTransfer.getData(DRAG_MIME);
              if (dragged) {
                const sel = useWorkspace.getState().selectedPaths;
                void moveNode(
                  sel.length > 1 && sel.includes(dragged) ? sel : dragged,
                  requestsRoot,
                );
              }
              setDropTarget(null);
            }}
            onContextMenu={(e) => {
              focusTreePath(null);
              openContextMenu(e, [
                {
                  label: t.sidebar.contextMenu.newRequest,
                  hint: '⌘N',
                  run: () => void createRequest(),
                },
                { label: t.sidebar.contextMenu.newFolder, run: () => void createFolder() },
                'separator',
                {
                  label: t.sidebar.contextMenu.paste,
                  hint: '⌘V',
                  disabled: !requestsCanPaste(),
                  run: () => void pasteIntoSidebar(),
                },
                ...workspaceEntries(root),
              ]);
            }}
          >
            {tree.length === 0 ? (
              <p className="px-2 py-6 text-center text-xs text-subtle">
                {t.sidebar.tree.emptyRequests}
                <br />
                {t.sidebar.tree.emptyRequestsBefore} <span className="text-muted">⌘N</span>{' '}
                {t.sidebar.tree.emptyRequestsAfter}
              </p>
            ) : (
              tree.map((node) => <TreeRow key={node.path} node={node} depth={0} />)
            )}
          </nav>
        }
        bottom={<RoutinesSection />}
      />
    </aside>
  );
}

function RoutinesSection() {
  const t = useI18n((s) => s.t);
  const tree = useRoutines((s) => s.tree);
  const root = useWorkspace((s) => s.root);
  const routinesRoot = useWorkspace((s) => (s.root ? `${s.root}/routines` : null));
  const dropTarget = useRoutines((s) => s.dropTarget);
  const create = useRoutines((s) => s.create);
  const createFolder = useRoutines((s) => s.createFolder);
  const moveNode = useRoutines((s) => s.moveNode);
  const setDropTarget = useRoutines((s) => s.setDropTarget);
  const setReorderTarget = useRoutines((s) => s.setReorderTarget);

  const isRootDrop = routinesRoot != null && dropTarget === routinesRoot;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between px-3 py-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-subtle">
          {t.sidebar.tree.routines}
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => void createFolder()}
            className="flex size-5 items-center justify-center rounded-control text-muted transition-colors hover:bg-surface-2 hover:text-fg"
            title={t.sidebar.tree.newRoutineFolderTooltip}
          >
            <FolderPlusIcon />
          </button>
          <button
            type="button"
            onClick={() => void create()}
            className="flex size-5 items-center justify-center rounded-control text-muted transition-colors hover:bg-surface-2 hover:text-fg"
            title={t.sidebar.tree.newRoutineTooltip}
          >
            <PlusIcon size={12} aria-hidden />
          </button>
        </div>
      </div>
      {/* The list is the routines root drop zone — drop here to move to top level. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: drop zone; keyboard actions are on the rows */}
      <div
        className={cn('flex-1 overflow-y-auto px-1.5 pb-2', isRootDrop && 'bg-accent-soft')}
        onDragOver={(e) => {
          if (routinesRoot == null || !e.dataTransfer.types.includes(ROUTINE_DRAG_MIME)) return;
          e.preventDefault();
          setDropTarget(routinesRoot);
          setReorderTarget(null);
        }}
        onDrop={(e) => {
          if (routinesRoot == null) return;
          e.preventDefault();
          const dragged = e.dataTransfer.getData(ROUTINE_DRAG_MIME);
          if (dragged) {
            const sel = useRoutines.getState().selectedPaths;
            void moveNode(sel.length > 1 && sel.includes(dragged) ? sel : dragged, routinesRoot);
          }
          setDropTarget(null);
        }}
        onContextMenu={(e) => {
          focusRoutinePath(null);
          openContextMenu(e, [
            { label: t.sidebar.contextMenu.newRoutine, run: () => void create() },
            { label: t.sidebar.contextMenu.newFolder, run: () => void createFolder() },
            'separator',
            {
              label: t.sidebar.contextMenu.paste,
              hint: '⌘V',
              disabled: !routinesCanPaste(),
              run: () => void pasteIntoRoutines(),
            },
            ...workspaceEntries(root),
          ]);
        }}
      >
        {tree.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-subtle">
            {t.sidebar.tree.emptyRoutines}
          </p>
        ) : (
          tree.map((node) => <RoutineTreeRow key={node.path} node={node} depth={0} />)
        )}
      </div>
    </div>
  );
}

function RoutineTreeRow({ node, depth }: { node: RoutineNode; depth: number }) {
  const t = useI18n((s) => s.t);
  const isSelected = useRoutines((s) => s.selectedPaths.includes(node.path));
  const isOpenRoutine = useRoutines((s) => s.openPath === node.path);
  const renamingPath = useRoutines((s) => s.renamingPath);
  const expanded = useRoutines((s) => s.expanded);
  const dropTarget = useRoutines((s) => s.dropTarget);
  const reorderPos = useRoutines((s) =>
    s.reorderTarget?.path === node.path ? s.reorderTarget.pos : null,
  );
  const open = useRoutines((s) => s.open);
  const toggleFolder = useRoutines((s) => s.toggleFolder);
  const beginRename = useRoutines((s) => s.beginRename);
  const commitRename = useRoutines((s) => s.commitRename);
  const cancelRename = useRoutines((s) => s.cancelRename);
  const openSettings = useRoutines((s) => s.openSettings);
  const moveNode = useRoutines((s) => s.moveNode);
  const reorder = useRoutines((s) => s.reorder);
  const setDropTarget = useRoutines((s) => s.setDropTarget);
  const setReorderTarget = useRoutines((s) => s.setReorderTarget);

  const isRenaming = renamingPath === node.path;
  const isDropTarget = node.kind === 'folder' && dropTarget === node.path;
  const indent = 8 + depth * 14;

  const dragSource = {
    draggable: !isRenaming,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData(ROUTINE_DRAG_MIME, node.path);
      e.dataTransfer.effectAllowed = 'move';
      // A routine leaf can be dropped onto a canvas as a subroutine reference;
      // signal the airborne kind so insert slots morph into drop zones.
      if (node.kind === 'routine') useDragState.getState().set('routine');
    },
    onDragEnd: () => {
      setDropTarget(null);
      setReorderTarget(null);
      useDragState.getState().set(null);
    },
  };

  // Folders expose three drop zones (before / into / after); routines two
  // (before / after). Edges reorder, the folder middle nests.
  const rowDrop =
    node.kind === 'folder'
      ? {
          onDragOver: (e: React.DragEvent) => {
            if (!e.dataTransfer.types.includes(ROUTINE_DRAG_MIME)) return;
            e.preventDefault();
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            const y = e.clientY - r.top;
            if (y < r.height * 0.25) {
              setReorderTarget({ path: node.path, pos: 'before' });
              setDropTarget(null);
            } else if (y > r.height * 0.75) {
              setReorderTarget({ path: node.path, pos: 'after' });
              setDropTarget(null);
            } else {
              setDropTarget(node.path);
              setReorderTarget(null);
            }
          },
          onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            e.stopPropagation();
            const dragged = e.dataTransfer.getData(ROUTINE_DRAG_MIME);
            const target = useRoutines.getState().reorderTarget;
            setReorderTarget(null);
            if (!dragged || dragged === node.path) {
              setDropTarget(null);
            } else if (target?.path === node.path) {
              void reorder(dragged, node.path, target.pos);
            } else {
              const sel = useRoutines.getState().selectedPaths;
              void moveNode(sel.length > 1 && sel.includes(dragged) ? sel : dragged, node.path);
            }
          },
        }
      : {
          onDragOver: (e: React.DragEvent) => {
            if (!e.dataTransfer.types.includes(ROUTINE_DRAG_MIME)) return;
            e.preventDefault();
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            const pos = e.clientY < r.top + r.height / 2 ? ('before' as const) : ('after' as const);
            setReorderTarget({ path: node.path, pos });
          },
          onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            e.stopPropagation();
            const dragged = e.dataTransfer.getData(ROUTINE_DRAG_MIME);
            const target = useRoutines.getState().reorderTarget;
            setReorderTarget(null);
            if (dragged && dragged !== node.path && target?.path === node.path) {
              void reorder(dragged, node.path, target.pos);
            }
          },
        };

  const rowMenu = (e: React.MouseEvent) => {
    const rs = useRoutines.getState();
    // Right-clicking one of several selected items acts on the whole selection.
    const targets = rs.selectedPaths.includes(node.path) ? rs.selectedPaths : [node.path];
    if (targets.length > 1) {
      openContextMenu(e, [
        {
          label: t.sidebar.contextMenu.duplicateItems(targets.length),
          hint: '⌘D',
          run: () => void rs.duplicate(targets),
        },
        'separator',
        {
          label: t.sidebar.contextMenu.deleteItems(targets.length),
          hint: '⌘⌫',
          danger: true,
          run: () => void rs.remove(targets),
        },
      ]);
      return;
    }
    focusRoutinePath(node.path);
    const shared: MenuEntry[] = [
      { label: t.common.rename, hint: '↵', run: () => beginRename(node.path) },
      { label: t.common.copy, hint: '⌘C', run: () => void copySelectedRoutine() },
      {
        label:
          node.kind === 'folder' ? t.sidebar.contextMenu.pasteInside : t.sidebar.contextMenu.paste,
        hint: '⌘V',
        disabled: !routinesCanPaste(),
        run: () => void pasteIntoRoutines(),
      },
      'separator',
      ...fileEntries(node.path, node.kind !== 'folder'),
      'separator',
      { label: t.common.delete, hint: '⌘⌫', danger: true, run: () => void rs.remove(node.path) },
    ];
    openContextMenu(
      e,
      node.kind === 'folder'
        ? [
            { label: t.sidebar.contextMenu.newRoutine, run: () => void rs.create(node.path) },
            { label: t.sidebar.contextMenu.newFolder, run: () => void rs.createFolder(node.path) },
            'separator',
            ...shared,
          ]
        : [
            { label: t.common.open, run: () => void open(node.path) },
            { label: t.sidebar.contextMenu.settings, run: () => void openSettings(node.path) },
            { label: t.common.duplicate, hint: '⌘D', run: () => void rs.duplicate(node.path) },
            {
              label: t.sidebar.contextMenu.exportAsCode,
              run: () => useExportCode.getState().openDialog({ kind: 'routine', path: node.path }),
            },
            'separator',
            ...shared,
          ],
    );
  };

  const onRowClick = (e: React.MouseEvent, onActivate: () => void) => {
    // ⌘/ctrl toggles, shift ranges (in visible order); a plain click activates.
    if (e.metaKey || e.ctrlKey || e.shiftKey) {
      const rs = useRoutines.getState();
      const { selection, anchor } = nextSelection(
        rs.selectedPaths,
        rs.anchorPath,
        node.path,
        visibleRoutinePaths(rs.tree, rs.expanded),
        { toggle: e.metaKey || e.ctrlKey, range: e.shiftKey },
      );
      setRoutineTreeSelection(selection, anchor);
      return;
    }
    onActivate();
  };

  const rowClass = cn(
    'group relative flex w-full items-center gap-2 rounded-control py-1.5 pr-2 text-left text-[13px] transition-colors',
    isDropTarget
      ? 'bg-accent-soft ring-1 ring-accent/40'
      : isSelected
        ? 'bg-accent-soft text-fg'
        : isOpenRoutine
          ? 'bg-accent-soft/40 text-fg'
          : 'text-fg hover:bg-surface-2',
  );

  const reorderLine = reorderPos && (
    <span
      className={cn(
        'pointer-events-none absolute inset-x-1 h-[2px] rounded-full bg-accent',
        reorderPos === 'before' ? 'top-0' : 'bottom-0',
      )}
    />
  );

  const label = isRenaming ? (
    <InlineNameInput
      initialValue={node.name}
      onCommit={(value) => void commitRename(node.path, value)}
      onCancel={cancelRename}
    />
  ) : (
    <span className="flex-1 truncate">{node.name}</span>
  );

  if (node.kind === 'folder') {
    const isOpen = expanded[node.path] ?? false;
    return (
      <>
        <button
          type="button"
          onClick={(e) =>
            onRowClick(e, () => {
              toggleFolder(node.path);
              focusRoutinePath(node.path);
            })
          }
          onDoubleClick={() => beginRename(node.path)}
          onContextMenu={rowMenu}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isRenaming) {
              e.preventDefault();
              beginRename(node.path);
            }
          }}
          style={{ paddingLeft: indent }}
          {...dragSource}
          {...rowDrop}
          className={rowClass}
        >
          {reorderLine}
          <span className="flex w-4 shrink-0 items-center justify-center text-subtle">
            {isOpen ? (
              <CaretDownIcon size={9} aria-hidden />
            ) : (
              <CaretRightIcon size={9} aria-hidden />
            )}
          </span>
          {label}
        </button>
        {isOpen &&
          node.children.map((child) => (
            <RoutineTreeRow key={child.path} node={child} depth={depth + 1} />
          ))}
      </>
    );
  }

  return (
    <div className="group relative">
      <button
        type="button"
        onClick={(e) => onRowClick(e, () => void open(node.path))}
        onDoubleClick={() => beginRename(node.path)}
        onContextMenu={rowMenu}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !isRenaming) {
            e.preventDefault();
            beginRename(node.path);
          }
        }}
        style={{ paddingLeft: indent }}
        {...dragSource}
        {...rowDrop}
        className={rowClass}
      >
        {reorderLine}
        <FlowIcon />
        {label}
        {!isRenaming && (
          <span className="font-mono text-[10px] text-subtle tabular-nums transition-opacity group-hover:opacity-0">
            {node.stepCount}
          </span>
        )}
      </button>
      <button
        type="button"
        title={t.sidebar.tree.routineSettingsTooltip}
        onClick={() => void openSettings(node.path)}
        className="absolute right-1 top-1/2 hidden size-5 -translate-y-1/2 items-center justify-center rounded-control text-subtle hover:bg-surface-3 hover:text-fg group-hover:flex"
      >
        <GearIcon size={12} aria-hidden />
      </button>
    </div>
  );
}

function FlowIcon() {
  return <FlowArrowIcon size={13} aria-hidden className="shrink-0 text-method-patch" />;
}

function TreeRow({ node, depth }: { node: TreeNode; depth: number }) {
  const t = useI18n((s) => s.t);
  const namingVerb = useAutoName((s) => (s.path === node.path ? s.verb : null));
  const isSelected = useWorkspace((s) => s.selectedPaths.includes(node.path));
  const renamingPath = useWorkspace((s) => s.renamingPath);
  const expanded = useWorkspace((s) => s.expanded);
  const dropTarget = useWorkspace((s) => s.dropTarget);
  const reorderPos = useWorkspace((s) =>
    s.reorderTarget?.path === node.path ? s.reorderTarget.pos : null,
  );
  const selectRequest = useWorkspace((s) => s.selectRequest);
  const toggleFolder = useWorkspace((s) => s.toggleFolder);
  const beginRename = useWorkspace((s) => s.beginRename);
  const commitRename = useWorkspace((s) => s.commitRename);
  const cancelRename = useWorkspace((s) => s.cancelRename);
  const moveNode = useWorkspace((s) => s.moveNode);
  const reorder = useWorkspace((s) => s.reorder);
  const setDropTarget = useWorkspace((s) => s.setDropTarget);
  const setReorderTarget = useWorkspace((s) => s.setReorderTarget);

  const isRenaming = renamingPath === node.path;
  const isDropTarget = node.kind === 'folder' && dropTarget === node.path;
  const indent = 8 + depth * 14;

  const dragSource = {
    draggable: !isRenaming,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData(DRAG_MIME, node.path);
      e.dataTransfer.effectAllowed = 'move';
      useDragState.getState().set(node.kind);
    },
    onDragEnd: () => {
      setDropTarget(null);
      setReorderTarget(null);
      useDragState.getState().set(null);
    },
  };

  // Folders expose three drop zones (before / into / after); requests two
  // (before / after). Edges reorder, the folder middle nests.
  const rowDrop =
    node.kind === 'folder'
      ? {
          onDragOver: (e: React.DragEvent) => {
            if (!e.dataTransfer.types.includes(DRAG_MIME)) return;
            e.preventDefault();
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            const y = e.clientY - r.top;
            if (y < r.height * 0.25) {
              setReorderTarget({ path: node.path, pos: 'before' });
              setDropTarget(null);
            } else if (y > r.height * 0.75) {
              setReorderTarget({ path: node.path, pos: 'after' });
              setDropTarget(null);
            } else {
              setDropTarget(node.path);
              setReorderTarget(null);
            }
          },
          onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            e.stopPropagation();
            const dragged = e.dataTransfer.getData(DRAG_MIME);
            const target = useWorkspace.getState().reorderTarget;
            setReorderTarget(null);
            if (!dragged || dragged === node.path) {
              setDropTarget(null);
            } else if (target?.path === node.path) {
              void reorder(dragged, node.path, target.pos);
            } else {
              // Dragging one of several selected items moves them all.
              const sel = useWorkspace.getState().selectedPaths;
              void moveNode(sel.length > 1 && sel.includes(dragged) ? sel : dragged, node.path);
            }
          },
        }
      : {
          onDragOver: (e: React.DragEvent) => {
            if (!e.dataTransfer.types.includes(DRAG_MIME)) return;
            e.preventDefault();
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            const pos = e.clientY < r.top + r.height / 2 ? ('before' as const) : ('after' as const);
            setReorderTarget({ path: node.path, pos });
          },
          onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            e.stopPropagation();
            const dragged = e.dataTransfer.getData(DRAG_MIME);
            const target = useWorkspace.getState().reorderTarget;
            setReorderTarget(null);
            if (dragged && dragged !== node.path && target?.path === node.path) {
              void reorder(dragged, node.path, target.pos);
            }
          },
        };

  const nodeMenu = (e: React.MouseEvent) => {
    const ws = useWorkspace.getState();
    // Right-clicking one of several selected items acts on the whole selection.
    const targets = ws.selectedPaths.includes(node.path) ? ws.selectedPaths : [node.path];
    if (targets.length > 1) {
      openContextMenu(e, [
        {
          label: t.sidebar.contextMenu.duplicateItems(targets.length),
          hint: '⌘D',
          run: () => void ws.duplicate(targets),
        },
        'separator',
        {
          label: t.sidebar.contextMenu.deleteItems(targets.length),
          hint: '⌘⌫',
          danger: true,
          run: () => void ws.remove(targets),
        },
      ]);
      return;
    }
    focusTreePath(node.path);
    const shared: MenuEntry[] = [
      { label: t.common.rename, hint: '↵', run: () => beginRename(node.path) },
      { label: t.common.copy, hint: '⌘C', run: () => void copySelectedNode() },
      {
        label:
          node.kind === 'folder' ? t.sidebar.contextMenu.pasteInside : t.sidebar.contextMenu.paste,
        hint: '⌘V',
        disabled: !requestsCanPaste(),
        run: () => void pasteIntoSidebar(),
      },
      'separator',
      ...fileEntries(node.path, node.kind !== 'folder'),
      'separator',
      { label: t.common.delete, hint: '⌘⌫', danger: true, run: () => void ws.remove(node.path) },
    ];
    openContextMenu(
      e,
      node.kind === 'folder'
        ? [
            {
              label: t.sidebar.contextMenu.newRequest,
              run: () => void ws.createRequest(node.path),
            },
            { label: t.sidebar.contextMenu.newFolder, run: () => void ws.createFolder(node.path) },
            'separator',
            ...shared,
          ]
        : [
            { label: t.common.duplicate, hint: '⌘D', run: () => void ws.duplicate(node.path) },
            {
              label: t.sidebar.contextMenu.exportAsCode,
              run: () => useExportCode.getState().openDialog({ kind: 'request', path: node.path }),
            },
            'separator',
            ...shared,
          ],
    );
  };

  const row = (badge: React.ReactNode, onActivate: () => void) => (
    <button
      type="button"
      onClick={(e) => {
        // ⌘/ctrl toggles, shift ranges (in visible order); neither opens the
        // request or toggles the folder — a plain click does that.
        if (e.metaKey || e.ctrlKey || e.shiftKey) {
          const ws = useWorkspace.getState();
          const { selection, anchor } = nextSelection(
            ws.selectedPaths,
            ws.anchorPath,
            node.path,
            visibleTreePaths(ws.tree, ws.expanded),
            { toggle: e.metaKey || e.ctrlKey, range: e.shiftKey },
          );
          setTreeSelection(selection, anchor);
          return;
        }
        onActivate();
      }}
      onDoubleClick={() => beginRename(node.path)}
      onContextMenu={nodeMenu}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !isRenaming) {
          e.preventDefault();
          beginRename(node.path);
        }
      }}
      style={{ paddingLeft: indent }}
      {...dragSource}
      {...rowDrop}
      className={cn(
        'group relative flex w-full items-center gap-2 rounded-control py-1.5 pr-2 text-left text-[13px] transition-colors',
        isDropTarget
          ? 'bg-accent-soft ring-1 ring-accent/40'
          : isSelected
            ? 'bg-accent-soft text-fg'
            : 'text-fg hover:bg-surface-2',
      )}
    >
      {reorderPos && (
        <span
          className={cn(
            'pointer-events-none absolute inset-x-1 h-[2px] rounded-full bg-accent',
            reorderPos === 'before' ? 'top-0' : 'bottom-0',
          )}
        />
      )}
      {badge}
      {isRenaming ? (
        <InlineNameInput
          initialValue={node.name}
          onCommit={(value) => void commitRename(node.path, value)}
          onCancel={cancelRename}
        />
      ) : namingVerb ? (
        <span className="animate-pulse truncate text-subtle">{namingVerb}…</span>
      ) : (
        <span className="truncate">{node.name}</span>
      )}
      {node.kind === 'request' && <RowSendingDot id={node.id} />}
    </button>
  );

  if (node.kind === 'folder') {
    const isOpen = expanded[node.path] ?? false;
    return (
      <>
        {row(
          <span className="flex w-4 shrink-0 items-center justify-center text-subtle">
            {isOpen ? (
              <CaretDownIcon size={9} aria-hidden />
            ) : (
              <CaretRightIcon size={9} aria-hidden />
            )}
          </span>,
          () => {
            toggleFolder(node.path);
            focusTreePath(node.path); // plain click also selects the folder
          },
        )}
        {isOpen &&
          node.children.map((child) => <TreeRow key={child.path} node={child} depth={depth + 1} />)}
      </>
    );
  }

  return row(<MethodBadge method={node.method} className="w-10 shrink-0 text-left" />, () => {
    void selectRequest(node.path); // closes any open routine (focus handoff)
  });
}

/** Accent pulse on a request row while its send is in flight. */
function RowSendingDot({ id }: { id: string }) {
  const sending = useSends((s) => !!s.byId[id]?.sending);
  if (!sending) return null;
  return <span className="ml-auto size-1.5 shrink-0 animate-pulse rounded-full bg-accent" />;
}

function FolderPlusIcon() {
  return <PhFolderPlusIcon size={13} aria-hidden />;
}
