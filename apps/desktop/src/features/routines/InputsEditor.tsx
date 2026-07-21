import { XIcon } from '@/design-system/icons';
import { useI18n } from '@/i18n';
import type { RoutineInput } from '@/ipc';

/** The declared-inputs editor: a list of `{name, default}` rows with add/remove.
 *  Shared by the routine settings modal and the canvas inputs node, so both
 *  edit the same `config.inputs`. */
export function InputsEditor({
  inputs,
  onChange,
}: {
  inputs: RoutineInput[];
  onChange: (inputs: RoutineInput[]) => void;
}) {
  const t = useI18n((s) => s.t);
  return (
    <div className="flex flex-col gap-1.5">
      {inputs.map((input, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional and fully controlled
        <div key={i} className="flex items-center gap-1">
          <input
            value={input.name}
            spellCheck={false}
            placeholder={t.routines.inputs.namePlaceholder}
            onChange={(e) =>
              onChange(inputs.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))
            }
            className="w-32 shrink-0 rounded-control border border-border bg-surface-2 px-2 py-1 font-mono text-[11.5px] text-fg placeholder:text-subtle focus-visible:border-accent"
          />
          <input
            value={input.default ?? ''}
            spellCheck={false}
            placeholder={t.routines.inputs.defaultPlaceholder}
            onChange={(e) =>
              onChange(inputs.map((x, j) => (j === i ? { ...x, default: e.target.value } : x)))
            }
            className="min-w-0 flex-1 rounded-control border border-border bg-surface-2 px-2 py-1 font-mono text-[11.5px] text-fg placeholder:text-subtle focus-visible:border-accent"
          />
          <button
            type="button"
            title={t.routines.inputs.remove}
            onClick={() => onChange(inputs.filter((_, j) => j !== i))}
            className="shrink-0 rounded-control p-1 text-subtle hover:text-status-server-error"
          >
            <XIcon size={11} />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => onChange([...inputs, { name: '', default: '' }])}
        className="self-start text-[11px] text-muted hover:text-fg"
      >
        {t.routines.inputs.add}
      </button>
    </div>
  );
}
