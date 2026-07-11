import { cn } from './cn';

export function statusColor(status: number): string {
  if (status >= 500) return 'text-status-server-error';
  if (status >= 400) return 'text-status-client-error';
  if (status >= 300) return 'text-status-redirect';
  if (status >= 200) return 'text-status-success';
  return 'text-muted';
}

export function StatusBadge({
  status,
  statusText,
  className,
}: {
  status: number;
  statusText: string;
  className?: string;
}) {
  return (
    <span className={cn('inline-flex items-baseline gap-1.5 font-mono text-xs', className)}>
      <span className={cn('font-semibold tabular-nums', statusColor(status))}>{status}</span>
      <span className="text-muted">{statusText}</span>
    </span>
  );
}
