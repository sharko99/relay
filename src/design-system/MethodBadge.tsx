import { cn } from './cn';

const METHOD_COLOR: Record<string, string> = {
  GET: 'text-method-get',
  POST: 'text-method-post',
  PUT: 'text-method-put',
  PATCH: 'text-method-patch',
  DELETE: 'text-method-delete',
  HEAD: 'text-muted',
  OPTIONS: 'text-muted',
};

export function methodColor(method: string): string {
  return METHOD_COLOR[method.toUpperCase()] ?? 'text-method-put';
}

// Compact labels so the badge column stays narrow and names line up.
const SHORT: Record<string, string> = {
  DELETE: 'DEL',
  OPTIONS: 'OPT',
};

export function MethodBadge({ method, className }: { method: string; className?: string }) {
  const full = method.toUpperCase();
  const label = SHORT[full] ?? full;
  return (
    <span
      title={label === full ? undefined : full}
      className={cn(
        'font-mono text-[11px] font-semibold tracking-wide tabular-nums',
        methodColor(method),
        className,
      )}
    >
      {label}
    </span>
  );
}
