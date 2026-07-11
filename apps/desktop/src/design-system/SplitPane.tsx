import { useCallback, useRef, useState } from 'react';

/**
 * A vertical split with a draggable divider. `top` and `bottom` fill the
 * available height; the divider stores its position as a percentage so the
 * split survives window resizes. Pass `storageKey` to persist the position
 * across sessions in `localStorage`.
 */
export function SplitPane({
  top,
  bottom,
  initial = 50,
  min = 15,
  max = 85,
  storageKey,
}: {
  top: React.ReactNode;
  bottom: React.ReactNode;
  initial?: number;
  min?: number;
  max?: number;
  storageKey?: string;
}) {
  const [pct, setPct] = useState(() => {
    if (storageKey) {
      const saved = Number(localStorage.getItem(storageKey));
      if (Number.isFinite(saved) && saved >= min && saved <= max) return saved;
    }
    return initial;
  });
  const container = useRef<HTMLDivElement>(null);
  const latest = useRef(pct);

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      const el = container.current;
      if (!el) return;

      const move = (ev: PointerEvent) => {
        const rect = el.getBoundingClientRect();
        const next = Math.min(max, Math.max(min, ((ev.clientY - rect.top) / rect.height) * 100));
        latest.current = next;
        setPct(next);
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        document.body.style.cursor = '';
        if (storageKey) localStorage.setItem(storageKey, String(latest.current));
      };
      document.body.style.cursor = 'row-resize';
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    },
    [min, max, storageKey],
  );

  return (
    <div ref={container} className="flex min-h-0 flex-1 flex-col">
      <div style={{ height: `${pct}%` }} className="flex min-h-0 flex-col">
        {top}
      </div>
      <div
        onPointerDown={onPointerDown}
        className="group relative h-px shrink-0 cursor-row-resize bg-border"
      >
        <div className="absolute inset-x-0 -top-1 h-3" />
        <div className="absolute inset-x-0 top-0 h-px bg-transparent transition-colors group-hover:bg-accent" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col">{bottom}</div>
    </div>
  );
}
