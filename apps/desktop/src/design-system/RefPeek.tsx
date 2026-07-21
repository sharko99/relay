import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckIcon, CopyIcon, LockSimpleIcon } from '@/design-system/icons';
import { useI18n } from '@/i18n';
import { cn } from './cn';

// The ⌘-click "peek" card: shows what a `{{reference}}` resolves to right
// now — a value from the last run, an extracted variable, an input default,
// or a vault literal. Secrets are masked; an explicit Reveal button (the
// sanctioned exception to invariant #8) fetches and shows the value on
// demand, transiently, only for this open card.

/** What a reference resolves to, as far as the frontend can tell. */
export type RefPeekResult =
  | { kind: 'value'; source: 'run' | 'var' | 'input' | 'vault'; value: unknown; note?: string }
  | { kind: 'secret' }
  | { kind: 'pending'; note: string }
  | { kind: 'unknown' };

/** Render a resolved value the way the engine would substitute it. */
function displayText(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2) ?? String(value);
}

export function RefPeekPopover({
  path,
  result,
  anchor,
  onClose,
  onReveal,
}: {
  /** The reference, without braces. */
  path: string;
  result: RefPeekResult;
  /** Viewport rect of the clicked token or its input. */
  anchor: { left: number; right: number; top: number; bottom: number };
  onClose: () => void;
  /** Fetch a secret's value on explicit request; enables the Reveal button. */
  onReveal?: (path: string) => Promise<string | null>;
}) {
  const t = useI18n((s) => s.t);
  const cardRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  // Revealed value lives only in this card's state; it dies when the card
  // closes and is never persisted (invariant #8's narrow exception).
  const [revealed, setRevealed] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);

  const doReveal = async () => {
    if (!onReveal) return;
    setRevealing(true);
    try {
      setRevealed((await onReveal(path)) ?? '');
    } finally {
      setRevealing(false);
    }
  };

  // Dismiss on outside press, Escape, outside scroll, resize.
  useEffect(() => {
    const inCard = (t: EventTarget | null) =>
      t instanceof Node && cardRef.current?.contains(t) === true;
    const down = (e: MouseEvent) => {
      if (!inCard(e.target)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault(); // consumed — don't let it cancel a running routine
        onClose();
      }
    };
    const scroll = (e: Event) => {
      if (!inCard(e.target)) onClose();
    };
    document.addEventListener('mousedown', down, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('mousedown', down, true);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  const text = result.kind === 'value' ? displayText(result.value) : null;
  const copyTarget = text ?? revealed;

  const copy = () => {
    if (copyTarget == null) return;
    void navigator.clipboard.writeText(copyTarget);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  const sourceBadge: Record<'run' | 'var' | 'input' | 'vault', string> = {
    run: t.requests.refs.badgeStep,
    var: t.requests.refs.badgeExtract,
    input: t.requests.refs.badgeInput,
    vault: t.requests.refs.badgeVault,
  };

  const WIDTH = 300;
  const left = Math.max(8, Math.min(anchor.left, window.innerWidth - WIDTH - 8));
  const style: React.CSSProperties =
    window.innerHeight - anchor.bottom > 200
      ? { left, top: anchor.bottom + 6, width: WIDTH }
      : { left, bottom: window.innerHeight - anchor.top + 6, width: WIDTH };

  return createPortal(
    <div
      ref={cardRef}
      role="tooltip"
      style={style}
      className="fixed z-[60] overflow-hidden rounded-card border border-border bg-surface shadow-pop"
    >
      <header className="flex items-center gap-1.5 border-b border-border py-1.5 pl-2.5 pr-1.5">
        <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-accent">
          {`{{${path}}}`}
        </span>
        {result.kind === 'value' && (
          <span
            className={cn(
              'shrink-0 rounded-pill px-1 py-px text-[8.5px] font-semibold uppercase',
              result.source === 'vault' ? 'bg-accent-soft text-accent' : 'bg-surface-3 text-subtle',
            )}
          >
            {sourceBadge[result.source]}
          </span>
        )}
        {copyTarget != null && (
          <button
            type="button"
            title={t.requests.refs.copyValue}
            onClick={copy}
            className="shrink-0 rounded-control p-1 text-muted hover:bg-surface-2 hover:text-fg"
          >
            {copied ? (
              <CheckIcon size={11} className="text-method-get" aria-hidden />
            ) : (
              <CopyIcon size={11} aria-hidden />
            )}
          </button>
        )}
      </header>

      {result.kind === 'value' && (
        <>
          <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-all px-2.5 py-2 font-mono text-[11px] leading-relaxed text-fg">
            {text === '' ? (
              <span className="italic text-subtle">{t.requests.refs.emptyString}</span>
            ) : (
              text
            )}
          </pre>
          {result.note && (
            <p className="border-t border-border px-2.5 py-1 text-[9.5px] text-subtle">
              {result.note}
            </p>
          )}
        </>
      )}

      {result.kind === 'secret' &&
        (revealed != null ? (
          <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-all px-2.5 py-2 font-mono text-[11px] leading-relaxed text-fg">
            {revealed === '' ? (
              <span className="italic text-subtle">{t.requests.refs.emptyString}</span>
            ) : (
              revealed
            )}
          </pre>
        ) : (
          <div className="flex items-center gap-1.5 px-2.5 py-2 text-[11px] text-muted">
            <LockSimpleIcon size={12} aria-hidden className="shrink-0 text-subtle" />
            <span className="min-w-0 flex-1">{t.requests.refs.secret}</span>
            {onReveal && (
              <button
                type="button"
                onClick={() => void doReveal()}
                disabled={revealing}
                className="shrink-0 rounded-control px-1.5 py-0.5 text-[10.5px] font-medium text-accent hover:bg-accent-soft disabled:opacity-50"
              >
                {revealing ? t.requests.refs.revealing : t.requests.refs.reveal}
              </button>
            )}
          </div>
        ))}

      {result.kind === 'pending' && (
        <p className="px-2.5 py-2 text-[11px] text-muted">{result.note}.</p>
      )}

      {result.kind === 'unknown' && (
        <p className="px-2.5 py-2 text-[11px] text-muted">{t.requests.refs.unresolved}</p>
      )}
    </div>,
    document.body,
  );
}
