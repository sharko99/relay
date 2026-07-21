import { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/design-system/cn';
import { methodColor } from '@/design-system/MethodBadge';
import { autoNameRequest } from '@/features/requests/autoName';
import { toFetch } from '@/features/requests/codegen';
import { exportPostmanFlow, exportVaultEnvFlow } from '@/features/requests/exporters';
import {
  importBrunoFlow,
  importOpenApiFlow,
  importPostmanFlow,
} from '@/features/requests/importers';
import { pickWorkspace, switchWorkspace } from '@/features/shell/session';
import { useI18n } from '@/i18n';
import type { HttpRequest, RoutineNode, TreeNode } from '@/ipc';
import { commands } from '@/ipc';
import { useExportCode } from '@/stores/exportCode';
import { useMcp } from '@/stores/mcp';
import { useRoutines } from '@/stores/routines';
import { useSends } from '@/stores/sends';
import { useUI } from '@/stores/ui';
import { useUndo } from '@/stores/undo';
import { useVaults } from '@/stores/vaults';
import { useWebhook } from '@/stores/webhook';
import { useWorkspace } from '@/stores/workspace';

interface Item {
  id: string;
  label: string;
  hint?: string;
  group: string;
  method?: string;
  run: () => void;
}

/** Lower score = better match; null = no match. Empty query matches all. */
function fuzzy(query: string, text: string): number | null {
  if (!query) return 0;
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  let ti = 0;
  let score = 0;
  let last = -2;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found === -1) return null;
    score += found - ti;
    if (found === last + 1) score -= 1;
    last = found;
    ti = found + 1;
  }
  return score;
}

function flattenRequests(
  nodes: TreeNode[],
  acc: { name: string; path: string; method: string }[] = [],
) {
  for (const node of nodes) {
    if (node.kind === 'folder') flattenRequests(node.children, acc);
    else acc.push({ name: node.name, path: node.path, method: node.method });
  }
  return acc;
}

function flattenRoutines(nodes: RoutineNode[], acc: { name: string; path: string }[] = []) {
  for (const node of nodes) {
    if (node.kind === 'folder') flattenRoutines(node.children, acc);
    else acc.push({ name: node.name, path: node.path });
  }
  return acc;
}

async function copyCurl() {
  const open = useWorkspace.getState().openRequest;
  if (!open) return;
  const curl = await commands.exportCurl(open.request);
  try {
    await navigator.clipboard.writeText(curl);
  } catch {
    // Clipboard unavailable; ignore.
  }
}

async function copySnippet(generate: (request: HttpRequest) => string) {
  const open = useWorkspace.getState().openRequest;
  if (!open) return;
  try {
    await navigator.clipboard.writeText(generate(open.request));
  } catch {
    // Clipboard unavailable; ignore.
  }
}

async function aiRename() {
  const path = useWorkspace.getState().openPath;
  if (path) await autoNameRequest(path, { force: true });
}

export function CommandPalette({ onSend }: { onSend: () => void }) {
  const open = useUI((s) => s.paletteOpen);
  const close = useUI((s) => s.closePalette);
  const tree = useWorkspace((s) => s.tree);
  const workspaces = useWorkspace((s) => s.workspaces);
  const routineTree = useRoutines((s) => s.tree);
  const vaults = useVaults((s) => s.vaults);
  const aiAvailable = useUI((s) => s.aiAvailable);
  const openRequestId = useWorkspace((s) => s.openRequest?.id);
  const openSending = useSends((s) => (openRequestId ? !!s.byId[openRequestId]?.sending : false));
  const routineOpen = useRoutines((s) => s.openRoutine != null);
  const undoLabel = useUndo((s) => s.undoLabel);
  const redoLabel = useUndo((s) => s.redoLabel);
  const t = useI18n((s) => s.t);

  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const items = useMemo<Item[]>(() => {
    const ws = useWorkspace.getState();
    const vs = useVaults.getState();
    const ui = useUI.getState();
    const mcp = useMcp.getState();

    const actions: Item[] = [
      {
        id: 'new',
        label: t.palette.newRequest,
        hint: '⌘N',
        group: t.palette.groupAction,
        run: () => void ws.createRequest(),
      },
      {
        id: 'newfolder',
        label: t.palette.newFolder,
        group: t.palette.groupAction,
        run: () => void ws.createFolder(),
      },
      {
        id: 'newroutine',
        label: t.palette.newRoutine,
        group: t.palette.groupAction,
        run: () => void useRoutines.getState().create(),
      },
      {
        id: 'send',
        label: t.palette.sendRequest,
        hint: '⌘↵',
        group: t.palette.groupAction,
        run: onSend,
      },
      ...(undoLabel
        ? [
            {
              id: 'undo',
              label: t.palette.undo(undoLabel),
              hint: '⌘Z',
              group: t.palette.groupAction,
              run: () => void useUndo.getState().undo(),
            } satisfies Item,
          ]
        : []),
      ...(redoLabel
        ? [
            {
              id: 'redo',
              label: t.palette.redo(redoLabel),
              hint: '⇧⌘Z',
              group: t.palette.groupAction,
              run: () => void useUndo.getState().redo(),
            } satisfies Item,
          ]
        : []),
      ...(openSending && openRequestId
        ? [
            {
              id: 'stop',
              label: t.palette.stopRequest,
              hint: '⌘.',
              group: t.palette.groupAction,
              run: () => void useSends.getState().stop(openRequestId),
            } satisfies Item,
          ]
        : []),
      ...(routineOpen
        ? [
            {
              id: 'findreplace',
              label: t.palette.findReplace,
              hint: '⌘F',
              group: t.palette.groupAction,
              run: () => useRoutines.getState().setSearchOpen(true),
            } satisfies Item,
          ]
        : []),
      {
        id: 'curl',
        label: t.palette.copyAsCurl,
        group: t.palette.groupAction,
        run: () => void copyCurl(),
      },
      {
        id: 'fetch',
        label: t.palette.copyAsFetch,
        group: t.palette.groupAction,
        run: () => void copySnippet(toFetch),
      },
      // Export as code acts on the open routine first, else the open request.
      ...(routineOpen || openRequestId
        ? [
            {
              id: 'export-code',
              label: t.palette.exportAsCode,
              group: t.palette.groupAction,
              run: () => {
                const routines = useRoutines.getState();
                const target =
                  routines.openRoutine && routines.openPath
                    ? { kind: 'routine' as const, path: routines.openPath }
                    : ws.openPath
                      ? { kind: 'request' as const, path: ws.openPath }
                      : null;
                if (target) useExportCode.getState().openDialog(target);
              },
            } satisfies Item,
          ]
        : []),
      {
        id: 'vaults',
        label: t.palette.manageVaults,
        group: t.palette.groupAction,
        run: () => vs.openEditor(),
      },
      {
        id: 'mcp',
        label: t.palette.manageMcp,
        group: t.palette.groupAction,
        run: () => mcp.openManager(),
      },
      {
        id: 'cookies',
        label: t.palette.cookies,
        group: t.palette.groupAction,
        run: () => ui.openCookies(),
      },
      {
        id: 'settings',
        label: t.palette.settings,
        hint: '⌘,',
        group: t.palette.groupAction,
        run: () => ui.openSettings(),
      },
      {
        id: 'network',
        label: t.palette.networkSettings,
        group: t.palette.groupAction,
        run: () => ui.openSettings('network'),
      },
      {
        id: 'webhook',
        label: t.palette.webhookListener,
        group: t.palette.groupAction,
        run: () => void useWebhook.getState().openPanel(),
      },
      {
        id: 'open-ws',
        label: t.palette.openWorkspace,
        group: t.palette.groupAction,
        run: () => void pickWorkspace('open'),
      },
      {
        id: 'new-ws',
        label: t.palette.newWorkspace,
        group: t.palette.groupAction,
        run: () => void pickWorkspace('new'),
      },
      {
        id: 'import-postman',
        label: t.palette.importPostman,
        group: t.palette.groupAction,
        run: () => void importPostmanFlow(),
      },
      {
        id: 'import-openapi',
        label: t.palette.importOpenApi,
        group: t.palette.groupAction,
        run: () => void importOpenApiFlow(),
      },
      {
        id: 'import-bruno',
        label: t.palette.importBruno,
        group: t.palette.groupAction,
        run: () => void importBrunoFlow(),
      },
      {
        id: 'export-postman',
        label: t.palette.exportPostman,
        group: t.palette.groupAction,
        run: () => void exportPostmanFlow(),
      },
      {
        id: 'export-vault-env',
        label: t.palette.exportVaultEnv,
        group: t.palette.groupAction,
        run: () => void exportVaultEnvFlow(),
      },
      {
        id: 'theme',
        label: t.palette.toggleTheme,
        group: t.palette.groupAction,
        run: () => ui.toggleTheme(),
      },
    ];
    if (ws.selectedPaths.length > 0) {
      const many = ws.selectedPaths.length > 1;
      actions.push(
        {
          id: 'dup',
          label: t.palette.duplicateSelection(many),
          hint: '⌘D',
          group: t.palette.groupAction,
          run: () => void ws.duplicate(ws.selectedPaths),
        },
        {
          id: 'del',
          label: t.palette.deleteSelection(many),
          hint: '⌘⌫',
          group: t.palette.groupAction,
          run: () => void ws.remove(ws.selectedPaths),
        },
      );
    }
    if (aiAvailable && ws.openRequest) {
      actions.push({
        id: 'ai-name',
        label: t.palette.suggestNameWithAi,
        hint: '✨',
        group: t.palette.groupAction,
        run: () => void aiRename(),
      });
    }

    const requests: Item[] = flattenRequests(tree).map((r) => ({
      id: `req:${r.path}`,
      label: r.name,
      group: t.palette.groupOpen,
      method: r.method,
      run: () => void ws.selectRequest(r.path),
    }));

    const routines: Item[] = flattenRoutines(routineTree).map((r) => ({
      id: `routine:${r.path}`,
      label: r.name,
      group: t.palette.groupRoutine,
      run: () => void useRoutines.getState().open(r.path),
    }));

    const envs: Item[] = vaults.flatMap((vf) =>
      vf.vault.variants.map((variant) => ({
        id: `env:${vf.path}:${variant.id}`,
        label: `${vf.vault.name} · ${variant.name}`,
        group: t.palette.groupEnvironment,
        run: () => vs.setActive(vf.path, variant.id),
      })),
    );

    const wsItems: Item[] = workspaces
      .filter((w) => w.path !== ws.root)
      .map((w) => ({
        id: `ws:${w.path}`,
        label: t.palette.switchTo(w.name),
        group: t.palette.groupWorkspace,
        run: () => void switchWorkspace(w.path),
      }));

    return [...actions, ...requests, ...routines, ...envs, ...wsItems];
  }, [
    tree,
    workspaces,
    routineTree,
    vaults,
    onSend,
    aiAvailable,
    openRequestId,
    routineOpen,
    openSending,
    undoLabel,
    redoLabel,
    t,
  ]);

  const filtered = useMemo(() => {
    return items
      .map((item) => ({ item, score: fuzzy(query, `${item.label} ${item.group}`) }))
      .filter((r): r is { item: Item; score: number } => r.score !== null)
      .sort((a, b) => a.score - b.score)
      .map((r) => r.item);
  }, [items, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset cursor as results change
  useEffect(() => setIndex(0), [query]);

  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  if (!open) return null;

  const run = (item: Item | undefined) => {
    if (!item) return;
    close();
    item.run();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 pt-[14vh]"
      onMouseDown={close}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-card border border-border bg-surface shadow-pop"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <input
          ref={inputRef}
          value={query}
          spellCheck={false}
          placeholder={t.palette.placeholder}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setIndex((i) => Math.min(filtered.length - 1, i + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setIndex((i) => Math.max(0, i - 1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              run(filtered[index]);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              close();
            }
          }}
          className="w-full border-b border-border bg-transparent px-4 py-3 text-sm text-fg placeholder:text-subtle focus:outline-none"
        />
        <div ref={listRef} className="max-h-80 overflow-y-auto p-1.5">
          {filtered.length === 0 && (
            <p className="px-3 py-6 text-center text-xs text-subtle">{t.palette.noMatches}</p>
          )}
          {filtered.map((item, i) => (
            <button
              key={item.id}
              type="button"
              data-active={i === index}
              onMouseMove={() => setIndex(i)}
              onClick={() => run(item)}
              className={cn(
                'flex w-full items-center gap-2.5 rounded-control px-3 py-2 text-left text-[13px]',
                i === index ? 'bg-accent-soft text-fg' : 'text-fg',
              )}
            >
              {item.method && (
                <span
                  className={cn(
                    'w-9 shrink-0 font-mono text-[10px] font-semibold',
                    methodColor(item.method),
                  )}
                >
                  {item.method}
                </span>
              )}
              <span className="flex-1 truncate">{item.label}</span>
              {item.hint && <span className="font-mono text-[11px] text-subtle">{item.hint}</span>}
              <span className="text-[10px] uppercase tracking-wider text-subtle">{item.group}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
