import { useRef } from 'react';
import { cn } from '@/design-system/cn';
import { CheckIcon, WarningCircleIcon, XIcon } from '@/design-system/icons';
import { VarInput } from '@/design-system/VarInput';
import { useI18n } from '@/i18n';
import type { KeyValue } from '@/ipc';

/**
 * Editable table of toggleable key/value rows (params, headers). A ghost row at
 * the bottom turns into a real row as soon as you type — no "add" button.
 *
 * Rows carry minted ids (not indexes) so a ghost row keeps its DOM identity —
 * and the user's focus — when its first keystroke turns it into a real row.
 *
 * `warnDuplicates` flags repeated enabled names (headers, where a duplicate is
 * usually a mistake — not query params, which legitimately repeat).
 */
export function KeyValueEditor({
  items,
  onChange,
  namePlaceholder,
  valuePlaceholder,
  extraVars,
  warnDuplicates = false,
}: {
  items: KeyValue[];
  onChange: (items: KeyValue[]) => void;
  namePlaceholder?: string;
  valuePlaceholder?: string;
  /** Extra `{{…}}` completions beyond vault keys (routine step paths, vars). */
  extraVars?: string[];
  warnDuplicates?: boolean;
}) {
  const t = useI18n((s) => s.t);
  const namePh = namePlaceholder ?? t.common.key;
  const valuePh = valuePlaceholder ?? t.common.value;
  const idsRef = useRef<string[]>([]);
  const ghostIdRef = useRef(crypto.randomUUID());
  // Mint ids for rows that appeared from outside (load, curl import, URL sync).
  while (idsRef.current.length < items.length) {
    idsRef.current.push(crypto.randomUUID());
  }
  idsRef.current.length = items.length;

  const duplicateNames = warnDuplicates ? duplicateEnabledNames(items) : new Set<string>();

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

  // Real rows plus the trailing ghost, rendered as ONE array so the ghost and
  // the row it becomes share a key namespace: carrying the ghost's id onto the
  // new real row (editGhost) then preserves its DOM node — and the caret —
  // through the first keystroke. A ghost rendered as a *sibling* of the mapped
  // array would live in a different namespace, so React remounts it on that
  // first keystroke and focus is lost.
  const rows = items.map((item, i) => (
    <Row
      key={idsRef.current[i]}
      enabled={item.enabled ?? true}
      name={item.name}
      value={item.value}
      namePlaceholder={namePh}
      valuePlaceholder={valuePh}
      extraVars={extraVars}
      duplicate={!!item.name && duplicateNames.has(item.name.toLowerCase())}
      onToggle={() => update(i, { enabled: !(item.enabled ?? true) })}
      onName={(v) => update(i, { name: v })}
      onValue={(v) => update(i, { value: v })}
      onRemove={() => remove(i)}
    />
  ));
  rows.push(
    <Row
      key={ghostIdRef.current}
      ghost
      enabled
      name=""
      value=""
      namePlaceholder={namePh}
      valuePlaceholder={valuePh}
      extraVars={extraVars}
      onName={(v) => editGhost('name', v)}
      onValue={(v) => editGhost('value', v)}
    />,
  );

  return <div className="flex flex-col">{rows}</div>;
}

/** Names shared by more than one enabled row, lower-cased. */
export function duplicateEnabledNames(items: KeyValue[]): Set<string> {
  const seen = new Set<string>();
  const dupes = new Set<string>();
  for (const item of items) {
    if (!(item.enabled ?? true) || !item.name) continue;
    const key = item.name.toLowerCase();
    if (seen.has(key)) dupes.add(key);
    seen.add(key);
  }
  return dupes;
}

// Dense cells indicate focus with a background fill, not the app's outward
// focus ring — the ring's 1px outset would bleed over the flush-adjacent
// checkbox and neighbouring cell.
const CELL_CLASS =
  'w-full bg-transparent px-2 py-1.5 font-mono text-[12.5px] text-fg placeholder:text-subtle focus-visible:bg-surface-2 focus-visible:outline-none';

function Row({
  enabled,
  name,
  value,
  namePlaceholder,
  valuePlaceholder,
  extraVars,
  ghost = false,
  duplicate = false,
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
  duplicate?: boolean;
  onToggle?: () => void;
  onName: (v: string) => void;
  onValue: (v: string) => void;
  onRemove?: () => void;
}) {
  const t = useI18n((s) => s.t);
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
        title={enabled ? t.common.enabled : t.requests.keyValue.disabled}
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
      {duplicate && (
        <span
          className="flex size-6 shrink-0 items-center justify-center text-status-redirect"
          title={t.requests.keyValue.duplicateTitle}
        >
          <WarningCircleIcon size={12} aria-hidden />
        </span>
      )}
      <button
        type="button"
        onClick={onRemove}
        className={cn(
          'flex size-6 shrink-0 items-center justify-center text-subtle opacity-0 transition-opacity hover:text-status-server-error group-hover:opacity-100',
          ghost && 'pointer-events-none',
        )}
        title={t.common.remove}
      >
        {!ghost && <XIcon size={11} aria-hidden />}
      </button>
    </div>
  );
}
