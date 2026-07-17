import { openContextMenu } from '@/design-system/ContextMenu';
import { CaretDownIcon, XIcon } from '@/design-system/icons';
import { useToast } from '@/stores/toast';

/** The single quiet toast, bottom-right. Mounted once in App. */
export function ToastHost() {
  const toast = useToast((s) => s.toast);
  const dismiss = useToast((s) => s.dismiss);
  if (!toast) return null;

  return (
    <div
      key={toast.id}
      className="fixed bottom-4 right-4 z-40 flex select-none items-center gap-2.5 rounded-card border border-border bg-surface py-2 pl-3.5 pr-2 text-[12.5px] text-fg shadow-pop animate-toast-in motion-reduce:animate-none"
    >
      <span>{toast.message}</span>
      {toast.actionLabel && toast.action && (
        <div className="flex shrink-0 overflow-hidden rounded-control bg-accent-soft">
          <button
            type="button"
            onClick={() => {
              toast.action?.();
              dismiss();
            }}
            className="px-2 py-1 text-[12px] font-medium text-accent transition hover:bg-accent hover:text-accent-fg"
          >
            {toast.actionLabel}
          </button>
          {toast.menu && toast.menu.length > 0 && (
            <button
              type="button"
              title="More"
              onClick={(e) =>
                openContextMenu(
                  e,
                  (toast.menu ?? []).map((m) => ({
                    label: m.label,
                    run: () => {
                      m.run();
                      dismiss();
                    },
                  })),
                )
              }
              className="flex items-center border-l border-border/60 px-1 text-accent transition hover:bg-accent hover:text-accent-fg"
            >
              <CaretDownIcon size={12} aria-hidden />
            </button>
          )}
        </div>
      )}
      <button
        type="button"
        onClick={() => dismiss()}
        title="Dismiss"
        className="flex size-6 shrink-0 items-center justify-center rounded-control text-subtle hover:bg-surface-2 hover:text-fg"
      >
        <XIcon size={12} aria-hidden />
      </button>
    </div>
  );
}
