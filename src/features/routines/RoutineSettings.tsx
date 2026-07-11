import { cn } from '@/design-system/cn';
import { XIcon } from '@/design-system/icons';
import { OverlayModal } from '@/design-system/OverlayModal';
import { KeyValueEditor } from '@/features/requests/KeyValueEditor';
import { useRoutines } from '@/stores/routines';
import { type FullRoutineConfig, inputSuggestions, normalizeConfig } from './config';
import { InputsEditor } from './InputsEditor';

// Per-routine settings popup (gear icon on the sidebar row, or the routine's
// context menu). Edits apply live and land on disk via the canvas autosave.

export function RoutineSettings() {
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
          Routine settings
        </span>
        <button
          type="button"
          onClick={close}
          title="Close  esc"
          className="rounded-control p-1 text-muted hover:bg-surface-2 hover:text-fg"
        >
          <XIcon size={13} />
        </button>
      </header>

      <div className="flex flex-col gap-5 overflow-y-auto p-4">
        <Field label="Name">
          <input
            value={routine.name}
            onChange={(e) => rename(e.target.value)}
            className="w-full rounded-control border border-border bg-surface-2 px-2.5 py-1.5 text-[13px] text-fg focus-visible:border-accent"
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field
            label="Delay between requests"
            hint="Before each request after the first. 0 disables."
          >
            <MsInput
              value={config.defaultDelayMs}
              max={60_000}
              onChange={(v) => patch({ defaultDelayMs: v })}
            />
          </Field>
          <Field label="Max run duration" hint="Hard budget for a whole run. 0 = unlimited.">
            <MsInput
              value={config.maxDurationMs}
              max={3_600_000}
              onChange={(v) => patch({ maxDurationMs: v })}
            />
          </Field>
        </div>

        <Field
          label="On step failure"
          hint={
            config.continueOnError
              ? 'The run keeps going; the report still marks failures.'
              : 'The run stops at the first failed step.'
          }
        >
          <div className="flex gap-1 rounded-control border border-border bg-surface-2 p-0.5">
            {(
              [
                { value: false, label: 'Stop the run' },
                { value: true, label: 'Continue' },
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

        <Field
          label="Retry failed sends"
          hint="Network failures only — HTTP statuses are responses; branch on them with an If."
        >
          <div className="flex items-center gap-2">
            <select
              value={config.retryAttempts}
              onChange={(e) => patch({ retryAttempts: Number(e.target.value) })}
              className="rounded-control border border-border bg-surface-2 px-2 py-1.5 font-mono text-[12px] text-fg focus-visible:border-accent"
            >
              {[0, 1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n === 0 ? 'off' : `${n}×`}
                </option>
              ))}
            </select>
            {config.retryAttempts > 0 && (
              <>
                <span className="text-[11px] text-subtle">waiting</span>
                <MsInput
                  value={config.retryBackoffMs}
                  max={60_000}
                  onChange={(v) => patch({ retryBackoffMs: v })}
                />
                <span className="text-[11px] text-subtle">between attempts</span>
              </>
            )}
          </div>
        </Field>

        <Field
          label="Inputs"
          hint={
            config.inputs.length > 0
              ? `Reference as {{inputs.${config.inputs[0]?.name.trim() || 'name'}}} anywhere in the routine.`
              : 'Declared values this routine takes — reference as {{inputs.name}}.'
          }
        >
          <InputsEditor inputs={config.inputs} onChange={(inputs) => patch({ inputs })} />
        </Field>

        <Field
          label="Default headers"
          hint="Injected into every request step; a step's own header of the same name wins."
        >
          <KeyValueEditor
            items={config.defaultHeaders}
            namePlaceholder="Header"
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
