import { useCallback, useEffect, useState } from 'react';
import { cn } from '@/design-system/cn';
import { OverlayModal } from '@/design-system/OverlayModal';
import { useI18n } from '@/i18n';
import { useGuides } from '@/stores/guides';
import { GuideHero } from './GuideHero';
import { localizedGuideById } from './localized';

// A paged guide: image on top, then title and body, with a footer of page dots
// and Back / Next (Done on the last page). Left/Right arrows page. Closing (X,
// backdrop, Escape, or Done) marks the guide seen so first-open guides don't
// re-show. Escape is owned by OverlayModal's LIFO stack, so this closes topmost
// first and never cancels a running routine underneath.

export function GuideModal() {
  const t = useI18n((s) => s.t);
  const locale = useI18n((s) => s.locale);
  const activeId = useGuides((s) => s.activeId);
  const dismiss = useGuides((s) => s.dismiss);
  const [page, setPage] = useState(0);

  const guide = activeId ? localizedGuideById(activeId, locale) : undefined;

  // Restart at page one whenever a different guide opens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on guide change
  useEffect(() => {
    setPage(0);
  }, [activeId]);

  const total = guide?.pages.length ?? 0;
  const go = useCallback(
    (delta: number) => setPage((p) => Math.min(Math.max(p + delta, 0), total - 1)),
    [total],
  );

  useEffect(() => {
    if (!guide) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        go(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        go(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [guide, go]);

  if (!guide) return null;
  const current = guide.pages[Math.min(page, total - 1)];
  const last = page >= total - 1;

  return (
    <OverlayModal
      onClose={dismiss}
      backdrop="dim"
      panelClassName="flex w-full max-w-lg flex-col overflow-hidden rounded-card ring-1 ring-border bg-surface shadow-pop animate-guide-in"
    >
      {current.image !== false && <GuideHero guideId={guide.id} />}

      <div className="space-y-2.5 px-6 py-5">
        <p className="text-[11px] font-medium uppercase tracking-wider text-subtle">
          {guide.title}
        </p>
        <h2 className="text-base font-semibold text-fg">{current.title}</h2>
        <div className="space-y-2 text-[13px] leading-relaxed text-muted">
          {current.body.split('\n\n').map((para) => (
            <p key={para}>{para}</p>
          ))}
        </div>
        {current.points && (
          <ul className="space-y-1 pt-1 text-[13px] text-muted">
            {current.points.map((point) => (
              <li key={point} className="flex gap-2">
                <span className="select-none text-accent">•</span>
                <span className="min-w-0">{point}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex items-center gap-3 border-t border-border px-4 py-3">
        {total > 1 && (
          <div className="flex items-center gap-1.5">
            {guide.pages.map((p, i) => (
              <button
                key={p.title}
                type="button"
                aria-label={t.guides.page(i + 1)}
                onClick={() => setPage(i)}
                className={cn(
                  'size-1.5 rounded-pill transition-colors',
                  i === page ? 'bg-accent' : 'bg-border hover:bg-muted',
                )}
              />
            ))}
          </div>
        )}
        <div className="ml-auto flex items-center gap-2">
          {page > 0 && (
            <button
              type="button"
              onClick={() => go(-1)}
              className="rounded-control border border-border px-3 py-1.5 text-xs text-muted hover:bg-surface-2 hover:text-fg"
            >
              {t.common.back}
            </button>
          )}
          <button
            type="button"
            onClick={() => (last ? dismiss() : go(1))}
            className="rounded-control bg-accent px-3 py-1.5 text-xs font-medium text-accent-fg hover:opacity-90"
          >
            {last ? t.common.done : t.common.next}
          </button>
        </div>
      </div>
    </OverlayModal>
  );
}
