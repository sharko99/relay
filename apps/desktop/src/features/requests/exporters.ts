import { save as saveFileDialog } from '@tauri-apps/plugin-dialog';
import { tr } from '@/i18n';
import { commands, unwrap } from '@/ipc';
import { useToast } from '@/stores/toast';
import { useVaults } from '@/stores/vaults';
import { useWorkspace } from '@/stores/workspace';

// Export flows: pick a destination, hand it to the Rust exporter, report.

export async function exportPostmanFlow(): Promise<void> {
  const { root, name } = useWorkspace.getState();
  if (!root) return;
  // The dialog is inside the guard too: a denied/failed picker must surface,
  // not vanish (the save capability was the original silent failure).
  try {
    const dest = await saveFileDialog({
      defaultPath: `${name || 'Relay'}.postman_collection.json`,
      filters: [{ name: tr().requests.importExport.postmanFilter, extensions: ['json'] }],
    });
    if (!dest) return;
    const count = unwrap(await commands.exportPostman(root, dest));
    useToast.getState().show({
      message: tr().requests.importExport.exportedRequests(count),
    });
  } catch (e) {
    useToast.getState().show({ message: e instanceof Error ? e.message : String(e) });
  }
}

export async function exportVaultEnvFlow(): Promise<void> {
  const { vaults, activeVaultPath, activeVariantId } = useVaults.getState();
  const vault = vaults.find((v) => v.path === activeVaultPath);
  const variant = vault?.vault.variants.find((v) => v.id === activeVariantId);
  if (!vault || !variant || !activeVaultPath || !activeVariantId) {
    useToast.getState().show({ message: tr().requests.importExport.noEnvironment });
    return;
  }
  try {
    const dest = await saveFileDialog({
      defaultPath: `${vault.vault.name}.${variant.name}.env`,
      filters: [{ name: tr().requests.importExport.envFilter, extensions: ['env'] }],
    });
    if (!dest) return;
    unwrap(await commands.exportVaultEnv(activeVaultPath, activeVariantId, dest));
    useToast
      .getState()
      .show({ message: tr().requests.importExport.vaultExported(vault.vault.name, variant.name) });
  } catch (e) {
    useToast.getState().show({ message: e instanceof Error ? e.message : String(e) });
  }
}
