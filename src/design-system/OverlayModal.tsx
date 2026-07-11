import { cn } from './cn';
import { useConsumeEscape } from './useConsumeEscape';

/**
 * Centered modal dialog: a dimmed, click-out backdrop with a panel that swallows
 * inner clicks; Escape closes it (consumed so it can't also cancel a run). Wrap
 * the panel content and give it `panelClassName`.
 *
 * `backdrop`: `'overlay'` (default) blurs behind a themed scrim; `'dim'` is a
 * plain black scrim (no blur).
 */
export function OverlayModal({
  onClose,
  panelClassName,
  backdrop = 'overlay',
  children,
}: {
  onClose: () => void;
  panelClassName?: string;
  backdrop?: 'overlay' | 'dim';
  children: React.ReactNode;
}) {
  useConsumeEscape(onClose);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: backdrop dismissal; Escape is handled by the hook above
    <div
      className={cn(
        'fixed inset-0 z-40 flex items-center justify-center p-8',
        backdrop === 'overlay' ? 'bg-overlay backdrop-blur-sm' : 'bg-black/40',
      )}
      onClick={onClose}
    >
      {/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: swallow clicks inside the panel */}
      <div className={panelClassName} onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}
