import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '@/i18n';
import { peekActiveRef } from '@/stores/refPeek';
import {
  addKeyToActiveVault,
  matchVaultKeysByValue,
  revealActiveSecret,
  suggestKeyName,
  useVaults,
} from '@/stores/vaults';
import { cn } from './cn';
import { RefPeekPopover } from './RefPeek';

/** Splits text into plain runs and whole `{{…}}` tokens. */
const REF_SPLIT = /(\{\{[^}]*\}\})/;
/** A complete reference token, capturing the trimmed name. */
const REF_EXACT = /^\{\{\s*([\w.$:@-]+)\s*\}\}$/;
/** All reference tokens in a string (⌘-click hit-testing). */
const REF_TOKENS = /\{\{\s*([\w.$:@-]+)\s*\}\}/g;

// An input that understands `{{…}}` references:
//  · typing `{{` opens a completion dropdown of vault keys (plus any extra
//    suggestions the caller provides, e.g. routine step paths);
//  · selecting text reveals a chip that extracts the selection into a vault
//    key and replaces it with the reference in place.
//
// All floating layers render through a body portal at fixed coordinates, so
// scrollable/overflow ancestors (key-value tables, tab panes) never clip them.

export function VarInput({
  value,
  onChange,
  extraSuggestions = [],
  allowExtract = true,
  extractNameHint,
  className,
  inputClassName,
  ...inputProps
}: {
  value: string;
  onChange: (value: string) => void;
  /** Completions offered besides the active vault's keys. */
  extraSuggestions?: string[];
  /** Whether the select-to-extract chip is offered. */
  allowExtract?: boolean;
  /** Seed for the extracted key's name (e.g. the row's header/field name). */
  extractNameHint?: string;
  className?: string;
  inputClassName?: string;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'className'>) {
  const t = useI18n((s) => s.t);
  const inputRef = useRef<HTMLInputElement>(null);
  const mirrorRef = useRef<HTMLDivElement>(null);
  const [completion, setCompletion] = useState<{ from: number; query: string } | null>(null);
  const [index, setIndex] = useState(0);
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [extracting, setExtracting] = useState<string | null>(null); // draft key name
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [peeking, setPeeking] = useState<string | null>(null); // ⌘-clicked ref path

  const vaultKeys = useVaults((s) => {
    const active = s.vaults.find((v) => v.path === s.activeVaultPath);
    if (!active) return '';
    const keys = active.vault.keys.map((k) => k.key);
    // Include the virtual OAuth token key (declared in `oauth`, not a keys row).
    const tokenKey = active.vault.oauth?.tokenKey;
    if (tokenKey && !keys.includes(tokenKey)) keys.push(tokenKey);
    return keys.join('\n');
  })
    .split('\n')
    .filter(Boolean);
  const pool = [...new Set([...vaultKeys, ...extraSuggestions])];
  const hasRefs = value.includes('{{');

  // A selection exactly matching one existing key's value offers a direct
  // swap ("to {{api_base}}") instead of creating a new key. Ambiguous
  // matches (several keys share the value) keep the generic flow.
  const selectionMatches = selection
    ? matchVaultKeysByValue(value.slice(selection.start, selection.end))
    : [];
  const existingKey = selectionMatches.length === 1 ? selectionMatches[0] : null;
  const matches = completion
    ? pool.filter((k) => k.toLowerCase().includes(completion.query.toLowerCase())).slice(0, 8)
    : [];

  const floatingOpen = (completion && matches.length > 0) || selection != null;
  // Anchor the portal layers to the input; re-measure while any layer shows.
  useLayoutEffect(() => {
    if (floatingOpen) setAnchor(inputRef.current?.getBoundingClientRect() ?? null);
  }, [floatingOpen]);

  /** Track an unclosed `{{` immediately before the caret. */
  const syncCompletion = (text: string, caret: number | null) => {
    if (caret == null) return setCompletion(null);
    const before = text.slice(0, caret);
    const open = before.lastIndexOf('{{');
    if (open === -1 || before.slice(open).includes('}}')) return setCompletion(null);
    const query = before.slice(open + 2);
    if (/[^\w.$:@-]/.test(query)) return setCompletion(null);
    setCompletion({ from: open + 2, query });
    setIndex(0);
  };

  const accept = (key: string) => {
    if (!completion) return;
    const caret = inputRef.current?.selectionStart ?? value.length;
    const after = value.slice(caret);
    const next = `${value.slice(0, completion.from)}${key}${after.startsWith('}}') ? '' : '}}'}${after}`;
    onChange(next);
    setCompletion(null);
    requestAnimationFrame(() => {
      const pos = completion.from + key.length + 2;
      inputRef.current?.setSelectionRange(pos, pos);
    });
  };

  const beginExtract = () => {
    if (!selection) return;
    // Prefer the row's own name (header/field) over a value-derived slug.
    const seed = extractNameHint?.trim()
      ? extractNameHint
      : value.slice(selection.start, selection.end);
    setExtracting(suggestKeyName(seed));
  };

  const confirmExtract = async () => {
    if (!selection || extracting == null) return;
    const text = value.slice(selection.start, selection.end);
    const name = await addKeyToActiveVault(extracting || suggestKeyName(text), text);
    if (name) {
      onChange(`${value.slice(0, selection.start)}{{${name}}}${value.slice(selection.end)}`);
    }
    setExtracting(null);
    setSelection(null);
  };

  // Fixed-position frames for the portal layers, clamped into the viewport.
  const dropdownStyle = anchor
    ? {
        left: Math.max(8, Math.min(anchor.left, window.innerWidth - 208)),
        top: anchor.bottom + 4,
        width: Math.max(anchor.width, 200),
      }
    : undefined;
  const chipStyle = anchor
    ? { left: anchor.right - 8, top: anchor.top - 11, transform: 'translateX(-100%)' }
    : undefined;
  const popoverStyle = anchor
    ? {
        left: Math.max(8, Math.min(anchor.right - 256, window.innerWidth - 264)),
        top:
          window.innerHeight - anchor.bottom > 130
            ? anchor.bottom + 4
            : Math.max(8, anchor.top - 118),
      }
    : undefined;

  return (
    <div className={cn('relative', className)}>
      <input
        {...inputProps}
        ref={inputRef}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          syncCompletion(e.target.value, e.target.selectionStart);
          setSelection(null);
          setPeeking(null);
        }}
        onClick={(e) => {
          inputProps.onClick?.(e);
          // ⌘-click a {{reference}} → peek what it resolves to right now.
          if (!(e.metaKey || e.ctrlKey)) return;
          const caret = e.currentTarget.selectionStart;
          if (caret == null) return;
          for (const m of value.matchAll(REF_TOKENS)) {
            const start = m.index ?? 0;
            if (caret < start || caret > start + m[0].length) continue;
            setAnchor(inputRef.current?.getBoundingClientRect() ?? null);
            setCompletion(null);
            setSelection(null);
            setPeeking(m[1]);
            break;
          }
        }}
        onSelect={(e) => {
          const t = e.currentTarget;
          const hasSelection = t.selectionStart != null && t.selectionEnd !== t.selectionStart;
          setSelection(
            hasSelection && allowExtract
              ? { start: t.selectionStart ?? 0, end: t.selectionEnd ?? 0 }
              : null,
          );
          if (!hasSelection) syncCompletion(t.value, t.selectionStart);
        }}
        onKeyDown={(e) => {
          if (completion && matches.length > 0) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setIndex(
                (i) => (i + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length,
              );
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              e.stopPropagation();
              accept(matches[index]);
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault(); // consumed — don't let it cancel a running routine
              setCompletion(null);
              return;
            }
          }
          inputProps.onKeyDown?.(e);
        }}
        onBlur={(e) => {
          // Keep state while interacting with our own popovers.
          if (e.relatedTarget instanceof HTMLElement && e.relatedTarget.closest('[data-varinput]'))
            return;
          setCompletion(null);
          if (extracting == null) setSelection(null);
        }}
        onScroll={(e) => {
          if (mirrorRef.current) mirrorRef.current.scrollLeft = e.currentTarget.scrollLeft;
        }}
        className={cn(inputClassName, hasRefs && 'text-transparent caret-fg')}
        style={hasRefs ? { caretColor: 'var(--fg)' } : undefined}
      />

      {/* Mirror layer: same metrics as the input, colors resolved references
          like Postman — glyphs render here, the input only paints caret and
          selection underneath. */}
      {hasRefs && (
        <div
          ref={mirrorRef}
          aria-hidden
          className={cn(
            inputClassName,
            'pointer-events-none absolute inset-0 overflow-hidden whitespace-pre',
          )}
          style={{ background: 'transparent', borderColor: 'transparent' }}
        >
          {value.split(REF_SPLIT).map((token, i) => {
            const name = token.match(REF_EXACT)?.[1];
            const resolved = name != null && pool.includes(name);
            return resolved ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: purely visual mirror of a split string
              <span key={i} className="rounded-[3px] bg-accent-soft text-accent">
                {token}
              </span>
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: purely visual mirror of a split string
              <span key={i}>{token}</span>
            );
          })}
        </div>
      )}

      {completion &&
        matches.length > 0 &&
        anchor &&
        createPortal(
          <div
            data-varinput
            style={dropdownStyle}
            className="fixed z-50 overflow-hidden rounded-control border border-border bg-surface py-0.5 shadow-pop"
          >
            {matches.map((key, i) => (
              <button
                key={key}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  accept(key);
                }}
                className={cn(
                  'flex w-full items-center gap-1.5 px-2 py-1 text-left font-mono text-[11.5px]',
                  i === index ? 'bg-accent-soft text-fg' : 'text-muted hover:bg-surface-2',
                )}
              >
                <span className="text-subtle">{'{{'}</span>
                <span className="min-w-0 flex-1 truncate">{key}</span>
                <span
                  className={cn(
                    'rounded-pill px-1 py-px text-[8.5px] font-semibold uppercase',
                    vaultKeys.includes(key)
                      ? 'bg-accent-soft text-accent'
                      : 'bg-surface-3 text-subtle',
                  )}
                >
                  {vaultKeys.includes(key) ? t.requests.refs.badgeVault : t.requests.refs.badgeStep}
                </span>
              </button>
            ))}
          </div>,
          document.body,
        )}

      {selection &&
        extracting == null &&
        anchor &&
        createPortal(
          <button
            type="button"
            data-varinput
            title={
              existingKey ? t.requests.refs.swapTitle(existingKey) : t.requests.refs.extractTitle
            }
            style={chipStyle}
            onMouseDown={(e) => {
              e.preventDefault();
              if (existingKey) {
                onChange(
                  `${value.slice(0, selection.start)}{{${existingKey}}}${value.slice(selection.end)}`,
                );
                setSelection(null);
              } else {
                beginExtract();
              }
            }}
            className="fixed z-50 flex items-center gap-1 rounded-pill border border-border bg-surface px-2 py-0.5 font-mono text-[10px] text-accent shadow-pop transition-colors hover:border-accent"
          >
            {existingKey ? t.requests.refs.toExisting(existingKey) : t.requests.refs.extractChip}
          </button>,
          document.body,
        )}

      {extracting != null &&
        selection &&
        anchor &&
        createPortal(
          <div
            data-varinput
            style={popoverStyle}
            className="fixed z-50 w-64 rounded-card border border-border bg-surface p-2.5 shadow-pop"
          >
            <p className="mb-1.5 truncate font-mono text-[10.5px] text-subtle">
              {value.slice(selection.start, selection.end)}
            </p>
            <div className="flex items-center gap-1.5">
              <input
                // biome-ignore lint/a11y/noAutofocus: transient popover; focus is the point
                autoFocus
                value={extracting}
                spellCheck={false}
                placeholder={t.requests.refs.keyPlaceholder}
                onChange={(e) => setExtracting(suggestKeyName(e.target.value) || '')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void confirmExtract();
                  if (e.key === 'Escape') setExtracting(null);
                }}
                className="min-w-0 flex-1 rounded-control border border-border bg-surface-2 px-2 py-1 font-mono text-[11.5px] text-fg focus-visible:border-accent"
              />
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  void confirmExtract();
                }}
                className="shrink-0 rounded-control bg-accent px-2 py-1 text-[11px] font-medium text-accent-fg hover:opacity-90"
              >
                {t.common.save}
              </button>
            </div>
            <p className="mt-1.5 text-[10px] text-subtle">
              {t.requests.refs.savedNote}{' '}
              <span className="font-mono">{`{{${extracting || '…'}}}`}</span>
            </p>
          </div>,
          document.body,
        )}

      {peeking != null && anchor && (
        <RefPeekPopover
          path={peeking}
          result={peekActiveRef(peeking)}
          anchor={anchor}
          onClose={() => setPeeking(null)}
          onReveal={revealActiveSecret}
        />
      )}
    </div>
  );
}
