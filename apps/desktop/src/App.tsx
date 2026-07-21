import { useCallback, useEffect } from 'react';
import { ConfirmHost } from '@/design-system/ConfirmHost';
import { ContextMenuHost } from '@/design-system/ContextMenu';
import { SplitPane } from '@/design-system/SplitPane';
import { ToastHost } from '@/design-system/Toast';
import { CommandPalette } from '@/features/command-palette/CommandPalette';
import { VaultEditor } from '@/features/environments/VaultEditor';
import { ExportCodeDialog } from '@/features/export-code/ExportCodeDialog';
import { GuideModal } from '@/features/guides/GuideModal';
import { McpManager } from '@/features/mcp/McpManager';
import { SettingsModal } from '@/features/preferences/SettingsModal';
import { maybeAutoNameOpen } from '@/features/requests/autoName';
import { CookieManager } from '@/features/requests/CookieManager';
import { exportPostmanFlow, exportVaultEnvFlow } from '@/features/requests/exporters';
import {
  importBrunoFlow,
  importOpenApiFlow,
  importPostmanFlow,
} from '@/features/requests/importers';
import { RequestBar } from '@/features/requests/RequestBar';
import { RequestTabs } from '@/features/requests/RequestTabs';
import { ResponsePane } from '@/features/requests/ResponsePane';
import { RoutineCanvas } from '@/features/routines/RoutineCanvas';
import { RunPromptOverlay } from '@/features/routines/RunPromptOverlay';
import { openWorkspace, pickWorkspace } from '@/features/shell/session';
import { TitleBar } from '@/features/shell/TitleBar';
import {
  copySelectedNode,
  copySelectedRoutine,
  pasteIntoRoutines,
  pasteIntoSidebar,
} from '@/features/sidebar/clipboardActions';
import { Sidebar } from '@/features/sidebar/Sidebar';
import { WebhookPanel } from '@/features/webhook/WebhookPanel';
import { commands, events, unwrap } from '@/ipc';
import { useIpcEvent } from '@/ipc/useIpcEvent';
import { useClaude } from '@/stores/claude';
import { inEditable, useClipboard } from '@/stores/clipboard';
import { confirmDialog } from '@/stores/confirm';
import { useExportCode } from '@/stores/exportCode';
import { useGuides } from '@/stores/guides';
import { useMcp } from '@/stores/mcp';
import { useRoutines } from '@/stores/routines';
import { useRun } from '@/stores/run';
import { useSends } from '@/stores/sends';
import { useToast } from '@/stores/toast';
import { useUI } from '@/stores/ui';
import { useUndo } from '@/stores/undo';
import { useVaults } from '@/stores/vaults';
import { useWebhook } from '@/stores/webhook';
import { useWorkspace } from '@/stores/workspace';

/** Confirm a ⌘⌫ tree delete (requests/routines) — recoverable via the Trash.
 *  Right-click Delete is deliberate enough to skip this. */
function confirmTrash(count: number): Promise<boolean> {
  return confirmDialog({
    title: count === 1 ? 'Move to Trash?' : `Move ${count} items to Trash?`,
    message: 'Deleted items go to the system Trash.',
    confirmLabel: 'Move to Trash',
  });
}

/** Route a native-menu click to the same action its shortcut would run
 *  (see src-tauri/src/menu.rs and CLAUDE.md system #12). */
function handleMenuAction(action: string) {
  const ws = useWorkspace.getState();
  const rt = useRoutines.getState();
  // Guides carry a `guide:<id>` id built from the catalog (see menu.rs GUIDE_MENU).
  if (action.startsWith('guide:')) {
    useGuides.getState().open(action.slice('guide:'.length));
    return;
  }
  switch (action) {
    case 'new-request':
      void ws.createRequest();
      break;
    case 'new-folder':
      void ws.createFolder();
      break;
    case 'new-routine':
      void rt.create();
      break;
    case 'open-workspace':
      void pickWorkspace('open');
      break;
    case 'new-workspace':
      void pickWorkspace('new');
      break;
    case 'import-postman':
      void importPostmanFlow();
      break;
    case 'import-openapi':
      void importOpenApiFlow();
      break;
    case 'import-bruno':
      void importBrunoFlow();
      break;
    case 'export-postman':
      void exportPostmanFlow();
      break;
    case 'export-vault-env':
      void exportVaultEnvFlow();
      break;
    case 'export-code': {
      if (rt.openRoutine && rt.openPath) {
        useExportCode.getState().openDialog({ kind: 'routine', path: rt.openPath });
      } else if (ws.openPath) {
        useExportCode.getState().openDialog({ kind: 'request', path: ws.openPath });
      } else {
        useToast.getState().show({ message: 'Open a request or routine to export' });
      }
      break;
    }
    case 'reload-editor': {
      if (rt.openRoutine) void rt.refreshOpen();
      else if (ws.openPath) void ws.refreshOpen();
      else break;
      useToast.getState().show({ message: 'Reloaded from disk' }, { durationMs: 2000 });
      break;
    }
    case 'command-palette':
      useUI.getState().togglePalette();
      break;
    case 'toggle-theme':
      useUI.getState().toggleTheme();
      break;
    case 'manage-vaults':
      useVaults.getState().openEditor();
      break;
    case 'manage-mcp':
      useMcp.getState().openManager();
      break;
    case 'cookies':
      useUI.getState().openCookies();
      break;
    case 'settings':
      useUI.getState().openSettings();
      break;
    case 'webhook-listener':
      void useWebhook.getState().openPanel();
      break;
    case 'browse-guides':
      useUI.getState().openSettings('help');
      break;
    case 'keyboard-shortcuts':
      useUI.getState().openSettings('shortcuts');
      break;
  }
}

export function App() {
  const openRequest = useWorkspace((s) => s.openRequest);
  const dirty = useWorkspace((s) => s.dirty);
  const patchOpenRequest = useWorkspace((s) => s.patchOpenRequest);
  const saveOpen = useWorkspace((s) => s.saveOpen);
  const editorOpen = useVaults((s) => s.editorOpen);
  const mcpManagerOpen = useMcp((s) => s.managerOpen);
  const cookiesOpen = useUI((s) => s.cookiesOpen);
  const settingsTab = useUI((s) => s.settingsTab);
  const openRoutine = useRoutines((s) => s.openRoutine);
  const webhookOpen = useWebhook((s) => s.panelOpen);
  const activeGuideId = useGuides((s) => s.activeId);

  // Send state lives per request id in the sends store; the open request's
  // slice drives this view.
  const sendState = useSends((s) => (openRequest ? s.byId[openRequest.id] : undefined));

  const aiAvailable = useUI((s) => s.aiAvailable);
  const openUrl = useWorkspace((s) => s.openRequest?.request.url);

  // Auto-name: once an Untitled request's URL settles into something
  // complete, ask the on-device model for a name.
  useEffect(() => {
    if (!aiAvailable || !openUrl) return;
    const t = setTimeout(() => maybeAutoNameOpen(), 1200);
    return () => clearTimeout(t);
  }, [aiAvailable, openUrl]);

  // Apply the saved theme before first paint of interactive content.
  useEffect(() => {
    useUI.getState().applyTheme();
  }, []);

  // Suppress the native webview context menu everywhere (Reload/devtools/OS
  // text actions); surfaces open Relay's own menu via openContextMenu.
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => e.preventDefault();
    document.addEventListener('contextmenu', onContextMenu);
    return () => document.removeEventListener('contextmenu', onContextMenu);
  }, []);

  // A file dropped outside a drop zone would otherwise navigate the webview to
  // the file, blowing the app away. Zones (File body tab) handle drops before
  // these window-level listeners see them.
  useEffect(() => {
    const guard = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    window.addEventListener('dragover', guard);
    window.addEventListener('drop', guard);
    return () => {
      window.removeEventListener('dragover', guard);
      window.removeEventListener('drop', guard);
    };
  }, []);

  // Open the last-opened (or default) workspace and hydrate every domain that
  // hangs off its root; then probe the app-level, workspace-independent bits.
  useEffect(() => {
    void (async () => {
      await openWorkspace('default');
      await useUndo.getState().sync();
      await useUI.getState().checkAi();
      await useClaude.getState().check();
      // Once content is up, welcome a first-time user (shown once).
      useGuides.getState().maybeAutoOpen('app');
    })();
  }, []);

  // On first opening a request, restore its last saved response from history
  // so the pane shows where you left off. Requests with live state keep it.
  useEffect(() => {
    const id = openRequest?.id;
    if (!id || useSends.getState().byId[id]) return;
    const root = useWorkspace.getState().root;
    if (!root) return;
    let cancelled = false;
    void (async () => {
      try {
        const [latest] = unwrap(await commands.listHistory(root, id, 1));
        if (cancelled || !latest) return;
        const entry = unwrap(await commands.getHistoryEntry(root, latest.id));
        if (!cancelled) useSends.getState().hydrate(id, entry.response);
      } catch {
        // No history yet (or unreadable) — leave the pane empty.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [openRequest?.id]);

  // Auto-refresh: when a workspace file changes on disk from outside the app
  // (e.g. saved from VS Code), reload the open editor and refresh the sidebar.
  // "Disk wins" — the external version replaces the in-memory copy. The app's
  // own writes are filtered out Rust-side, so autosaves never bounce back here.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    const pending = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const flush = () => {
      const ws = useWorkspace.getState();
      const rt = useRoutines.getState();
      for (const path of pending) {
        if (rt.openPath && path === rt.openPath) void rt.refreshOpen();
        else if (ws.openPath && path === ws.openPath) void ws.refreshOpen();
      }
      pending.clear();
      // Reflect any structural change (external add / rename / delete) and keep
      // sidebar method badges in sync with edited files.
      void ws.reload();
      void rt.load();
    };

    void events.workspaceFileChanged
      .listen((e) => {
        pending.add(e.payload.path);
        clearTimeout(timer);
        timer = setTimeout(flush, 120);
      })
      .then((u) => {
        if (disposed) u();
        else unlisten = u;
      });

    return () => {
      disposed = true;
      unlisten?.();
      clearTimeout(timer);
    };
  }, []);

  // Native menu clicks route to the same actions as the keymap (see menu.rs).
  useIpcEvent(events.menuAction, (p) => handleMenuAction(p.action));

  // Undo journal changes (Rust-side) keep the keymap/palette labels current.
  useIpcEvent(events.undoStatus, (p) => useUndo.getState().setStatus(p.undo, p.redo));

  // Webhook listener streams: captures into the inbox, connection state onto
  // the status dot. Listening outlives the panel — only Stop disarms.
  useIpcEvent(events.webhookCapture, (p) => useWebhook.getState().onCapture(p));
  useIpcEvent(events.webhookStatus, (p) => useWebhook.getState().onStatus(p.state, p.message));

  // Debounced autosave — every edit lands on disk ~400ms after typing stops.
  useEffect(() => {
    if (!dirty) return;
    const t = setTimeout(() => void saveOpen(), 400);
    return () => clearTimeout(t);
  }, [dirty, openRequest, saveOpen]);

  const send = useCallback(async () => {
    const current = useWorkspace.getState().openRequest;
    if (!current) return;
    await saveOpen();
    void useSends.getState().send(current.id, current.request);
  }, [saveOpen]);

  // Global keyboard map — the keyboard-first contract.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // A bare Escape stops the routine run. Overlays (viewer, settings,
        // menus, completion popovers…) own Escape and preventDefault it —
        // their handlers registered after this one, so decide next tick.
        setTimeout(() => {
          if (!e.defaultPrevented) useRun.getState().cancel();
        }, 0);
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const store = useWorkspace.getState();
      switch (e.key) {
        case 'k':
          e.preventDefault();
          useUI.getState().togglePalette();
          break;
        case ',':
          // macOS Settings convention.
          e.preventDefault();
          useUI.getState().openSettings();
          break;
        case 'f':
          // Find & replace across the open routine (reachable from editable
          // fields too — ⌘F never types text).
          if (!useRoutines.getState().openRoutine) break;
          e.preventDefault();
          useRoutines.getState().setSearchOpen(true);
          break;
        case 'a': {
          // ⌘A outside an editable field selects the response body — never
          // the whole app. Inside inputs/editors, native select-all applies.
          const t = e.target instanceof HTMLElement ? e.target : null;
          if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) break;
          e.preventDefault();
          const bodyEl = document.querySelector('[data-response-body]');
          const selection = window.getSelection();
          if (bodyEl && selection) {
            selection.removeAllRanges();
            const range = document.createRange();
            range.selectNodeContents(bodyEl);
            selection.addRange(range);
          }
          break;
        }
        case 'Enter':
          e.preventDefault();
          void send();
          break;
        case '.': {
          // macOS stop convention: ⌘. stops the open request's in-flight send.
          const open = store.openRequest;
          if (open && useSends.getState().byId[open.id]?.sending) {
            e.preventDefault();
            void useSends.getState().stop(open.id);
          }
          break;
        }
        case 'n':
          e.preventDefault();
          void store.createRequest();
          break;
        case 'z':
        case 'Z': {
          // App-level undo/redo (docs/design/undo.md). Inside editable fields
          // native text undo applies — the journal only sees saved documents.
          if (inEditable(e.target)) break;
          e.preventDefault();
          const history = useUndo.getState();
          void (e.shiftKey ? history.redo() : history.undo());
          break;
        }
        case 'r': {
          // ⌘R reloads the open editor from disk — never the webview.
          e.preventDefault();
          const routines = useRoutines.getState();
          if (routines.openRoutine) {
            void routines.refreshOpen();
          } else if (store.openPath) {
            void store.refreshOpen();
          } else {
            break;
          }
          useToast.getState().show({ message: 'Reloaded from disk' }, { durationMs: 2000 });
          break;
        }
        // One domain at a time (stores/selection.ts): nodes > request-tree
        // items > routine-tree items > open routine. Actions apply to every
        // selected item in the focused domain.
        case 'd': {
          const routines = useRoutines.getState();
          if (routines.selectedStepIds.length) {
            e.preventDefault();
            routines.duplicateSelectedSteps();
          } else if (store.selectedPaths.length) {
            e.preventDefault();
            void store.duplicate(store.selectedPaths);
          } else if (routines.selectedPaths.length) {
            e.preventDefault();
            void routines.duplicate(routines.selectedPaths);
          } else if (routines.openRoutine && routines.openPath) {
            e.preventDefault();
            void routines.duplicate(routines.openPath);
          }
          break;
        }
        case 'c': {
          // Focused nodes are copied by the canvas's own listener; an active
          // text selection keeps native copy.
          const routines = useRoutines.getState();
          if (routines.selectedStepIds.length) break;
          if (inEditable(e.target) || window.getSelection()?.toString()) break;
          // A focused routine-tree item copies the routine; else the request.
          if (routines.selectedPaths.length) void copySelectedRoutine();
          else void copySelectedNode();
          break;
        }
        case 'v': {
          if (inEditable(e.target)) break;
          // A copied routine/folder pastes into the routines tree, wherever focus is.
          const item = useClipboard.getState().item;
          if (item?.kind === 'routine' || item?.kind === 'routine-folder') {
            void pasteIntoRoutines();
            break;
          }
          // With a routine open and no request-tree selection, the canvas paste
          // listener owns ⌘V; a selected tree item routes to the sidebar even then.
          if (useRoutines.getState().openRoutine && !store.selectedPaths.length) break;
          void pasteIntoSidebar();
          break;
        }
        case 'Backspace': {
          const routines = useRoutines.getState();
          if (routines.selectedStepIds.length) {
            // Canvas step deletion is a routine edit, not a file delete — no confirm.
            e.preventDefault();
            routines.removeSelectedSteps();
          } else if (store.selectedPaths.length) {
            // ⌘⌫ is easy to hit by accident and can wipe a folder — confirm first.
            e.preventDefault();
            const paths = store.selectedPaths;
            void confirmTrash(paths.length).then((ok) => {
              if (ok) void store.remove(paths);
            });
          } else if (routines.selectedPaths.length) {
            e.preventDefault();
            const paths = routines.selectedPaths;
            void confirmTrash(paths.length).then((ok) => {
              if (ok) void routines.remove(paths);
            });
          }
          break;
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [send]);

  return (
    <div className="flex h-full flex-col bg-bg text-fg">
      <TitleBar />
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        <main className="flex min-w-0 flex-1 flex-col">
          {webhookOpen ? (
            <WebhookPanel />
          ) : openRoutine ? (
            <RoutineCanvas />
          ) : openRequest ? (
            <>
              <RequestBar
                request={openRequest.request}
                sending={sendState?.sending ?? false}
                onChange={patchOpenRequest}
                onSend={send}
                onStop={() => void useSends.getState().stop(openRequest.id)}
              />
              <SplitPane
                initial={45}
                top={
                  <RequestTabs
                    requestId={openRequest.id}
                    request={openRequest.request}
                    onChange={patchOpenRequest}
                  />
                }
                bottom={
                  <ResponsePane
                    response={sendState?.response ?? null}
                    error={sendState?.error ?? null}
                    sending={sendState?.sending ?? false}
                    stopped={sendState?.stopped ?? false}
                    requestId={openRequest.id}
                    onRestore={patchOpenRequest}
                  />
                }
              />
            </>
          ) : (
            <EmptyState />
          )}
        </main>
      </div>
      {editorOpen && <VaultEditor />}
      {mcpManagerOpen && <McpManager />}
      {cookiesOpen && <CookieManager />}
      {settingsTab && <SettingsModal />}
      {activeGuideId && <GuideModal />}
      <ExportCodeDialog />
      <RunPromptOverlay />
      <CommandPalette onSend={send} />
      <ContextMenuHost />
      <ConfirmHost />
      <ToastHost />
    </div>
  );
}

function EmptyState() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-1 text-sm text-subtle">
      <p>Select a request, or press ⌘N to create one.</p>
    </div>
  );
}
