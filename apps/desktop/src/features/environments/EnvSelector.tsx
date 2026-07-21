import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/design-system/cn';
import { CaretDownIcon, CheckIcon, LockSimpleIcon, VaultIcon } from '@/design-system/icons';
import { useConsumeEscape } from '@/design-system/useConsumeEscape';
import { useI18n } from '@/i18n';
import { useVaults } from '@/stores/vaults';

// The environment menu follows the app's one menu idiom (see ContextMenu):
// full-width rows, a check on the active item, section labels per vault.
// Keyboard: arrows move, Enter selects, Escape closes (consumed).

/** An actionable menu row, in display order. */
type Option =
  | { kind: 'none' }
  | { kind: 'variant'; vaultPath: string; variantId: string }
  | { kind: 'manage' };

export function EnvSelector() {
  const t = useI18n((s) => s.t);
  const vaults = useVaults((s) => s.vaults);
  const activeVaultPath = useVaults((s) => s.activeVaultPath);
  const activeVariantId = useVaults((s) => s.activeVariantId);

  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  const activeVault = vaults.find((v) => v.path === activeVaultPath);
  const activeVariant = activeVault?.vault.variants.find((v) => v.id === activeVariantId);
  const label =
    activeVault && activeVariant ? `${activeVault.vault.name} · ${activeVariant.name}` : null;

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 rounded-control border border-border bg-surface-2 px-2.5 py-1 text-xs text-fg transition-colors hover:border-border-strong"
      >
        <VaultIcon size={11} aria-hidden className="shrink-0 text-subtle" />
        <span className={cn('max-w-44 truncate', label == null && 'text-muted')}>
          {label ?? t.vaults.selector.noEnvironment}
        </span>
        <span className="text-subtle">
          <CaretDownIcon size={9} aria-hidden />
        </span>
      </button>

      {open && <EnvMenu onClose={() => setOpen(false)} />}
    </div>
  );
}

function EnvMenu({ onClose }: { onClose: () => void }) {
  const t = useI18n((s) => s.t);
  const vaults = useVaults((s) => s.vaults);
  const activeVaultPath = useVaults((s) => s.activeVaultPath);
  const activeVariantId = useVaults((s) => s.activeVariantId);

  useConsumeEscape(onClose);

  const options = useMemo<Option[]>(
    () => [
      { kind: 'none' },
      ...vaults.flatMap((vf) =>
        vf.vault.variants.map<Option>((v) => ({
          kind: 'variant',
          vaultPath: vf.path,
          variantId: v.id,
        })),
      ),
      { kind: 'manage' },
    ],
    [vaults],
  );

  const isActive = (o: Option) =>
    o.kind === 'variant'
      ? o.vaultPath === activeVaultPath && o.variantId === activeVariantId
      : o.kind === 'none' && activeVaultPath == null;

  // One highlight, driven by both hover and arrow keys; opens on the current
  // selection.
  const [cursor, setCursor] = useState(() => Math.max(0, options.findIndex(isActive)));

  const run = useCallback(
    (o: Option) => {
      const s = useVaults.getState();
      if (o.kind === 'none') s.clearActive();
      else if (o.kind === 'variant') s.setActive(o.vaultPath, o.variantId);
      else s.openEditor();
      onClose();
    },
    [onClose],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        setCursor((c) => Math.min(options.length - 1, Math.max(0, c + delta)));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        // Read the cursor through the updater so the handler needs no dep on it.
        setCursor((c) => {
          const option = options[c];
          if (option) run(option);
          return c;
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [options, run]);

  // Row index within the flattened options; the render order below must match
  // the order `options` is built in.
  let index = 0;
  const row = (option: Option, label: string, right?: ReactNode, icon?: ReactNode) => {
    const i = index++;
    return (
      <button
        key={i}
        type="button"
        onClick={() => run(option)}
        onMouseEnter={() => setCursor(i)}
        className={cn(
          'flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-fg',
          i === cursor && 'bg-surface-2',
        )}
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {right}
      </button>
    );
  };

  const check = <CheckIcon size={12} aria-hidden className="shrink-0 text-accent" />;

  return (
    <div className="absolute right-0 top-full z-30 mt-1.5 flex max-h-[70vh] w-60 flex-col overflow-y-auto rounded-card border border-border bg-surface py-1 shadow-pop">
      {row(
        { kind: 'none' },
        t.vaults.selector.noEnvironment,
        activeVaultPath == null ? check : undefined,
      )}

      {vaults.map((vf) => (
        <div key={vf.path} className="flex flex-col">
          <div className="mx-3 my-1 border-t border-border" />
          <div className="truncate px-3 pb-0.5 pt-1 text-[11px] font-medium text-subtle">
            {vf.vault.name}
          </div>
          {vf.vault.variants.map((variant) =>
            row(
              { kind: 'variant', vaultPath: vf.path, variantId: variant.id },
              variant.name,
              vf.path === activeVaultPath && variant.id === activeVariantId ? (
                check
              ) : variant.isDefault ? (
                <span className="shrink-0 text-[10px] text-subtle">
                  {t.vaults.selector.defaultBadge}
                </span>
              ) : undefined,
            ),
          )}
        </div>
      ))}

      <div className="mx-3 my-1 border-t border-border" />
      {row(
        { kind: 'manage' },
        t.vaults.selector.manageVaults,
        undefined,
        <LockSimpleIcon size={11} aria-hidden className="shrink-0 text-subtle" />,
      )}
    </div>
  );
}
