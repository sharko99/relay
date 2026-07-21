import { cn } from '@/design-system/cn';
import { WebhookIcon } from '@/design-system/icons';
import { useI18n } from '@/i18n';
import { useWebhook } from '@/stores/webhook';

/**
 * Title-bar toggle for the webhook listener panel — ambient workspace state,
 * like the vault selector beside it. The bolt is the listening indicator:
 * accent while connected, gray otherwise. Unread counts captures that
 * arrived with the panel closed.
 */
export function WebhookButton() {
  const t = useI18n((s) => s.t);
  const panelOpen = useWebhook((s) => s.panelOpen);
  const armed = useWebhook((s) => s.armed);
  const status = useWebhook((s) => s.status);
  const unread = useWebhook((s) => s.unread);
  const togglePanel = useWebhook((s) => s.togglePanel);

  const listening = armed && status === 'listening';

  return (
    <button
      type="button"
      title={t.integrations.webhook.title}
      onClick={togglePanel}
      className={cn(
        'flex items-center gap-1.5 rounded-control border px-2.5 py-1 text-xs transition-colors',
        panelOpen
          ? 'border-accent/40 bg-accent-soft text-accent'
          : 'border-border bg-surface-2 text-fg hover:border-border-strong',
      )}
    >
      <WebhookIcon
        size={12}
        aria-hidden
        className={cn('transition-colors', listening ? 'text-accent' : 'text-subtle')}
      />
      <span>{t.integrations.webhook.badge}</span>
      {unread > 0 && (
        <span className="font-mono text-[10px] tabular-nums text-accent">{unread}</span>
      )}
    </button>
  );
}
