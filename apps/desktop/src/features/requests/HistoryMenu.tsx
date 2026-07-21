import { useEffect, useRef, useState } from 'react';
import { cn } from '@/design-system/cn';
import { CaretDownIcon } from '@/design-system/icons';
import { methodColor } from '@/design-system/MethodBadge';
import { statusColor } from '@/design-system/StatusBadge';
import { tr, useI18n } from '@/i18n';
import type { HistoryEntry } from '@/ipc';
import { commands, unwrap } from '@/ipc';
import { useHistory } from '@/stores/history';
import { useWorkspace } from '@/stores/workspace';

function relativeTime(ts: number): string {
  const secs = Math.round((Date.now() - ts) / 1000);
  if (secs < 60) return tr().requests.history.justNow;
  if (secs < 3600) return tr().requests.history.minutesAgo(Math.floor(secs / 60));
  if (secs < 86400) return tr().requests.history.hoursAgo(Math.floor(secs / 3600));
  return new Date(ts).toLocaleDateString();
}

export function HistoryMenu({
  requestId,
  onView,
}: {
  requestId: string;
  onView: (entry: HistoryEntry) => void;
}) {
  const t = useI18n((s) => s.t);
  const entries = useHistory((s) => s.byRequest[requestId]);
  const loadFor = useHistory((s) => s.loadFor);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void loadFor(requestId);
  }, [requestId, loadFor]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  const count = entries?.length ?? 0;

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={count === 0}
        className="flex items-center gap-1 rounded-control px-2 py-1 text-[11px] text-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-40"
      >
        {t.requests.history.label}
        {count > 0 && <span className="text-subtle tabular-nums">{count}</span>}
        <span className="text-subtle">
          <CaretDownIcon size={9} aria-hidden />
        </span>
      </button>

      {open && count > 0 && (
        <div className="absolute right-0 top-full z-30 mt-1.5 max-h-96 w-72 overflow-y-auto rounded-card border border-border bg-surface p-1 shadow-pop">
          {entries?.map((e) => (
            <button
              key={e.id}
              type="button"
              onClick={async () => {
                const root = useWorkspace.getState().root;
                if (!root) return;
                const full = unwrap(await commands.getHistoryEntry(root, e.id));
                onView(full);
                setOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left hover:bg-surface-2"
            >
              <span
                className={cn(
                  'w-10 shrink-0 font-mono text-[10px] font-semibold',
                  methodColor(e.method),
                )}
              >
                {e.method}
              </span>
              <span
                className={cn(
                  'w-8 shrink-0 font-mono text-[11px] font-semibold tabular-nums',
                  statusColor(e.status),
                )}
              >
                {e.status}
              </span>
              <span className="flex-1 truncate text-[11px] text-muted">{e.url}</span>
              <span className="shrink-0 text-[10px] text-subtle">{relativeTime(e.ts)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
