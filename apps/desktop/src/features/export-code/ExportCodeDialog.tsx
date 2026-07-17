import { open as openFolderDialog } from '@tauri-apps/plugin-dialog';
import { useEffect, useState } from 'react';
import { cn } from '@/design-system/cn';
import { OverlayModal } from '@/design-system/OverlayModal';
import { editorLabel, installedEditors } from '@/features/shell/editors';
import { commands, unwrap } from '@/ipc';
import { useConfirm } from '@/stores/confirm';
import type { ExportCodeTarget } from '@/stores/exportCode';
import { useExportCode } from '@/stores/exportCode';
import { useRoutines } from '@/stores/routines';
import { useRun } from '@/stores/run';
import { useToast } from '@/stores/toast';
import { useVaults } from '@/stores/vaults';
import type { ExportSource } from './analyze';
import { analyze } from './analyze';
import type { EmitOptions } from './emit/types';
import { typescriptEmitter } from './emit/typescript';
import { gatherRequestSource, gatherRoutineSource } from './gather';
import type { BundleIR } from './ir';

// The "Export as code" dialog: language and shape options, the run-data
// status line (soft gate), and the export action. Env files are composed
// Rust-side; the secrets opt-in is confirm-gated.

export function ExportCodeDialog() {
  const target = useExportCode((s) => s.target);
  if (!target) return null;
  return <Dialog key={`${target.kind}:${target.path}`} target={target} />;
}

function Dialog({ target }: { target: ExportCodeTarget }) {
  const closeDialog = useExportCode((s) => s.closeDialog);
  const [state, setState] = useState<{ source: ExportSource; ir: BundleIR } | null>(null);
  const [flavor, setFlavor] = useState<EmitOptions['flavor']>('ts');
  // Library is the headline mode: routines are exported to live inside an
  // existing project; the runnable shell is the demo path.
  const [mode, setMode] = useState<'library' | 'project'>('library');
  const [zeroDeps, setZeroDeps] = useState(false);
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stale = false;
    (async () => {
      try {
        const source =
          target.kind === 'routine'
            ? await gatherRoutineSource(target.path)
            : await gatherRequestSource(target.path);
        if (!stale) setState({ source, ir: analyze(source) });
      } catch (e) {
        useToast.getState().show({ message: e instanceof Error ? e.message : String(e) });
        useExportCode.getState().closeDialog();
      }
    })();
    return () => {
      stale = true;
    };
  }, [target]);

  const ir = state?.ir ?? null;
  const hasSecrets = ir?.env.some((e) => e.secret) ?? false;

  const runMissing = async () => {
    if (state?.source.kind !== 'routine') return;
    const routineId = state.source.routine.id;
    setBusy(true);
    try {
      const routines = useRoutines.getState();
      if (routines.openRoutine?.id !== routineId) {
        await routines.open(target.path);
        await useRun.getState().loadFor(routineId);
      }
      const missing = state.ir.runData.missingIds;
      closeDialog();
      await useRun.getState().runSteps(missing);
      useExportCode.getState().openDialog(target);
    } finally {
      setBusy(false);
    }
  };

  const doExport = async () => {
    if (!ir) return;
    setBusy(true);
    try {
      if (includeSecrets && hasSecrets) {
        const { vaults, activeVaultPath, activeVariantId } = useVaults.getState();
        const vault = vaults.find((v) => v.path === activeVaultPath);
        const variant = vault?.vault.variants.find((v) => v.id === activeVariantId);
        const ok = await useConfirm.getState().confirm({
          title: 'Write real secret values?',
          message: `The exported .env will hold plaintext secrets from ${vault?.vault.name ?? 'the vault'} · ${variant?.name ?? ''}.`,
          confirmLabel: 'Include secrets',
          danger: true,
        });
        if (!ok) return;
      }
      const dest = await openFolderDialog({ directory: true, multiple: false });
      if (typeof dest !== 'string') return;

      const files = typescriptEmitter.emit(ir, {
        flavor,
        zeroDeps,
        standalone: mode === 'project',
      });
      const { activeVaultPath, activeVariantId } = useVaults.getState();
      const env =
        ir.env.length > 0 && activeVaultPath && activeVariantId
          ? {
              vaultPath: activeVaultPath,
              variantId: activeVariantId,
              keys: ir.env.map((e) => ({ envName: e.envName, vaultKey: e.vaultKey })),
              includeSecretValues: includeSecrets && hasSecrets,
            }
          : null;
      const report = unwrap(await commands.exportCodeBundle(dest, `${ir.slug}-client`, files, env));
      const editors = installedEditors();
      const reveal = {
        label: 'Reveal in Finder',
        run: () => void commands.revealInFinder(report.dir),
      };
      const openIn = (id: string) => ({
        label: `Open in ${editorLabel(id)}`,
        run: () => void commands.openInEditor(id, report.dir),
      });
      const [primary, ...rest] = editors.map(openIn);
      useToast.getState().show(
        {
          message: `Exported ${report.files} files`,
          actionLabel: (primary ?? reveal).label,
          action: (primary ?? reveal).run,
          menu: primary ? [...rest, reveal] : undefined,
        },
        { durationMs: 12000 },
      );
      closeDialog();
    } catch (e) {
      useToast.getState().show({ message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <OverlayModal
      onClose={closeDialog}
      panelClassName="w-full max-w-md rounded-card border border-border bg-surface p-5 shadow-pop"
    >
      <div className="mb-1 text-sm font-semibold">Export as code</div>
      <div className="mb-4 truncate text-xs text-muted">{ir?.displayName ?? target.path}</div>

      <div className="mb-4 grid grid-cols-2 gap-2">
        <ModeCard
          title="Library"
          caption="Drop src/ into an existing project and call the exported functions."
          selected={mode === 'library'}
          onSelect={() => setMode('library')}
        />
        <ModeCard
          title="Runnable project"
          caption="Standalone folder with package.json and a main to npm start."
          selected={mode === 'project'}
          onSelect={() => setMode('project')}
        />
      </div>

      <div className="mb-4 flex items-center gap-4">
        <span className="w-24 text-xs text-muted">Language</span>
        {(['ts', 'js'] as const).map((f) => (
          <label key={f} className="flex cursor-pointer items-center gap-1.5 text-xs text-fg">
            <input
              type="radio"
              name="export-code-language"
              checked={flavor === f}
              onChange={() => setFlavor(f)}
              className="accent-[var(--accent)]"
            />
            {f === 'ts' ? 'TypeScript' : 'JavaScript'}
          </label>
        ))}
      </div>

      <div className="mb-4 flex flex-col gap-2">
        {ir !== null && ir.env.length > 0 && (
          <CheckRow
            label="Zero dependencies"
            caption="hand-rolled .env loader instead of dotenv"
            checked={zeroDeps}
            onChange={setZeroDeps}
          />
        )}
        {hasSecrets && (
          <CheckRow
            label="Include secret values in .env"
            caption="writes real values from the keychain"
            checked={includeSecrets}
            onChange={setIncludeSecrets}
          />
        )}
      </div>

      <StatusLine ir={ir} kind={target.kind} busy={busy} onRunMissing={() => void runMissing()} />

      {ir !== null && ir.warnings.length > 0 && (
        <div className="mb-3 max-h-24 overflow-y-auto rounded-control bg-surface-2 px-3 py-2">
          {ir.warnings.map((w) => (
            <div key={w} className="text-[11px] text-muted">
              {w}
            </div>
          ))}
        </div>
      )}

      <div className="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onClick={closeDialog}
          className="rounded-control border border-border px-3 py-1.5 text-xs text-muted hover:bg-surface-2 hover:text-fg"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={ir === null || busy}
          onClick={() => void doExport()}
          className="rounded-control bg-accent px-3 py-1.5 text-xs font-medium text-accent-fg hover:opacity-90 disabled:opacity-50"
        >
          Choose folder…
        </button>
      </div>
    </OverlayModal>
  );
}

function ModeCard({
  title,
  caption,
  selected,
  onSelect,
}: {
  title: string;
  caption: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        'flex flex-col gap-1 rounded-card border px-3 py-2.5 text-left transition',
        selected
          ? 'border-accent bg-accent-soft'
          : 'border-border hover:border-border hover:bg-surface-2',
      )}
    >
      <span className={cn('text-xs font-medium', selected ? 'text-accent' : 'text-fg')}>
        {title}
      </span>
      <span className="text-[11px] leading-snug text-subtle">{caption}</span>
    </button>
  );
}

function CheckRow({
  label,
  caption,
  checked,
  onChange,
}: {
  label: string;
  caption: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 accent-[var(--accent)]"
      />
      <span className="flex flex-col">
        <span className="text-xs text-fg">{label}</span>
        <span className="text-[11px] text-subtle">{caption}</span>
      </span>
    </label>
  );
}

function StatusLine({
  ir,
  kind,
  busy,
  onRunMissing,
}: {
  ir: BundleIR | null;
  kind: 'routine' | 'request';
  busy: boolean;
  onRunMissing: () => void;
}) {
  if (ir === null) {
    return <div className="mb-3 text-xs text-subtle">Analyzing…</div>;
  }
  if (ir.runData.state === 'complete') {
    return (
      <div className="mb-3 flex items-center gap-1.5 text-xs text-muted">
        <span className="size-1.5 rounded-full bg-status-success" />
        Types inferred from run data
      </div>
    );
  }
  const count = ir.runData.missing.length;
  return (
    <div className="mb-3 rounded-control bg-surface-2 px-3 py-2">
      <div className="flex items-center gap-1.5 text-xs text-fg">
        <span className="size-1.5 rounded-full bg-status-redirect" />
        {count} step{count === 1 ? '' : 's'} without run data export as unknown
      </div>
      <div className="mt-0.5 truncate text-[11px] text-subtle">{ir.runData.missing.join(', ')}</div>
      {kind === 'routine' && ir.runData.missingIds.length > 0 && (
        <button
          type="button"
          disabled={busy}
          onClick={onRunMissing}
          className="mt-1.5 rounded-control border border-border px-2 py-1 text-[11px] text-muted hover:bg-surface hover:text-fg disabled:opacity-50"
        >
          Run missing steps
        </button>
      )}
      {kind === 'request' && (
        <div className="mt-0.5 text-[11px] text-subtle">Send the request once to infer types.</div>
      )}
    </div>
  );
}
