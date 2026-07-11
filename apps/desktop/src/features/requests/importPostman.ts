import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
import { commands, unwrap } from '@/ipc';
import { useToast } from '@/stores/toast';
import { useVaults } from '@/stores/vaults';
import { useWorkspace } from '@/stores/workspace';

/** Pick a Postman collection file and import it into the workspace. */
export async function importPostmanFlow(): Promise<void> {
  const root = useWorkspace.getState().root;
  if (!root) return;
  const file = await openFileDialog({
    multiple: false,
    filters: [{ name: 'Postman collection', extensions: ['json'] }],
  });
  if (typeof file !== 'string') return;

  try {
    const report = unwrap(await commands.importPostman(root, file));
    await useWorkspace.getState().reload();
    await useVaults.getState().reload();
    const parts = [`${report.requests} request${report.requests === 1 ? '' : 's'}`];
    if (report.vault) parts.push(`vault "${report.vault}"`);
    parts.push(...report.warnings);
    useToast.getState().show({ message: `Imported ${parts.join(' · ')}` });
  } catch (e) {
    useToast.getState().show({ message: e instanceof Error ? e.message : String(e) });
  }
}
