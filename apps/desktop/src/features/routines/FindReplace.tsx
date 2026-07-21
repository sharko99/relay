import { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/design-system/cn';
import { MagnifyingGlassIcon } from '@/design-system/icons';
import { useI18n } from '@/i18n';
import type { HttpRequest, RequestNode, RoutineConfig, Step } from '@/ipc';
import { commands, unwrap } from '@/ipc';
import { useRoutines } from '@/stores/routines';
import { focusNode } from '@/stores/selection';
import { matchVaultKeysByValue } from '@/stores/vaults';
import { useWorkspace } from '@/stores/workspace';
import { KIND_META } from './kind';
import { flattenSteps } from './ops';
import {
  type FieldMatch,
  type ReplaceSelection,
  replaceInLinkedRequest,
  replaceInRoutine,
  searchRoutine,
  walkLinkedRequest,
} from './search';

// ⌘F find & replace across the routine document. Matches are occurrence-
// level, all selected by default (opt out per row or per group), and can be
// replaced one at a time or in bulk. Fields of linked steps live in their
// sidebar request file — replacing those edits the file, after verifying it
// still reads as displayed (external edits are always possible).

interface Row {
  id: string;
  field: FieldMatch;
  ordinal: number;
  start: number;
}

interface Group {
  key: string;
  title: string;
  kind: Step['kind'] | null;
  pill: string | null;
  stepId: string | null;
  rows: Row[];
}

/** field key → text, for verifying a linked request against its file. */
function fieldTexts(request: HttpRequest, sourceId: string): Map<string, string> {
  const out = new Map<string, string>();
  walkLinkedRequest(request, sourceId, (f) => {
    out.set(f.key, f.text);
    return null;
  });
  return out;
}

function snippetOf(text: string, start: number, length: number) {
  const collapse = (s: string) => s.replace(/\s+/g, ' ');
  return {
    pre: (start > 28 ? '…' : '') + collapse(text.slice(Math.max(0, start - 28), start)),
    mid: text.slice(start, start + length),
    post:
      collapse(text.slice(start + length, start + length + 60)) +
      (start + length + 60 < text.length ? '…' : ''),
  };
}

export function FindReplace({
  steps,
  config,
  refTargets,
  refRequests,
  onClose,
}: {
  steps: Step[];
  config: RoutineConfig | undefined;
  refTargets: Map<string, { path: string; name: string }>;
  refRequests: Record<string, HttpRequest>;
  onClose: () => void;
}) {
  const t = useI18n((s) => s.t);
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  /** Opt-out set — everything found is selected unless listed here. */
  const [deselected, setDeselected] = useState<ReadonlySet<string>>(new Set());
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLInputElement>(null);

  useEffect(() => inputRef.current?.focus(), []);

  // The searched value may already live in the vault — offer its reference
  // as the replacement. Same rules as VarInput's "to {{key}}" swap: active
  // (vault, variant), non-secret keys only, and only an unambiguous single
  // match; several keys sharing the value keep the generic flow.
  const vaultMatches = query ? matchVaultKeysByValue(query) : [];
  const vaultHint =
    vaultMatches.length === 1 && replacement === '' ? `{{${vaultMatches[0]}}}` : null;

  const acceptVaultHint = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || !vaultHint) return;
    e.preventDefault();
    setReplacement(vaultHint);
    replaceRef.current?.focus();
  };

  const q = useMemo(() => ({ query, caseSensitive }), [query, caseSensitive]);
  const linked = useMemo(
    () =>
      Object.entries(refRequests)
        .filter(([sid]) => refTargets.has(sid))
        .map(([sourceId, request]) => ({ sourceId, request })),
    [refRequests, refTargets],
  );
  const matches = useMemo(
    () => (query ? searchRoutine(steps, config, linked, q) : []),
    [steps, config, linked, q, query],
  );

  const stepById = useMemo(() => new Map(flattenSteps(steps).map((s) => [s.id, s])), [steps]);

  const groups = useMemo(() => {
    const map = new Map<string, Group>();
    for (const m of matches) {
      const key = m.stepId ?? (m.sourceId ? `src:${m.sourceId}` : 'settings');
      let g = map.get(key);
      if (!g) {
        if (m.stepId) {
          const step = stepById.get(m.stepId);
          g = {
            key,
            title: step?.name ?? t.routines.findReplace.stepFallback,
            kind: step?.kind ?? null,
            pill: null,
            stepId: m.stepId,
            rows: [],
          };
        } else if (m.sourceId) {
          const name = refTargets.get(m.sourceId)?.name ?? t.routines.findReplace.requestFallback;
          g = {
            key,
            title: name,
            kind: 'request',
            pill: t.routines.findReplace.sidebarPill,
            stepId: null,
            rows: [],
          };
        } else {
          g = {
            key,
            title: t.routines.settings.title,
            kind: null,
            pill: null,
            stepId: null,
            rows: [],
          };
        }
        map.set(key, g);
      }
      const group = g;
      m.starts.forEach((start, ordinal) => {
        group.rows.push({ id: `${m.key}#${ordinal}`, field: m, ordinal, start });
      });
    }
    return [...map.values()];
  }, [matches, stepById, refTargets, t]);

  const total = groups.reduce((n, g) => n + g.rows.length, 0);
  const selectedCount = groups.reduce(
    (n, g) => n + g.rows.filter((r) => !deselected.has(r.id)).length,
    0,
  );

  const resetPicks = () => {
    setDeselected(new Set());
    setStatus(null);
  };

  const toggleRow = (id: string) =>
    setDeselected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleGroup = (g: Group) =>
    setDeselected((cur) => {
      const next = new Set(cur);
      const allOn = g.rows.every((r) => !cur.has(r.id));
      for (const r of g.rows) {
        if (allOn) next.add(r.id);
        else next.delete(r.id);
      }
      return next;
    });

  /** Per-field picks for the doc and per linked source, honoring opt-outs. */
  const buildSelections = (onlyId?: string) => {
    const doc: ReplaceSelection = new Map();
    const bySource = new Map<string, ReplaceSelection>();
    for (const m of matches) {
      const picks: number[] = [];
      m.starts.forEach((_, i) => {
        const id = `${m.key}#${i}`;
        if (onlyId ? id === onlyId : !deselected.has(id)) picks.push(i);
      });
      if (!picks.length) continue;
      const value = picks.length === m.starts.length ? null : new Set(picks);
      if (m.sourceId) {
        const sel = bySource.get(m.sourceId) ?? new Map();
        sel.set(m.key, value);
        bySource.set(m.sourceId, sel);
      } else {
        doc.set(m.key, value);
      }
    }
    return { doc, bySource };
  };

  const apply = async (onlyId?: string) => {
    if (!query || busy) return;
    const { doc, bySource } = buildSelections(onlyId);
    if (doc.size === 0 && bySource.size === 0) return;
    setBusy(true);
    try {
      let replaced = 0;
      let stale = 0;
      const touched = new Set<string>();

      if (doc.size) {
        const r = replaceInRoutine(steps, config, doc, q, replacement);
        if (r.changed) {
          const rs = useRoutines.getState();
          rs.setSteps(r.steps);
          if (config && r.config) rs.setConfig(r.config);
          replaced += r.replaced;
          for (const key of doc.keys()) touched.add(key);
        }
      }

      let filesChanged = false;
      for (const [sourceId, sel] of bySource) {
        const target = refTargets.get(sourceId);
        const shownRequest = refRequests[sourceId];
        if (!target || !shownRequest) continue;
        let fresh: RequestNode;
        try {
          fresh = unwrap(await commands.readRequest(target.path));
        } catch {
          stale += sel.size;
          continue;
        }
        // Only touch fields that still read exactly as displayed — the file
        // may have changed under us since the search.
        const shown = fieldTexts(shownRequest, sourceId);
        const current = fieldTexts(fresh.request, sourceId);
        for (const key of [...sel.keys()]) {
          if (shown.get(key) !== current.get(key)) {
            sel.delete(key);
            stale += 1;
          }
        }
        if (!sel.size) continue;
        const r = replaceInLinkedRequest(fresh.request, sourceId, sel, q, replacement);
        if (!r.changed) continue;
        unwrap(await commands.saveRequest(target.path, { ...fresh, request: r.request }));
        replaced += r.replaced;
        filesChanged = true;
        for (const key of sel.keys()) touched.add(key);
      }
      if (filesChanged) void useWorkspace.getState().reload();

      // Occurrence ordinals reflow in touched fields — drop their opt-outs.
      setDeselected((cur) => {
        if (!cur.size) return cur;
        return new Set([...cur].filter((id) => !touched.has(id.slice(0, id.lastIndexOf('#')))));
      });
      setStatus(t.routines.findReplace.status(replaced, stale));
    } finally {
      setBusy(false);
    }
  };

  // Escape closes (and must not cancel a running routine); ⌘↵ replaces.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault(); // consumed — don't let it cancel a running routine
        onClose();
      } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        void apply();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: backdrop dismissal
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 pt-[12vh]"
      onMouseDown={onClose}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: swallow backdrop mousedown */}
      <div
        className="flex w-full max-w-2xl select-none flex-col overflow-hidden rounded-card border border-border bg-surface shadow-pop"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-border px-3 py-2">
          <MagnifyingGlassIcon size={14} className="shrink-0 text-subtle" aria-hidden />
          <input
            ref={inputRef}
            value={query}
            spellCheck={false}
            placeholder={t.routines.findReplace.findPlaceholder}
            onChange={(e) => {
              setQuery(e.target.value);
              resetPicks();
            }}
            onKeyDown={acceptVaultHint}
            className="min-w-0 flex-1 select-text bg-transparent py-0.5 text-[13px] text-fg outline-none placeholder:text-subtle"
          />
          <button
            type="button"
            title={t.routines.findReplace.matchCase}
            onClick={() => {
              setCaseSensitive((v) => !v);
              resetPicks();
            }}
            className={cn(
              'rounded-control border px-1.5 py-0.5 text-[11px] font-semibold transition',
              caseSensitive
                ? 'border-accent bg-accent-soft text-accent'
                : 'border-border text-subtle hover:text-fg',
            )}
          >
            Aa
          </button>
          {query && (
            <span className="shrink-0 text-[11px] tabular-nums text-subtle">
              {t.routines.findReplace.matches(total)}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 border-b border-border px-3 py-2 pl-[33px]">
          <input
            ref={replaceRef}
            value={replacement}
            spellCheck={false}
            placeholder={
              vaultHint
                ? t.routines.findReplace.tabToUse(vaultHint)
                : t.routines.findReplace.replacePlaceholder
            }
            onChange={(e) => setReplacement(e.target.value)}
            onKeyDown={acceptVaultHint}
            className={cn(
              'min-w-0 flex-1 select-text bg-transparent py-0.5 text-[13px] text-fg outline-none',
              vaultHint ? 'placeholder:text-accent' : 'placeholder:text-subtle',
            )}
          />
          {status && <span className="shrink-0 text-[11px] text-subtle">{status}</span>}
          <button
            type="button"
            title={t.routines.findReplace.replaceSelected}
            disabled={selectedCount === 0 || busy}
            onClick={() => void apply()}
            className={cn(
              'shrink-0 rounded-control px-2.5 py-1 text-[12px] font-medium transition',
              selectedCount > 0 && !busy
                ? 'bg-accent text-accent-fg hover:opacity-90'
                : 'bg-surface-3 text-subtle',
            )}
          >
            {selectedCount > 0
              ? t.routines.findReplace.replaceN(selectedCount)
              : t.routines.findReplace.replace}
          </button>
        </div>

        <div className="max-h-[48vh] overflow-y-auto py-1">
          {!query && (
            <p className="px-4 py-5 text-center text-[12px] text-subtle">
              {t.routines.findReplace.emptyHint}
            </p>
          )}
          {query && groups.length === 0 && (
            <p className="px-4 py-5 text-center text-[12px] text-subtle">
              {t.routines.findReplace.noMatches}
            </p>
          )}
          {groups.map((g) => {
            const on = g.rows.filter((r) => !deselected.has(r.id)).length;
            return (
              <div key={g.key} className="pb-1">
                <div className="flex items-center gap-2 px-3 pb-0.5 pt-2">
                  <input
                    type="checkbox"
                    className="accent-accent"
                    checked={on === g.rows.length}
                    ref={(el) => {
                      if (el) el.indeterminate = on > 0 && on < g.rows.length;
                    }}
                    onChange={() => toggleGroup(g)}
                    title={t.routines.findReplace.includeInReplace}
                  />
                  {g.kind && (
                    <span
                      className="size-2 shrink-0 rounded-full"
                      style={{ background: KIND_META[g.kind].color }}
                      aria-hidden
                    />
                  )}
                  {g.stepId ? (
                    <button
                      type="button"
                      onClick={() => g.stepId && focusNode(g.stepId)}
                      title={t.routines.findReplace.selectOnCanvas}
                      className="truncate text-[12px] font-semibold text-fg hover:text-accent"
                    >
                      {g.title}
                    </button>
                  ) : (
                    <span className="truncate text-[12px] font-semibold text-fg">{g.title}</span>
                  )}
                  {g.pill && (
                    <span className="shrink-0 rounded-pill bg-surface-3 px-1.5 py-px text-[10px] text-muted">
                      {g.pill}
                    </span>
                  )}
                  <span className="text-[11px] tabular-nums text-subtle">{g.rows.length}</span>
                </div>
                {g.rows.map((row) => {
                  const { pre, mid, post } = snippetOf(row.field.text, row.start, query.length);
                  return (
                    <div
                      key={row.id}
                      className="group/row mx-1.5 flex items-center gap-2 rounded-control px-1.5 py-0.5 hover:bg-surface-2"
                    >
                      <input
                        type="checkbox"
                        className="accent-accent"
                        checked={!deselected.has(row.id)}
                        onChange={() => toggleRow(row.id)}
                      />
                      <span className="w-36 shrink-0 truncate text-[11px] leading-5 text-subtle">
                        {row.field.label}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] leading-5 text-fg">
                        {pre}
                        <mark className="rounded-[3px] bg-accent-soft px-px text-accent">
                          {mid}
                        </mark>
                        {post}
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void apply(row.id)}
                        className="shrink-0 rounded-control px-1.5 py-px text-[11px] text-accent opacity-0 transition hover:bg-accent-soft focus-visible:opacity-100 group-hover/row:opacity-100"
                      >
                        {t.routines.findReplace.replace}
                      </button>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
