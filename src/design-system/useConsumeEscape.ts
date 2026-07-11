import { useEffect } from 'react';

// A LIFO stack of Escape handlers, served by a single window listener, so only
// the topmost overlay responds — stacked overlays (e.g. a confirm dialog over a
// settings modal) don't all close on one Escape. When the stack is empty the
// key is left unconsumed, so the run system still owns a bare Escape.
const stack: Array<() => void> = [];

function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape') return;
  const top = stack[stack.length - 1];
  if (!top) return;
  e.preventDefault(); // consumed — don't let it cancel a running routine
  top();
}

/**
 * Close an overlay on Escape, consuming the event so a bare Escape can't also
 * cancel a running routine (the run system owns unconsumed Escape — see the App
 * keymap). Stacked overlays close one at a time, topmost first.
 */
export function useConsumeEscape(onClose: () => void) {
  useEffect(() => {
    if (stack.length === 0) window.addEventListener('keydown', onKey);
    stack.push(onClose);
    return () => {
      const i = stack.lastIndexOf(onClose);
      if (i !== -1) stack.splice(i, 1);
      if (stack.length === 0) window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
}
