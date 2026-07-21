import { open as openFolderDialog } from '@tauri-apps/plugin-dialog';
import { tr } from '@/i18n';
import { commands } from '@/ipc';
import { useMcp } from '@/stores/mcp';
import { useRoutines } from '@/stores/routines';
import { useRun } from '@/stores/run';
import { useToast } from '@/stores/toast';
import { useVaults } from '@/stores/vaults';
import { useWorkspace } from '@/stores/workspace';

/**
 * Open a workspace and re-hydrate every domain that hangs off its root —
 * vaults, MCP servers, routines, and the run cache. This is the single
 * sequence shared by app startup (`'default'` → the last-opened workspace, or
 * `~/Relay` on first run) and switching to another root, so the two can never
 * drift apart.
 *
 * On a switch the open routine/request are dropped first (their files live
 * under the *old* root); `switchTo` then resets the requests tree/selection and
 * `initVaults` re-derives the active vault for the new workspace (falling back
 * to its first vault when the remembered path isn't found).
 */
export async function openWorkspace(target: 'default' | { root: string }): Promise<void> {
  if (target === 'default') {
    await useWorkspace.getState().init();
  } else {
    useRoutines.getState().close();
    useRun.getState().clear();
    await useWorkspace.getState().switchTo(target.root);
  }
  await useVaults.getState().initVaults();
  await useMcp.getState().load();
  await useRoutines.getState().load();
  await useWorkspace.getState().loadWorkspaces();
}

/** Switch to a known workspace root, surfacing any failure as a toast. */
export async function switchWorkspace(root: string): Promise<void> {
  if (root === useWorkspace.getState().root) return;
  try {
    await openWorkspace({ root });
  } catch (e) {
    useToast.getState().show({
      message: tr().sidebar.workspace.openFailed(e instanceof Error ? e.message : String(e)),
    });
  }
}

/**
 * Pick a folder via the native dialog and open it as a workspace. Both modes
 * use the same picker (its built-in "New Folder" button is how "New Workspace"
 * names a fresh one); an empty folder is scaffolded on open, an existing Relay
 * folder just loads.
 */
export async function pickWorkspace(mode: 'open' | 'new'): Promise<void> {
  const title =
    mode === 'new' ? tr().sidebar.workspace.newDialogTitle : tr().sidebar.workspace.openDialogTitle;
  const picked = await openFolderDialog({ directory: true, multiple: false, title }).catch(
    () => null,
  );
  if (typeof picked === 'string') await switchWorkspace(picked);
}

/** Drop a workspace from the recent list (never touches files on disk). */
export async function forgetWorkspace(root: string): Promise<void> {
  useWorkspace.setState({ workspaces: await commands.forgetWorkspace(root) });
}
