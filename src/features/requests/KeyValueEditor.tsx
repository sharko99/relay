import { useRef } from 'react';
import { cn } from '@/design-system/cn';
import { CheckIcon, XIcon } from '@/design-system/icons';
import { VarInput } from '@/design-system/VarInput';
import type { KeyValue } from '@/ipc';

/**
 * Editable table of toggleable key/value rows (params, headers). A ghost row at
 * the bottom turns into a real row as soon as you type — no "add" button.
 *
 * Rows carry minted ids (not indexes) so a ghost row keeps its DOM identity —
 * and the user's focus — when its first keystroke turns it into a real row.
 */
export function KeyValueEditor({
  items,
  onChange,
  namePlaceholder = 'Key',
  valuePlaceholder = 'Value',
  extraVars,
}: {
  items: KeyValue[];
  onChange: (items: KeyValue[]) => void;
  namePlaceholder?: string;
  valuePlaceholder?: string;
  /** Extra `{{…}}` completions beyond vault keys (routine step paths, vars). */
  extraVars?: string[];
}) {
  const idsRef = useRef<string[]>([]);
  const ghostIdRef = useRef(crypto.randomUUID());
  // Mint ids for rows that appeared from outside (load, curl import, URL sync).
  while (idsRef.current.length < items.length) {
    idsRef.current.push(crypto.randomUUID());
  }
  idsRef.current.length = items.length;

  const update = (index: number, patch: Partial<KeyValue>) => {
    onChange(items.map((it, i) => (i === index ? { ...it, ...patch } : it)));
  };

  const remove = (index: number) => {
    idsRef.current.splice(index, 1);
    onChange(items.filter((_, i) => i !== index));
  };

  // The ghost becomes a real row on first input: it hands its id (and its
  // mounted inputs) to the new row, and a fresh ghost takes its place.
  const editGhost = (field: 'name' | 'value', value: string) => {
    if (!value) return;
    idsRef.current.push(ghostIdRef.current);
    ghostIdRef.current = crypto.randomUUID();
    onChange([...items, { name: '', value: '', enabled: true, [field]: value }]);
  };

  return (
    <div className="flex flex-col">
      {items.map((item, i) => (
        <Row
          key={idsRef.current[i]}
          enabled={item.enabled ?? true}
          name={item.name}
          value={item.value}
          namePlaceholder={namePlaceholder}
          valuePlaceholder={valuePlaceholder}
          extraVars={extraVars}
          onToggle={() => update(i, { enabled: !(item.enabled ?? true) })}
          onName={(v) => update(i, { name: v })}
          onValue={(v) => update(i, { value: v })}
          onRemove={() => remove(i)}
        />
      ))}
      <Row
        key={ghostIdRef.current}
        ghost
        enabled
        name=""
        value=""
        namePlaceholder={namePlaceholder}
        valuePlaceholder={valuePlaceholder}
        extraVars={extraVars}
        onName={(v) => editGhost('name', v)}
        onValue={(v) => editGhost('value', v)}
      />
    </div>
  );
}

const CELL_CLASS =
  'w-full bg-transparent px-2 py-1.5 font-mono text-[12.5px] text-fg placeholder:text-subtle focus-visible:bg-surface-2';

function Row({
  enabled,
  name,
  value,
  namePlaceholder,
  valuePlaceholder,
  extraVars,
  ghost = false,
  onToggle,
  onName,
  onValue,
  onRemove,
}: {
  enabled: boolean;
  name: string;
  value: string;
  namePlaceholder: string;
  valuePlaceholder: string;
  extraVars?: string[];
  ghost?: boolean;
  onToggle?: () => void;
  onName: (v: string) => void;
  onValue: (v: string) => void;
  onRemove?: () => void;
}) {
  return (
    <div className="group flex items-center border-b border-border/60">
      <button
        type="button"
        onClick={onToggle}
        disabled={ghost}
        className={cn(
          'flex size-4 shrink-0 items-center justify-center rounded-[4px] border',
          ghost && 'invisible',
          enabled ? 'border-accent bg-accent text-accent-fg' : 'border-border-strong',
        )}
        title={enabled ? 'Enabled' : 'Disabled'}
      >
        {enabled && <CheckIcon size={9} weight="bold" aria-hidden />}
      </button>
      <input
        value={name}
        spellCheck={false}
        placeholder={namePlaceholder}
        onChange={(e) => onName(e.target.value)}
        className={cn('min-w-0 flex-1', CELL_CLASS, !enabled && 'line-through opacity-50')}
      />
      <VarInput
        value={value}
        spellCheck={false}
        placeholder={valuePlaceholder}
        extractNameHint={name}
        extraSuggestions={extraVars}
        onChange={onValue}
        className="min-w-0 flex-1"
        inputClassName={cn(CELL_CLASS, !enabled && 'line-through opacity-50')}
      />
      <button
        type="button"
        onClick={onRemove}
        className={cn(
          'flex size-6 shrink-0 items-center justify-center text-subtle opacity-0 transition-opacity hover:text-status-server-error group-hover:opacity-100',
          ghost && 'pointer-events-none',
        )}
        title="Remove"
      >
        {!ghost && <XIcon size={11} aria-hidden />}
      </button>
    </div>
  );
}
