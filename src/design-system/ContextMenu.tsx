import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { CaretRightIcon } from '@/design-system/icons';
import { cn } from './cn';

// App-wide context menu. The native webview menu is suppressed globally (it
// exposes Reload/devtools and OS text actions that don't belong in Relay);
// surfaces open this one instead via `openContextMenu(e, entries)`. Entries can
// nest a `submenu`, which opens as a viewport-clamped, scrollable flyout.

export type MenuEntry =
  | {
      label: string;
      hint?: string;
      danger?: boolean;
      disabled?: boolean;
      run: () => void;
    }
  | {
      label: string;
      disabled?: boolean;
      submenu: MenuEntry[];
    }
  | 'separator';

interface ContextMenuState {
  x: number;
  y: number;
  entries: MenuEntry[] | null;
  openAt: (x: number, y: number, entries: MenuEntry[]) => void;
  close: () => void;
}

export const useContextMenu = create<ContextMenuState>((set) => ({
  x: 0,
  y: 0,
  entries: null,
  openAt: (x, y, entries) => set({ x, y, entries }),
  close: () => set({ entries: null }),
}));

/** Open the app context menu at the pointer. Call from `onContextMenu`. */
export function openContextMenu(e: React.MouseEvent, entries: MenuEntry[]) {
  e.preventDefault();
  e.stopPropagation();
  if (entries.length > 0) useContextMenu.getState().openAt(e.clientX, e.clientY, entries);
}

/** Mounted once in App; renders the active menu (with any submenus). */
export function ContextMenuHost() {
  const x = useContextMenu((s) => s.x);
  const y = useContextMenu((s) => s.y);
  const entries = useContextMenu((s) => s.entries);
  const close = useContextMenu((s) => s.close);

  useEffect(() => {
    if (!entries) return;
    const inMenu = (t: EventTarget | null) =>
      t instanceof Element && t.closest('[data-context-menu]') !== null;
    const onDown = (ev: MouseEvent) => {
      if (!inMenu(ev.target)) close();
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault(); // consumed — don't let it cancel a running routine
        close();
      }
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', close);
    };
  }, [entries, close]);

  if (!entries) return null;
  return <Menu entries={entries} x={x} y={y} onClose={close} />;
}

/** One menu level, positioned at (x, y). A submenu passes `flipX` = the parent
 *  item's left edge, so it opens leftward when there's no room on the right. */
function Menu({
  entries,
  x,
  y,
  flipX,
  onClose,
}: {
  entries: MenuEntry[];
  x: number;
  y: number;
  flipX?: number;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [open, setOpen] = useState<{ index: number; rect: DOMRect } | null>(null);

  // Clamp into the viewport before paint; flip a flyout leftward when needed.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = x;
    if (flipX != null && x + w > window.innerWidth - 8) left = flipX - w;
    left = Math.max(4, Math.min(left, window.innerWidth - w - 8));
    const top = Math.max(4, Math.min(y, window.innerHeight - h - 8));
    setPos({ left, top });
  }, [x, y, flipX]);

  const openEntry = open != null ? entries[open.index] : null;
  const submenu =
    openEntry && openEntry !== 'separator' && 'submenu' in openEntry ? openEntry : null;

  return (
    <div
      ref={ref}
      data-context-menu
      style={{ left: pos.left, top: pos.top }}
      className="fixed z-50 flex max-h-[70vh] w-52 flex-col overflow-y-auto rounded-card border border-border bg-surface py-1 shadow-pop"
    >
      {entries.map((entry, i) => {
        if (entry === 'separator') {
          // biome-ignore lint/suspicious/noArrayIndexKey: separators are positional
          return <div key={`sep-${i}`} className="mx-3 my-1 shrink-0 border-t border-border" />;
        }
        const isSub = 'submenu' in entry;
        return (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: entries are positional and labels can repeat
            key={i}
            type="button"
            disabled={entry.disabled}
            onMouseEnter={(e) =>
              setOpen(
                isSub && !entry.disabled
                  ? { index: i, rect: e.currentTarget.getBoundingClientRect() }
                  : null,
              )
            }
            onClick={(e) => {
              if (isSub) {
                setOpen({ index: i, rect: e.currentTarget.getBoundingClientRect() });
                return;
              }
              onClose();
              entry.run();
            }}
            className={cn(
              'flex w-full shrink-0 items-center gap-2 px-3 py-1.5 text-left text-[13px]',
              entry.disabled
                ? 'text-subtle'
                : 'danger' in entry && entry.danger
                  ? 'text-fg hover:bg-status-server-error/10 hover:text-status-server-error'
                  : 'text-fg hover:bg-surface-2',
            )}
          >
            <span className="min-w-0 flex-1 truncate">{entry.label}</span>
            {isSub ? (
              <CaretRightIcon size={11} className="shrink-0 text-subtle" aria-hidden />
            ) : (
              'hint' in entry &&
              entry.hint && <span className="font-mono text-[10px] text-subtle">{entry.hint}</span>
            )}
          </button>
        );
      })}
      {submenu && open && (
        <Menu
          entries={submenu.submenu}
          x={open.rect.right - 3}
          y={open.rect.top - 5}
          flipX={open.rect.left}
          onClose={onClose}
        />
      )}
    </div>
  );
}
