import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
import type { ImportReport, Result } from '@/ipc';
import { type AppError, commands, unwrap } from '@/ipc';
import { useToast } from '@/stores/toast';
import { useVaults } from '@/stores/vaults';
import { useWorkspace } from '@/stores/workspace';

// Import flows: pick a file, hand it to the Rust importer, reload, report.

type Importer = {
  /** File filters, or a directory pick when absent (Bruno collections). */
  filters?: { name: string; extensions: string[] }[];
  run: (root: string, path: string) => Promise<Result<ImportReport, AppError>>;
};

const POSTMAN: Importer = {
  filters: [{ name: 'Postman collection', extensions: ['json'] }],
  run: (root, path) => commands.importPostman(root, path),
};

const OPENAPI: Importer = {
  filters: [{ name: 'OpenAPI spec', extensions: ['json', 'yaml', 'yml'] }],
  run: (root, path) => commands.importOpenapi(root, path),
};

const BRUNO: Importer = {
  run: (root, path) => commands.importBruno(root, path),
};

async function importFlow(importer: Importer): Promise<void> {
  const root = useWorkspace.getState().root;
  if (!root) return;
  const file = await openFileDialog(
    importer.filters
      ? { multiple: false, filters: importer.filters }
      : { multiple: false, directory: true },
  );
  if (typeof file !== 'string') return;

  try {
    const report = unwrap(await importer.run(root, file));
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

export const importPostmanFlow = () => importFlow(POSTMAN);
export const importOpenApiFlow = () => importFlow(OPENAPI);
export const importBrunoFlow = () => importFlow(BRUNO);
