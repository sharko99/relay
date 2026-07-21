import { useEffect, useRef, useState } from 'react';
import { cn } from '@/design-system/cn';
import { LockOpenIcon, LockSimpleIcon, XIcon } from '@/design-system/icons';
import { OverlayModal } from '@/design-system/OverlayModal';
import { useI18n } from '@/i18n';
import type { Cell, CellKind, Variant, Vault, VaultKey } from '@/ipc';
import { commands } from '@/ipc';
import { confirmDialog } from '@/stores/confirm';
import { useVaults } from '@/stores/vaults';
import { applyEnvText, toEnvText } from './envText';
import { OauthView } from './OauthView';

function uid() {
  return crypto.randomUUID();
}

export function VaultEditor() {
  const t = useI18n((s) => s.t);
  const vaults = useVaults((s) => s.vaults);
  const activeVaultPath = useVaults((s) => s.activeVaultPath);
  const closeEditor = useVaults((s) => s.closeEditor);
  const persistVault = useVaults((s) => s.persistVault);
  const demoteSecretKey = useVaults((s) => s.demoteSecretKey);
  const createVault = useVaults((s) => s.createVault);
  const deleteVault = useVaults((s) => s.deleteVault);

  const [editingPath, setEditingPath] = useState<string | null>(
    activeVaultPath ?? vaults[0]?.path ?? null,
  );
  const [vault, setVault] = useState<Vault | null>(null);
  /** Same data, two presentations: the matrix or a per-variant .env textarea. */
  const [mode, setMode] = useState<'table' | 'env' | 'oauth'>('table');
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Saves are chained and follow the file: renaming a vault moves it on
  // disk, so a queued save must target the settled path, not the one
  // captured while the user was still typing.
  const savePath = useRef(editingPath);
  const saveChain = useRef<Promise<unknown>>(Promise.resolve());
  const followingRename = useRef(false);

  // Load the working copy when the selected vault changes — unless the
  // change is us following our own rename, where the local copy is already
  // fresher than the store's.
  useEffect(() => {
    savePath.current = editingPath;
    if (followingRename.current) {
      followingRename.current = false;
      return;
    }
    const vf = useVaults.getState().vaults.find((v) => v.path === editingPath);
    setVault(vf ? structuredClone(vf.vault) : null);
  }, [editingPath]);

  const update = (next: Vault) => {
    setVault(next);
    if (!editingPath) return;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveChain.current = saveChain.current
        .then(async () => {
          const target = savePath.current;
          if (!target) return;
          const settled = await persistVault(target, next);
          if (settled.path !== target) {
            savePath.current = settled.path;
            followingRename.current = true;
            setEditingPath(settled.path);
          }
          // A name collision comes back suffixed — show it, unless the user
          // has retyped the name since this save left.
          if (settled.vault.name !== next.name) {
            setVault((cur) =>
              cur && cur.name === next.name ? { ...cur, name: settled.vault.name } : cur,
            );
          }
          // A failed save must not break the chain for the ones behind it.
        })
        .catch(() => {});
    }, 300);
  };

  // Turn a secret key back into a plaintext one: its keychain values are
  // written into the vault file. Gated behind a warning — this crosses secrets
  // onto disk — and run Rust-side, so the values move keychain → disk without
  // ever surfacing in the frontend as live secrets.
  const demoteKey = async (keyName: string) => {
    if (!editingPath || !vault) return;
    const ok = await confirmDialog({
      title: t.vaults.secrets.demoteTitle(keyName),
      message: t.vaults.secrets.demoteMessage,
      confirmLabel: t.vaults.secrets.demoteConfirm,
      danger: true,
    });
    if (!ok) return;
    // The confirm modal blocked edits, so `vault` is still the latest copy. A
    // pending debounced save would carry the pre-demote (secret) cells — cancel
    // it; `working` holds those edits and the demote persists them.
    const working = vault;
    clearTimeout(saveTimer.current);
    saveChain.current = saveChain.current
      .then(async () => {
        const target = savePath.current;
        if (!target) return;
        const settled = await demoteSecretKey(target, working, keyName);
        if (settled.path !== target) {
          savePath.current = settled.path;
          followingRename.current = true;
          setEditingPath(settled.path);
        }
        setVault(settled.vault);
      })
      .catch(() => {});
  };

  return (
    <OverlayModal
      onClose={closeEditor}
      backdrop="dim"
      panelClassName="flex h-full max-h-[680px] w-full max-w-5xl overflow-hidden rounded-card border border-border bg-surface shadow-pop"
    >
      {/* Vault list */}
      <div className="flex w-52 shrink-0 flex-col border-r border-border bg-surface-2">
        <div className="flex items-center justify-between px-3 py-3">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-subtle">
            {t.vaults.editor.heading}
          </span>
          <button
            type="button"
            onClick={() => void createVault('Vault')}
            className="flex size-5 items-center justify-center rounded-control text-muted hover:bg-surface-3 hover:text-fg"
            title={t.vaults.editor.newVault}
          >
            <span className="text-base leading-none">+</span>
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-1.5">
          {vaults.map((vf) => (
            <button
              key={vf.path}
              type="button"
              onClick={() => setEditingPath(vf.path)}
              className={cn(
                'flex w-full items-center justify-between rounded-control px-2 py-1.5 text-left text-[13px]',
                vf.path === editingPath
                  ? 'bg-surface text-fg shadow-pane'
                  : 'text-muted hover:text-fg',
              )}
            >
              <span className="truncate">{vf.vault.name}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Matrix */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          {vault ? (
            <input
              value={vault.name}
              onChange={(e) => update({ ...vault, name: e.target.value })}
              className="rounded-control bg-transparent px-1 py-0.5 text-sm font-semibold text-fg hover:bg-surface-2 focus-visible:bg-surface-2"
            />
          ) : (
            <span className="text-sm text-subtle">{t.vaults.editor.noVaultSelected}</span>
          )}
          <div className="flex items-center gap-2">
            {vault && (
              <div className="flex rounded-control border border-border p-0.5">
                {(['table', 'env', 'oauth'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMode(m)}
                    className={cn(
                      'rounded-[5px] px-2 py-0.5 text-[11px] transition-colors',
                      mode === m ? 'bg-surface-2 text-fg' : 'text-muted hover:text-fg',
                    )}
                  >
                    {m === 'table'
                      ? t.vaults.editor.modeTable
                      : m === 'env'
                        ? t.vaults.editor.modeEnv
                        : t.vaults.editor.modeOauth}
                  </button>
                ))}
              </div>
            )}
            {vault && editingPath && (
              <button
                type="button"
                onClick={async () => {
                  // Vaults stay permanent (their keychain secrets are purged) —
                  // so this always confirms before deleting.
                  const ok = await confirmDialog({
                    title: t.vaults.editor.deleteVaultTitle(vault.name),
                    message: t.vaults.editor.deleteVaultMessage,
                    confirmLabel: t.common.delete,
                    danger: true,
                  });
                  if (ok) void deleteVault(editingPath);
                }}
                className="rounded-control px-2 py-1 text-xs text-muted hover:bg-surface-2 hover:text-status-server-error"
              >
                {t.vaults.editor.deleteVault}
              </button>
            )}
            <button
              type="button"
              onClick={closeEditor}
              className="flex size-7 items-center justify-center rounded-control text-muted hover:bg-surface-2 hover:text-fg"
            >
              ✕
            </button>
          </div>
        </div>

        {vault &&
          (mode === 'env' ? (
            <EnvView key={vault.id} vault={vault} onChange={update} />
          ) : mode === 'oauth' && editingPath ? (
            <OauthView key={vault.id} vaultPath={editingPath} vault={vault} onChange={update} />
          ) : (
            <Matrix vaultId={vault.id} vault={vault} onChange={update} onDemote={demoteKey} />
          ))}
      </div>
    </OverlayModal>
  );
}

/** Developer mode: one variant's values as an editable .env. The text is the
 *  source of truth while typing; it derives from the vault only on mount and
 *  on variant switch, so incomplete lines survive the keystroke round-trip. */
function EnvView({ vault, onChange }: { vault: Vault; onChange: (vault: Vault) => void }) {
  const t = useI18n((s) => s.t);
  const [variantId, setVariantId] = useState(
    () => (vault.variants.find((v) => v.isDefault) ?? vault.variants[0])?.id ?? '',
  );
  const [text, setText] = useState(() => toEnvText(vault, variantId));

  const switchVariant = (id: string) => {
    setVariantId(id);
    setText(toEnvText(vault, id));
  };

  const secrets = vault.keys.filter((k) => k.secret).length;
  const inherited = vault.keys.filter(
    (k) => !k.secret && k.cells.find((c) => c.variant === variantId)?.kind.type === 'inherit',
  ).length;
  const hidden = [
    secrets > 0 && t.vaults.editor.secretCount(secrets),
    inherited > 0 && t.vaults.editor.inheritedCount(inherited),
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 border-b border-border px-3 py-2">
        {vault.variants.map((v) => (
          <button
            key={v.id}
            type="button"
            onClick={() => switchVariant(v.id)}
            className={cn(
              'rounded-control px-2 py-1 text-xs transition-colors',
              v.id === variantId ? 'bg-surface-2 font-medium text-fg' : 'text-muted hover:text-fg',
            )}
          >
            {v.name}
          </button>
        ))}
        {hidden && (
          <span className="ml-auto text-[11px] text-subtle">{t.vaults.editor.hidden(hidden)}</span>
        )}
      </div>
      <textarea
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onChange(applyEnvText(vault, variantId, e.target.value));
        }}
        spellCheck={false}
        placeholder={t.vaults.editor.envPlaceholder}
        className="min-h-0 flex-1 resize-none bg-transparent p-3 font-mono text-[12px] leading-relaxed text-fg outline-none placeholder:text-subtle"
      />
    </div>
  );
}

function Matrix({
  vaultId,
  vault,
  onChange,
  onDemote,
}: {
  vaultId: string;
  vault: Vault;
  onChange: (vault: Vault) => void;
  /** Turn a secret key back to plaintext (dialog-gated, values written to disk). */
  onDemote: (keyName: string) => void;
}) {
  const t = useI18n((s) => s.t);
  const setVariant = (id: string, patch: Partial<Variant>) =>
    onChange({
      ...vault,
      variants: vault.variants.map((v) => (v.id === id ? { ...v, ...patch } : v)),
    });

  const markDefault = (id: string) =>
    onChange({
      ...vault,
      variants: vault.variants.map((v) => ({ ...v, isDefault: v.id === id })),
    });

  const addVariant = () =>
    onChange({
      ...vault,
      variants: [...vault.variants, { id: uid(), name: 'New', isDefault: false }],
    });

  const deleteVariant = (id: string) => {
    for (const k of vault.keys.filter((k) => k.secret)) {
      void commands.deleteSecret(vaultId, k.key, id);
    }
    onChange({
      ...vault,
      variants: vault.variants.filter((v) => v.id !== id),
      keys: vault.keys.map((k) => ({ ...k, cells: k.cells.filter((c) => c.variant !== id) })),
    });
  };

  const setKey = (index: number, patch: Partial<VaultKey>) =>
    onChange({ ...vault, keys: vault.keys.map((k, i) => (i === index ? { ...k, ...patch } : k)) });

  const toggleSecret = (index: number) => {
    const key = vault.keys[index];
    if (key.secret) {
      // secret → plaintext writes the stored values to disk: dialog-gated and
      // resolved Rust-side (it needs the keychain), so it goes through onDemote.
      onDemote(key.key);
      return;
    }
    // plaintext → secret: existing plaintext values aren't carried into the
    // keychain, so drop the value cells.
    setKey(index, { secret: true, cells: key.cells.filter((c) => c.kind.type !== 'value') });
  };

  const addKey = () =>
    onChange({ ...vault, keys: [...vault.keys, { key: 'newKey', secret: false, cells: [] }] });

  const deleteKey = (index: number) => {
    const key = vault.keys[index];
    if (key.secret) {
      for (const v of vault.variants) void commands.deleteSecret(vaultId, key.key, v.id);
    }
    onChange({ ...vault, keys: vault.keys.filter((_, i) => i !== index) });
  };

  const setCell = (keyIndex: number, variantId: string, kind: CellKind | null) => {
    const key = vault.keys[keyIndex];
    const cells = key.cells.filter((c) => c.variant !== variantId);
    if (kind) cells.push({ variant: variantId, kind });
    setKey(keyIndex, { cells });
  };

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <table className="w-full border-collapse text-[12.5px]">
        <thead className="sticky top-0 z-10 bg-surface">
          <tr className="border-b border-border">
            <th className="w-44 px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wider text-subtle">
              {t.common.key}
            </th>
            {vault.variants.map((variant) => (
              <th key={variant.id} className="min-w-44 px-2 py-2 text-left">
                <div className="flex items-center gap-1">
                  <input
                    value={variant.name}
                    onChange={(e) => setVariant(variant.id, { name: e.target.value })}
                    className="min-w-0 flex-1 rounded-[5px] bg-transparent px-1 py-0.5 text-xs font-medium text-fg hover:bg-surface-2 focus-visible:bg-surface-2"
                  />
                  <button
                    type="button"
                    title={
                      variant.isDefault
                        ? t.vaults.editor.defaultVariant
                        : t.vaults.editor.markDefault
                    }
                    onClick={() => markDefault(variant.id)}
                    className={cn(
                      'text-xs',
                      variant.isDefault ? 'text-accent' : 'text-subtle hover:text-muted',
                    )}
                  >
                    {variant.isDefault ? '★' : '☆'}
                  </button>
                  {vault.variants.length > 1 && (
                    <button
                      type="button"
                      onClick={() => deleteVariant(variant.id)}
                      className="text-subtle hover:text-status-server-error"
                      title={t.vaults.editor.deleteVariant}
                    >
                      <XIcon size={11} aria-hidden />
                    </button>
                  )}
                </div>
              </th>
            ))}
            <th className="w-10 px-2">
              <button
                type="button"
                onClick={addVariant}
                className="text-muted hover:text-fg"
                title={t.vaults.editor.addVariant}
              >
                +
              </button>
            </th>
          </tr>
        </thead>
        <tbody>
          {vault.keys.map((key, ki) => (
            <tr key={ki} className="group border-b border-border/60">
              <td className="px-3 py-1.5">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => toggleSecret(ki)}
                    title={key.secret ? t.vaults.editor.makePlaintext : t.vaults.editor.makeSecret}
                    className={cn(
                      'flex size-5 shrink-0 items-center justify-center rounded-control hover:bg-surface-2',
                      key.secret ? 'text-accent' : 'text-subtle hover:text-muted',
                    )}
                  >
                    {key.secret ? (
                      <LockSimpleIcon size={13} aria-hidden />
                    ) : (
                      <LockOpenIcon size={13} aria-hidden />
                    )}
                  </button>
                  <input
                    value={key.key}
                    spellCheck={false}
                    onChange={(e) => setKey(ki, { key: e.target.value })}
                    className="min-w-0 flex-1 rounded-[5px] bg-transparent px-1 py-0.5 font-mono text-fg hover:bg-surface-2 focus-visible:bg-surface-2"
                  />
                </div>
              </td>
              {vault.variants.map((variant) => (
                <td key={variant.id} className="px-2 py-1.5 align-top">
                  <CellEditor
                    vaultId={vaultId}
                    keyName={key.key}
                    secret={key.secret}
                    variant={variant}
                    variants={vault.variants}
                    cell={key.cells.find((c) => c.variant === variant.id)}
                    onChange={(kind) => setCell(ki, variant.id, kind)}
                  />
                </td>
              ))}
              <td className="px-2 text-center">
                <button
                  type="button"
                  onClick={() => deleteKey(ki)}
                  className="text-subtle opacity-0 transition-opacity hover:text-status-server-error group-hover:opacity-100"
                  title={t.vaults.editor.deleteKey}
                >
                  <XIcon size={11} aria-hidden />
                </button>
              </td>
            </tr>
          ))}
          <tr>
            <td className="px-3 py-2">
              <button type="button" onClick={addKey} className="text-xs text-muted hover:text-fg">
                {`+ ${t.vaults.editor.addKey}`}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function CellEditor({
  vaultId,
  keyName,
  secret,
  variant,
  variants,
  cell,
  onChange,
}: {
  vaultId: string;
  keyName: string;
  secret: boolean;
  variant: Variant;
  variants: Variant[];
  cell: Cell | undefined;
  onChange: (kind: CellKind | null) => void;
}) {
  const t = useI18n((s) => s.t);
  const [menuOpen, setMenuOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  const others = variants.filter((v) => v.id !== variant.id);
  const inheritName =
    cell?.kind.type === 'inherit'
      ? variants.find((v) => v.id === (cell.kind as { from: string }).from)?.name
      : null;

  return (
    <div ref={ref} className="relative flex items-center gap-1">
      {cell?.kind.type === 'inherit' ? (
        <span className="flex-1 truncate rounded-[5px] bg-accent-soft px-2 py-1 text-[11px] text-accent">
          = {inheritName ?? t.vaults.editor.unknownVariant}
        </span>
      ) : secret ? (
        <input
          type="password"
          placeholder={cell?.kind.type === 'secret' ? '••••••' : t.vaults.secrets.secretPlaceholder}
          onBlur={(e) => {
            const v = e.target.value;
            if (!v) return;
            void commands.setSecret(vaultId, keyName, variant.id, v);
            onChange({ type: 'secret' });
            e.target.value = '';
          }}
          className="min-w-0 flex-1 rounded-[5px] border border-border bg-surface-2 px-2 py-1 font-mono text-[11.5px] text-fg placeholder:text-subtle focus-visible:border-accent"
        />
      ) : (
        <input
          value={cell?.kind.type === 'value' ? cell.kind.value : ''}
          spellCheck={false}
          placeholder={
            variant.isDefault
              ? t.vaults.editor.valuePlaceholder
              : t.vaults.editor.defaultPlaceholder
          }
          onChange={(e) =>
            onChange(e.target.value ? { type: 'value', value: e.target.value } : null)
          }
          className="min-w-0 flex-1 rounded-[5px] border border-transparent bg-surface-2 px-2 py-1 font-mono text-[11.5px] text-fg placeholder:text-subtle hover:border-border focus-visible:border-accent"
        />
      )}

      <button
        type="button"
        onClick={() => setMenuOpen((o) => !o)}
        className="shrink-0 px-0.5 text-subtle hover:text-fg"
        title={t.vaults.editor.cellOptions}
      >
        ⋯
      </button>

      {menuOpen && (
        <div className="absolute right-0 top-full z-20 mt-1 w-40 overflow-hidden rounded-card border border-border bg-surface py-1 shadow-pop">
          {others.length > 0 && (
            <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-subtle">
              {t.vaults.editor.inheritFrom}
            </div>
          )}
          {others.map((v) => (
            <button
              key={v.id}
              type="button"
              onClick={() => {
                onChange({ type: 'inherit', from: v.id });
                setMenuOpen(false);
              }}
              className="block w-full px-3 py-1 text-left text-xs text-fg hover:bg-surface-2"
            >
              {v.name}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              if (secret && cell?.kind.type === 'secret') {
                void commands.deleteSecret(vaultId, keyName, variant.id);
              }
              onChange(null);
              setMenuOpen(false);
            }}
            className="mt-1 block w-full border-t border-border px-3 py-1 text-left text-xs text-muted hover:bg-surface-2"
          >
            {t.vaults.editor.clearCell}
          </button>
        </div>
      )}
    </div>
  );
}
