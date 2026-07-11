import { XIcon } from '@/design-system/icons';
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
        <button
          type="button"
          onClick={() => {
            toast.action?.();
            dismiss();
          }}
          className="shrink-0 rounded-control bg-accent-soft px-2 py-1 text-[12px] font-medium text-accent transition hover:bg-accent hover:text-accent-fg"
        >
          {toast.actionLabel}
        </button>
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
