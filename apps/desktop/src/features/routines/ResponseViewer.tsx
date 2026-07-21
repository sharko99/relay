import { useMemo, useState } from 'react';
import { cn } from '@/design-system/cn';
import { MagnifyingGlassIcon, XIcon } from '@/design-system/icons';
import { OverlayModal } from '@/design-system/OverlayModal';
import { statusColor } from '@/design-system/StatusBadge';
import { useCopyRef } from '@/design-system/useCopyRef';
import { formatSize, highlightJson } from '@/features/requests/ResponsePane';
import { useI18n } from '@/i18n';
import type { StepRunRecord } from '@/ipc';
import { JsonTree } from './JsonTree';

// Large response explorer for a run node — opened from the inspector's
// maximize icon or the node's context menu. Built for understanding unknown
// payloads: filter keys/values, expand/collapse everything, switch to raw,
// and click any value to copy its `{{reference}}`.

/**
 * Prune a JSON value to the branches matching `query` (in a key or a value).
 * A matching key keeps its whole subtree. Filtered arrays become objects
 * keyed by the original index, so copied paths stay correct.
 */
function filterJson(value: unknown, query: string): unknown {
  if (query === '') return value;
  const hit = (s: string) => s.toLowerCase().includes(query);

  if (value === null || typeof value !== 'object') {
    return hit(String(value)) ? value : undefined;
  }
  const entries: [string, unknown][] = Array.isArray(value)
    ? value.map((v, i) => [String(i), v])
    : Object.entries(value as Record<string, unknown>);
  const kept: Record<string, unknown> = {};
  let any = false;
  for (const [key, child] of entries) {
    if (hit(key)) {
      kept[key] = child; // matched key → keep the whole subtree
      any = true;
      continue;
    }
    const filtered = filterJson(child, query);
    if (filtered !== undefined) {
      kept[key] = filtered;
      any = true;
    }
  }
  return any ? kept : undefined;
}

export function ResponseViewer({
  stepName,
  record,
  onClose,
}: {
  stepName: string;
  record: StepRunRecord;
  onClose: () => void;
}) {
  const t = useI18n((s) => s.t);
  const [tab, setTab] = useState<'body' | 'headers'>('body');
  const [raw, setRaw] = useState(false);
  const [query, setQuery] = useState('');
  const [openDepth, setOpenDepth] = useState(2);
  const { copied, copyRef } = useCopyRef();

  const response = record.response;
  const bodyText =
    response && response.body !== 'empty' && 'text' in response.body
      ? response.body.text.text
      : null;
  const parsed = useMemo(() => {
    if (bodyText == null) return undefined;
    try {
      return JSON.parse(bodyText) as unknown;
    } catch {
      return undefined;
    }
  }, [bodyText]);

  const q = query.trim().toLowerCase();
  const filtered = useMemo(
    () => (parsed === undefined ? undefined : filterJson(parsed, q)),
    [parsed, q],
  );
  const showTree = !raw && parsed !== undefined;
  const effectiveDepth = q ? 99 : openDepth;

  if (!response) return null;

  return (
    <OverlayModal
      onClose={onClose}
      panelClassName="flex h-full max-h-[640px] w-full max-w-[860px] flex-col overflow-hidden rounded-card border border-border bg-surface shadow-pop"
    >
      <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-2.5">
        <span className="min-w-0 truncate text-sm font-semibold text-fg">{stepName}</span>
        <span className={cn('font-mono text-xs font-semibold', statusColor(response.status))}>
          {response.status}
        </span>
        <span className="font-mono text-[11px] text-muted">
          {Math.round(record.durationMs ?? 0)} ms · {formatSize(response.sizeBytes)}
        </span>
        <span className="min-w-0 flex-1 truncate text-right font-mono text-[10.5px] text-subtle">
          {'{{'}
          {record.slug}.body.…{'}}'}
        </span>
        <button
          type="button"
          onClick={onClose}
          title={t.routines.closeEsc}
          className="rounded-control p-1 text-muted hover:bg-surface-2 hover:text-fg"
        >
          <XIcon size={13} aria-hidden />
        </button>
      </header>

      <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2">
        <div className="flex gap-1">
          {(['body', 'headers'] as const).map((tabId) => (
            <button
              key={tabId}
              type="button"
              onClick={() => setTab(tabId)}
              className={cn(
                'rounded-pill px-2.5 py-1 text-[11px] font-medium transition-colors',
                tab === tabId
                  ? 'bg-accent-soft text-accent'
                  : 'text-muted hover:bg-surface-2 hover:text-fg',
              )}
            >
              {tabId === 'body' ? t.routines.viewer.tabBody : t.routines.viewer.tabHeaders}
              {tabId === 'headers' && (
                <span className="ml-1 text-[10px] text-subtle">{response.headers.length}</span>
              )}
            </button>
          ))}
        </div>

        {tab === 'body' && (
          <>
            <div className="relative ml-2 min-w-0 flex-1">
              <MagnifyingGlassIcon
                size={11}
                aria-hidden
                className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-subtle"
              />
              <input
                value={query}
                spellCheck={false}
                placeholder={t.routines.viewer.filterPlaceholder}
                disabled={!showTree}
                onChange={(e) => setQuery(e.target.value)}
                className="w-full rounded-control border border-border bg-surface-2 py-1 pl-7 pr-2 font-mono text-[11.5px] text-fg placeholder:text-subtle focus-visible:border-accent disabled:opacity-40"
              />
            </div>
            <button
              type="button"
              disabled={!showTree}
              onClick={() => setOpenDepth(99)}
              className="rounded-control px-2 py-1 text-[11px] text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40"
            >
              {t.routines.viewer.expandAll}
            </button>
            <button
              type="button"
              disabled={!showTree}
              onClick={() => setOpenDepth(1)}
              className="rounded-control px-2 py-1 text-[11px] text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40"
            >
              {t.routines.viewer.collapse}
            </button>
            {parsed !== undefined && (
              <button
                type="button"
                onClick={() => setRaw(!raw)}
                className={cn(
                  'rounded-control px-2 py-1 text-[11px] transition-colors',
                  raw
                    ? 'bg-accent-soft text-accent'
                    : 'text-muted hover:bg-surface-2 hover:text-fg',
                )}
              >
                {t.routines.viewer.raw}
              </button>
            )}
          </>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-3">
        {tab === 'headers' ? (
          <div className="flex flex-col font-mono text-[11.5px]">
            {response.headers.map((h, i) => (
              <button
                // biome-ignore lint/suspicious/noArrayIndexKey: headers can repeat
                key={`${h.name}-${i}`}
                type="button"
                title={t.routines.copyRefTitle(`${record.slug}.headers.${h.name.toLowerCase()}`)}
                onClick={() => copyRef(`${record.slug}.headers.${h.name.toLowerCase()}`)}
                className="flex items-baseline gap-2 rounded px-1.5 py-1 text-left hover:bg-accent-soft"
              >
                <span className="shrink-0 text-fg">{h.name}</span>
                <span className="min-w-0 truncate text-muted">{h.value}</span>
              </button>
            ))}
          </div>
        ) : showTree ? (
          filtered === undefined ? (
            <p className="pt-8 text-center text-xs text-subtle">
              {t.routines.viewer.noMatch(query.trim())}
            </p>
          ) : (
            <JsonTree
              key={`${q}:${effectiveDepth}`}
              value={filtered}
              rootPath={`${record.slug}.body`}
              onCopy={copyRef}
              openDepth={effectiveDepth}
              maxArray={200}
              maxObject={300}
              className="max-h-none border-none bg-transparent p-0 text-[12px]"
            />
          )
        ) : bodyText != null ? (
          <pre className="whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-fg">
            {parsed !== undefined && bodyText.length <= 500_000
              ? highlightJson(JSON.stringify(parsed, null, 2))
              : bodyText}
          </pre>
        ) : (
          <p className="pt-8 text-center text-xs text-subtle">
            {response.body === 'empty' ? t.routines.viewer.emptyBody : t.routines.viewer.binaryBody}
          </p>
        )}
      </div>

      <footer className="flex h-8 shrink-0 items-center border-t border-border px-4">
        {copied ? (
          <span className="truncate font-mono text-[10.5px] text-status-success">
            {t.routines.copiedRef(copied)}
          </span>
        ) : (
          <span className="text-[10.5px] text-subtle">{t.routines.viewer.clickToCopy}</span>
        )}
      </footer>
    </OverlayModal>
  );
}
