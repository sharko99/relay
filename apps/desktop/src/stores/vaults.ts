import { create } from 'zustand';
import type { EnvRef, Vault, VaultFile } from '@/ipc';
import { commands, unwrap } from '@/ipc';
import { useGuides } from './guides';
import { useWorkspace } from './workspace';

const LS_VAULT = 'relay.activeVaultPath';
const LS_VARIANT = 'relay.activeVariantId';

interface VaultState {
  vaults: VaultFile[];
  activeVaultPath: string | null;
  activeVariantId: string | null;
  editorOpen: boolean;

  initVaults: () => Promise<void>;
  reload: () => Promise<void>;
  setActive: (vaultPath: string, variantId: string) => void;
  /** Explicitly no environment; requests send without vault resolution. */
  clearActive: () => void;
  setVariant: (variantId: string) => void;
  openEditor: () => void;
  closeEditor: () => void;

  createVault: (name: string) => Promise<void>;
  deleteVault: (path: string) => Promise<void>;
  /** Save a vault; the file follows its name, so the settled file (possibly
   *  moved, name possibly suffixed) comes back for callers to adopt. */
  persistVault: (path: string, vault: Vault) => Promise<VaultFile>;
  /** Convert a secret key back to plaintext: its keychain values are inlined
   *  into the vault file on disk (Rust-side) and the keychain copies purged.
   *  Dialog-gated in the editor; the settled, now non-secret vault comes back. */
  demoteSecretKey: (path: string, vault: Vault, keyName: string) => Promise<VaultFile>;
}

/** The active (vault, variant) pair the engine resolves against, if any. */
export function activeEnv(): EnvRef | null {
  const { activeVaultPath, activeVariantId } = useVaults.getState();
  if (!activeVaultPath || !activeVariantId) return null;
  return { vaultPath: activeVaultPath, variant: activeVariantId };
}

/** Key names of the active vault — the `{{…}}` completion pool. */
export function activeVaultKeys(): string[] {
  const { vaults, activeVaultPath } = useVaults.getState();
  const active = vaults.find((v) => v.path === activeVaultPath);
  if (!active) return [];
  const keys = active.vault.keys.map((k) => k.key);
  // The OAuth token key is virtual (declared in `oauth`, not a keys row) but is
  // a real reference source: requests use {{tokenKey}}.
  const tokenKey = active.vault.oauth?.tokenKey;
  if (tokenKey && !keys.includes(tokenKey)) keys.push(tokenKey);
  return keys;
}

/** Resolve a key's literal value under a variant (inherit/default rules);
 *  secrets resolve to null — their values never reach the frontend. */
function resolveLiteral(
  vault: Vault,
  key: Vault['keys'][number],
  variantId: string,
  seen: Set<string>,
): string | null {
  if (seen.has(variantId)) return null; // inheritance cycle
  seen.add(variantId);
  const cell = key.cells.find((c) => c.variant === variantId);
  if (!cell) {
    const def = vault.variants.find((v) => v.isDefault) ?? vault.variants[0];
    if (!def || def.id === variantId) return null;
    return resolveLiteral(vault, key, def.id, seen);
  }
  if (cell.kind.type === 'value') return cell.kind.value;
  if (cell.kind.type === 'inherit') return resolveLiteral(vault, key, cell.kind.from, seen);
  return null; // secret
}

/** The active (vault, variant) pair, or null when neither is fully selected. */
function activeVaultAndVariant(): { vault: Vault; variantId: string } | null {
  const { vaults, activeVaultPath, activeVariantId } = useVaults.getState();
  const active = vaults.find((v) => v.path === activeVaultPath);
  return active && activeVariantId ? { vault: active.vault, variantId: activeVariantId } : null;
}

/** Resolve a key for display under the active (vault, variant): its literal
 *  value, `'secret'` for secret keys (values never reach the frontend), or
 *  null when the key doesn't exist or has no value here. */
export function peekVaultKey(
  name: string,
): { kind: 'value'; value: string; variant: string } | { kind: 'secret' } | null {
  const sel = activeVaultAndVariant();
  if (!sel) return null;
  const { vault, variantId } = sel;
  const key = vault.keys.find((k) => k.key === name);
  if (!key) {
    // The virtual OAuth token key resolves as a keychain secret.
    if (vault.oauth?.tokenKey === name) return { kind: 'secret' };
    return null;
  }
  if (key.secret) return { kind: 'secret' };
  const value = resolveLiteral(vault, key, variantId, new Set());
  if (value == null) return null;
  const variant = vault.variants.find((v) => v.id === variantId)?.name ?? '';
  return { kind: 'value', value, variant };
}

/** Non-secret keys of the active (vault, variant) with their resolved
 *  literals — the pool for value → `{{reference}}` suggestions. Secret
 *  values never reach the frontend, so they can never appear here. */
export function activeVaultLiterals(): { key: string; value: string }[] {
  const sel = activeVaultAndVariant();
  if (!sel) return [];
  const { vault, variantId } = sel;
  return vault.keys
    .filter((k) => !k.secret)
    .flatMap((k) => {
      const value = resolveLiteral(vault, k, variantId, new Set());
      return value ? [{ key: k.key, value }] : [];
    });
}

/** Reveal a reference's resolved value for the active (vault, variant) — the
 *  deliberate escape hatch to invariant #8, called only by the peek card's
 *  explicit Reveal gesture. Returns null when nothing is selected/resolves. */
export async function revealActiveSecret(key: string): Promise<string | null> {
  const { activeVaultPath, activeVariantId } = useVaults.getState();
  if (!activeVaultPath || !activeVariantId) return null;
  return unwrap(await commands.revealSecret(activeVaultPath, activeVariantId, key));
}

/** Active-vault keys whose resolved literal equals `value` exactly. */
export function matchVaultKeysByValue(value: string): string[] {
  const sel = activeVaultAndVariant();
  if (!sel || value === '') return [];
  const { vault, variantId } = sel;
  return vault.keys
    .filter((k) => !k.secret)
    .filter((k) => resolveLiteral(vault, k, variantId, new Set()) === value)
    .map((k) => k.key);
}

const KEY_CHARS = /[^a-zA-Z0-9_]+/g;

/** Suggest a vault key name for an extracted value ("api base url" → api_base_url). */
export function suggestKeyName(seed: string): string {
  const cleaned = seed
    .trim()
    .replace(KEY_CHARS, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
  return cleaned.slice(0, 32) || 'value';
}

/**
 * Store `value` in the active vault under `name` (as a literal on the default
 * variant, so every variant resolves it) and return the final key name — the
 * existing key is reused when it already holds this value, or the name is
 * suffixed to avoid clobbering a different one.
 */
export async function addKeyToActiveVault(name: string, value: string): Promise<string | null> {
  const { vaults, activeVaultPath, persistVault } = useVaults.getState();
  const active = vaults.find((v) => v.path === activeVaultPath);
  if (!active) return null;
  const vault = active.vault;
  const defaultVariant = vault.variants.find((v) => v.isDefault) ?? vault.variants[0];
  if (!defaultVariant) return null;

  const literalOf = (keyName: string): string | null => {
    const key = vault.keys.find((k) => k.key === keyName);
    const cell = key?.cells.find((c) => c.variant === defaultVariant.id);
    return cell?.kind.type === 'value' ? cell.kind.value : null;
  };

  let final = suggestKeyName(name);
  for (let n = 2; vault.keys.some((k) => k.key === final); n++) {
    if (literalOf(final) === value) return final; // same value → reuse as-is
    final = `${suggestKeyName(name)}_${n}`;
  }

  await persistVault(active.path, {
    ...vault,
    keys: [
      ...vault.keys,
      {
        key: final,
        secret: false,
        cells: [{ variant: defaultVariant.id, kind: { type: 'value', value } }],
      },
    ],
  });
  return final;
}

export const useVaults = create<VaultState>((set, get) => ({
  vaults: [],
  activeVaultPath: null,
  activeVariantId: null,
  editorOpen: false,

  initVaults: async () => {
    await get().reload();
    // Restore the last active selection, or default to the first vault's
    // default variant.
    const { vaults } = get();
    const savedVault = localStorage.getItem(LS_VAULT);
    const savedVariant = localStorage.getItem(LS_VARIANT);
    // '' is the explicit "no environment" choice; don't fall back to a vault.
    if (savedVault === '') return;
    const vault = vaults.find((v) => v.path === savedVault) ?? vaults[0];
    if (!vault) return;
    const variant =
      vault.vault.variants.find((v) => v.id === savedVariant) ??
      vault.vault.variants.find((v) => v.isDefault) ??
      vault.vault.variants[0];
    get().setActive(vault.path, variant?.id ?? '');
  },

  reload: async () => {
    const root = useWorkspace.getState().root;
    if (!root) return;
    const vaults = unwrap(await commands.listVaults(root));
    set({ vaults });
  },

  setActive: (vaultPath, variantId) => {
    localStorage.setItem(LS_VAULT, vaultPath);
    localStorage.setItem(LS_VARIANT, variantId);
    set({ activeVaultPath: vaultPath, activeVariantId: variantId });
  },

  clearActive: () => {
    localStorage.setItem(LS_VAULT, '');
    localStorage.removeItem(LS_VARIANT);
    set({ activeVaultPath: null, activeVariantId: null });
  },

  setVariant: (variantId) => {
    const { activeVaultPath } = get();
    if (activeVaultPath) get().setActive(activeVaultPath, variantId);
  },

  openEditor: () => {
    useGuides.getState().maybeAutoOpen('vaults');
    set({ editorOpen: true });
  },
  closeEditor: () => set({ editorOpen: false }),

  createVault: async (name) => {
    const root = useWorkspace.getState().root;
    if (!root) return;
    const created = unwrap(await commands.createVault(root, name));
    await get().reload();
    const def = created.vault.variants.find((v) => v.isDefault) ?? created.vault.variants[0];
    get().setActive(created.path, def?.id ?? '');
  },

  deleteVault: async (path) => {
    unwrap(await commands.deleteVault(path));
    await get().reload();
    const { vaults, activeVaultPath } = get();
    if (activeVaultPath === path) {
      const next = vaults[0];
      if (next) {
        const def = next.vault.variants.find((v) => v.isDefault) ?? next.vault.variants[0];
        get().setActive(next.path, def?.id ?? '');
      } else {
        set({ activeVaultPath: null, activeVariantId: null });
      }
    }
  },

  persistVault: async (path, vault) => {
    // Optimistic local update so the editor stays responsive.
    set((s) => ({
      vaults: s.vaults.map((v) => (v.path === path ? { ...v, vault } : v)),
    }));
    const saved = unwrap(await commands.saveVault(path, vault));
    // The file follows the vault's name — adopt the settled identity (the
    // path can move; a name collision comes back wearing a visible suffix).
    if (saved.path !== path || saved.vault.name !== vault.name) {
      set((s) => ({
        vaults: s.vaults.map((v) =>
          v.path === path
            ? {
                path: saved.path,
                // Keep optimistic edits that landed mid-save; adopt the
                // settled name only if the user hasn't retyped it since.
                vault: {
                  ...v.vault,
                  name: v.vault.name === vault.name ? saved.vault.name : v.vault.name,
                },
              }
            : v,
        ),
        activeVaultPath: s.activeVaultPath === path ? saved.path : s.activeVaultPath,
      }));
      if (localStorage.getItem(LS_VAULT) === path) localStorage.setItem(LS_VAULT, saved.path);
    }
    return saved;
  },

  demoteSecretKey: async (path, vault, keyName) => {
    const saved = unwrap(await commands.demoteSecretKey(path, vault, keyName));
    // The demoted values are ordinary plaintext now; adopt the settled vault
    // and its (possibly moved) path, mirroring persistVault's rename handling.
    set((s) => ({
      vaults: s.vaults.map((v) => (v.path === path ? saved : v)),
      activeVaultPath: s.activeVaultPath === path ? saved.path : s.activeVaultPath,
    }));
    if (saved.path !== path && localStorage.getItem(LS_VAULT) === path) {
      localStorage.setItem(LS_VAULT, saved.path);
    }
    return saved;
  },
}));
