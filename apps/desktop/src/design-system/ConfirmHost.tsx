import { useEffect, useRef } from 'react';
import { useI18n } from '@/i18n';
import { useConfirm } from '@/stores/confirm';
import { cn } from './cn';
import { OverlayModal } from './OverlayModal';

/**
 * Renders the app's single confirmation dialog when one is pending (driven by
 * `stores/confirm`). Escape / Cancel / backdrop resolve false; the confirm
 * button is auto-focused so Enter confirms. Mount once, near ToastHost.
 */
export function ConfirmHost() {
  const t = useI18n((s) => s.t);
  const pending = useConfirm((s) => s.pending);
  const resolve = useConfirm((s) => s.resolve);
  const confirmRef = useRef<HTMLButtonElement>(null);

  // Focus the confirm button each time a prompt opens (Enter → confirm).
  useEffect(() => {
    if (pending) confirmRef.current?.focus();
  }, [pending]);

  if (!pending) return null;

  return (
    <OverlayModal
      onClose={() => resolve(false)}
      backdrop="dim"
      panelClassName="w-[380px] overflow-hidden rounded-card border border-border bg-surface shadow-pop"
    >
      <div className="p-4">
        <p className="text-[13px] font-semibold text-fg">{pending.title}</p>
        {pending.message && (
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">{pending.message}</p>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => resolve(false)}
            className="rounded-control border border-border px-3 py-1.5 text-xs text-muted hover:bg-surface-2 hover:text-fg"
          >
            {t.common.cancel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={() => resolve(true)}
            className={cn(
              'rounded-control px-3 py-1.5 text-xs font-medium',
              pending.danger
                ? 'bg-status-server-error text-white hover:opacity-90'
                : 'bg-accent text-accent-fg hover:opacity-90',
            )}
          >
            {pending.confirmLabel ?? t.common.confirm}
          </button>
        </div>
      </div>
    </OverlayModal>
  );
}
