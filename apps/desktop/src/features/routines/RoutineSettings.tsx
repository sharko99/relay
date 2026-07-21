import { cn } from '@/design-system/cn';
import { XIcon } from '@/design-system/icons';
import { OverlayModal } from '@/design-system/OverlayModal';
import { KeyValueEditor } from '@/features/requests/KeyValueEditor';
import { useI18n } from '@/i18n';
import { useRoutines } from '@/stores/routines';
import { type FullRoutineConfig, inputSuggestions, normalizeConfig } from './config';
import { InputsEditor } from './InputsEditor';

// Per-routine settings popup (gear icon on the sidebar row, or the routine's
// context menu). Edits apply live and land on disk via the canvas autosave.

export function RoutineSettings() {
  const t = useI18n((s) => s.t);
  const routine = useRoutines((s) => s.openRoutine);
  const rename = useRoutines((s) => s.rename);
  const setConfig = useRoutines((s) => s.setConfig);
  const close = useRoutines((s) => s.closeSettings);

  if (!routine) return null;
  const config = normalizeConfig(routine.config);
  const patch = (p: Partial<FullRoutineConfig>) => setConfig({ ...config, ...p });

  return (
    <OverlayModal
      onClose={close}
      panelClassName="flex max-h-full w-[460px] flex-col overflow-hidden rounded-card border border-border bg-surface shadow-pop"
    >
      <header className="flex shrink-0 items-center justify-between border-b border-border px-4 py-2.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-subtle">
          {t.routines.settings.title}
        </span>
        <button
          type="button"
          onClick={close}
          title={t.routines.closeEsc}
          className="rounded-control p-1 text-muted hover:bg-surface-2 hover:text-fg"
        >
          <XIcon size={13} />
        </button>
      </header>

      <div className="flex flex-col gap-5 overflow-y-auto p-4">
        <Field label={t.common.name}>
          <input
            value={routine.name}
            onChange={(e) => rename(e.target.value)}
            className="w-full rounded-control border border-border bg-surface-2 px-2.5 py-1.5 text-[13px] text-fg focus-visible:border-accent"
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label={t.routines.settings.delayBetween} hint={t.routines.settings.delayHint}>
            <MsInput
              value={config.defaultDelayMs}
              max={60_000}
              onChange={(v) => patch({ defaultDelayMs: v })}
            />
          </Field>
          <Field label={t.routines.settings.maxDuration} hint={t.routines.settings.maxDurationHint}>
            <MsInput
              value={config.maxDurationMs}
              max={3_600_000}
              onChange={(v) => patch({ maxDurationMs: v })}
            />
          </Field>
        </div>

        <Field
          label={t.routines.settings.onFailure}
          hint={
            config.continueOnError ? t.routines.settings.continueHint : t.routines.settings.stopHint
          }
        >
          <div className="flex gap-1 rounded-control border border-border bg-surface-2 p-0.5">
            {(
              [
                { value: false, label: t.routines.settings.stopRun },
                { value: true, label: t.routines.settings.continue },
              ] as const
            ).map((opt) => (
              <button
                key={opt.label}
                type="button"
                onClick={() => patch({ continueOnError: opt.value })}
                className={cn(
                  'flex-1 rounded-[5px] px-2 py-1 text-[11.5px] transition-colors',
                  config.continueOnError === opt.value
                    ? 'bg-surface font-medium text-fg shadow-pane'
                    : 'text-muted hover:text-fg',
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </Field>

        <Field label={t.routines.settings.retry} hint={t.routines.settings.retryHint}>
          <div className="flex items-center gap-2">
            <select
              value={config.retryAttempts}
              onChange={(e) => patch({ retryAttempts: Number(e.target.value) })}
              className="rounded-control border border-border bg-surface-2 px-2 py-1.5 font-mono text-[12px] text-fg focus-visible:border-accent"
            >
              {[0, 1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n === 0 ? t.routines.settings.retryOff : `${n}×`}
                </option>
              ))}
            </select>
            {config.retryAttempts > 0 && (
              <>
                <span className="text-[11px] text-subtle">{t.routines.settings.waiting}</span>
                <MsInput
                  value={config.retryBackoffMs}
                  max={60_000}
                  onChange={(v) => patch({ retryBackoffMs: v })}
                />
                <span className="text-[11px] text-subtle">
                  {t.routines.settings.betweenAttempts}
                </span>
              </>
            )}
          </div>
        </Field>

        <Field
          label={t.routines.inputs.title}
          hint={
            config.inputs.length > 0
              ? t.routines.settings.inputsHint(config.inputs[0]?.name.trim() || 'name')
              : t.routines.inputs.description
          }
        >
          <InputsEditor inputs={config.inputs} onChange={(inputs) => patch({ inputs })} />
        </Field>

        <Field
          label={t.routines.settings.defaultHeaders}
          hint={t.routines.settings.defaultHeadersHint}
        >
          <KeyValueEditor
            items={config.defaultHeaders}
            namePlaceholder={t.routines.settings.headerPlaceholder}
            extraVars={inputSuggestions(config)}
            onChange={(defaultHeaders) => patch({ defaultHeaders })}
          />
        </Field>
      </div>
    </OverlayModal>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <span className="mb-1 block text-[11px] font-medium text-subtle">{label}</span>
      {children}
      {hint && <p className="mt-1.5 text-[10.5px] leading-relaxed text-subtle">{hint}</p>}
    </div>
  );
}

function MsInput({
  value,
  max,
  onChange,
}: {
  value: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <input
        type="number"
        min={0}
        max={max}
        value={value}
        onChange={(e) => onChange(Math.max(0, Math.min(max, Number(e.target.value) || 0)))}
        className="w-24 rounded-control border border-border bg-surface-2 px-2.5 py-1.5 font-mono text-[12.5px] text-fg focus-visible:border-accent"
      />
      <span className="font-mono text-[11px] text-subtle">ms</span>
    </div>
  );
}
