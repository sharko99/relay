import { useState } from 'react';
import { cn } from '@/design-system/cn';
import { CaretDownIcon, CaretRightIcon } from '@/design-system/icons';
import { useI18n } from '@/i18n';

// A compact JSON tree where every row is a click-to-copy reference: clicking
// `access_token` under the `login` step copies `{{login.body.access_token}}`.
// This is how users are expected to build references — not by typing paths.

interface TreeConfig {
  onCopy: (path: string) => void;
  /** Depth expanded by default (parents re-key the tree to change it). */
  openDepth: number;
  maxArray: number;
  maxObject: number;
}

function Row({
  name,
  value,
  path,
  depth,
  cfg,
}: {
  name: string;
  value: unknown;
  path: string;
  depth: number;
  cfg: TreeConfig;
}) {
  const t = useI18n((s) => s.t);
  const [open, setOpen] = useState(depth < cfg.openDepth);
  const isBranch = value !== null && typeof value === 'object';

  if (!isBranch) {
    return (
      <button
        type="button"
        title={t.routines.copyRefTitle(path)}
        onClick={() => cfg.onCopy(path)}
        style={{ paddingLeft: depth * 12 }}
        className="flex w-full items-baseline gap-1.5 rounded px-1 py-px text-left hover:bg-accent-soft"
      >
        <span className="shrink-0 text-fg">{name}</span>
        <span
          className={cn('truncate', typeof value === 'string' ? 'text-method-get' : 'text-accent')}
        >
          {JSON.stringify(value)}
        </span>
      </button>
    );
  }

  const all: [string, unknown][] = Array.isArray(value)
    ? value.map((v, i) => [String(i), v])
    : Object.entries(value as Record<string, unknown>);
  const cap = Array.isArray(value) ? cfg.maxArray : cfg.maxObject;
  const entries = all.slice(0, cap);

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        style={{ paddingLeft: depth * 12 }}
        className="flex w-full items-center gap-1 rounded px-1 py-px text-left text-muted hover:bg-surface-2"
      >
        <span className="flex w-2 items-center text-subtle">
          {open ? <CaretDownIcon size={8} aria-hidden /> : <CaretRightIcon size={8} aria-hidden />}
        </span>
        <span className="text-fg">{name}</span>
        <span className="text-subtle">
          {Array.isArray(value) ? `[${value.length}]` : `{${all.length}}`}
        </span>
      </button>
      {open && (
        <>
          {entries.map(([key, child]) => (
            <Row
              key={key}
              name={key}
              value={child}
              path={`${path}.${key}`}
              depth={depth + 1}
              cfg={cfg}
            />
          ))}
          {all.length > cap && (
            <p style={{ paddingLeft: (depth + 1) * 12 }} className="px-1 py-px italic text-subtle">
              {t.routines.tree.more(all.length - cap)}
            </p>
          )}
        </>
      )}
    </div>
  );
}

export function JsonTree({
  value,
  rootPath,
  onCopy,
  openDepth = 2,
  maxArray = 30,
  maxObject = 60,
  className,
}: {
  value: unknown;
  rootPath: string;
  onCopy: (path: string) => void;
  openDepth?: number;
  maxArray?: number;
  maxObject?: number;
  className?: string;
}) {
  const cfg: TreeConfig = { onCopy, openDepth, maxArray, maxObject };
  const isBranch = value !== null && typeof value === 'object';
  const entries: [string, unknown][] = isBranch
    ? Array.isArray(value)
      ? value.slice(0, maxArray).map((v, i) => [String(i), v] as [string, unknown])
      : Object.entries(value as Record<string, unknown>).slice(0, maxObject)
    : [];

  return (
    <div
      className={cn(
        'overflow-auto rounded-control border border-border bg-surface-2 p-1.5 font-mono text-[11px] leading-relaxed',
        className ?? 'max-h-64',
      )}
    >
      {isBranch ? (
        entries.map(([key, child]) => (
          <Row key={key} name={key} value={child} path={`${rootPath}.${key}`} depth={0} cfg={cfg} />
        ))
      ) : (
        <Row name="body" value={value} path={rootPath} depth={0} cfg={cfg} />
      )}
    </div>
  );
}
