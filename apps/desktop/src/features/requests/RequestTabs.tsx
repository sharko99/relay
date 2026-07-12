import { useState } from 'react';
import { cn } from '@/design-system/cn';
import { CheckIcon } from '@/design-system/icons';
import { VarInput } from '@/design-system/VarInput';
import type { HttpRequest, KeyValue, RequestOptions } from '@/ipc';
import { BodyEditor } from './BodyEditor';
import { KeyValueEditor } from './KeyValueEditor';
import { urlWithParams } from './urlParams';

type Tab = 'params' | 'headers' | 'body' | 'auth' | 'options';

export function RequestTabs({
  requestId,
  request,
  extraVars,
  onChange,
}: {
  requestId: string;
  request: HttpRequest;
  /** Extra `{{…}}` names beyond vault keys (routine step paths). */
  extraVars?: string[];
  onChange: (request: HttpRequest) => void;
}) {
  const [tab, setTab] = useState<Tab>('params');

  const paramCount = request.query.filter((q) => q.name).length;
  const headerCount = request.headers.filter((h) => h.name).length;
  const hasBody = request.body.type !== 'none';
  const o = request.options;
  const tunedOptions =
    o.timeoutMs !== 30_000 ||
    !o.followRedirects ||
    o.maxRedirects !== 10 ||
    !o.verifyTls ||
    !(o.useCookies ?? true);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2">
        <TabButton active={tab === 'params'} onClick={() => setTab('params')} count={paramCount}>
          Params
        </TabButton>
        <TabButton active={tab === 'headers'} onClick={() => setTab('headers')} count={headerCount}>
          Headers
        </TabButton>
        <TabButton active={tab === 'body'} onClick={() => setTab('body')} dot={hasBody}>
          Body
        </TabButton>
        <TabButton active={tab === 'auth'} onClick={() => setTab('auth')}>
          Auth
        </TabButton>
        <TabButton active={tab === 'options'} onClick={() => setTab('options')} dot={tunedOptions}>
          Options
        </TabButton>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {tab === 'params' && (
          <div className="px-3 py-2">
            <KeyValueEditor
              items={request.query}
              extraVars={extraVars}
              onChange={(query) =>
                // Keep the URL's query string mirroring the table, both ways.
                onChange({ ...request, query, url: urlWithParams(request.url, query) })
              }
            />
          </div>
        )}
        {tab === 'headers' && (
          <div className="px-3 py-2">
            <KeyValueEditor
              items={request.headers}
              namePlaceholder="Header"
              extraVars={extraVars}
              warnDuplicates
              isLocked={isAuthManagedHeader}
              onChange={(headers) => onChange({ ...request, headers })}
            />
          </div>
        )}
        {tab === 'body' && (
          <BodyEditor
            requestId={requestId}
            body={request.body}
            extraVars={extraVars}
            onChange={(body) => onChange({ ...request, body })}
          />
        )}
        {tab === 'auth' && (
          <AuthEditor request={request} extraVars={extraVars} onChange={onChange} />
        )}
        {tab === 'options' && <OptionsEditor request={request} onChange={onChange} />}
      </div>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  count,
  dot,
  children,
}: {
  active: boolean;
  onClick: () => void;
  count?: number;
  dot?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'relative px-3 py-2 text-xs font-medium transition-colors',
        active ? 'text-fg' : 'text-muted hover:text-fg',
      )}
    >
      <span className="inline-flex items-center gap-1.5">
        {children}
        {count ? <span className="text-[10px] text-subtle tabular-nums">{count}</span> : null}
        {dot && <span className="size-1.5 rounded-full bg-accent" />}
      </span>
      {active && <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-accent" />}
    </button>
  );
}

// ── Options ───────────────────────────────────────────────────────────────

function OptionsEditor({
  request,
  onChange,
}: {
  request: HttpRequest;
  onChange: (request: HttpRequest) => void;
}) {
  const options = request.options;
  const patch = (next: Partial<RequestOptions>) =>
    onChange({ ...request, options: { ...options, ...next } });

  return (
    <div className="flex max-w-sm flex-col gap-1 px-3 py-3">
      <OptionRow label="Timeout (ms)">
        <NumberField
          value={options.timeoutMs}
          placeholder="none"
          onChange={(timeoutMs) => patch({ timeoutMs })}
        />
      </OptionRow>
      <OptionRow label="Follow redirects">
        <Toggle
          value={options.followRedirects}
          onChange={(followRedirects) => patch({ followRedirects })}
        />
      </OptionRow>
      <OptionRow label="Max redirects" dimmed={!options.followRedirects}>
        <NumberField
          value={options.maxRedirects}
          placeholder="10"
          disabled={!options.followRedirects}
          onChange={(maxRedirects) => patch({ maxRedirects })}
        />
      </OptionRow>
      <OptionRow label="Verify TLS">
        <Toggle value={options.verifyTls} onChange={(verifyTls) => patch({ verifyTls })} />
      </OptionRow>
      <OptionRow label="Cookies">
        <Toggle
          value={options.useCookies ?? true}
          onChange={(useCookies) => patch({ useCookies })}
        />
      </OptionRow>
    </div>
  );
}

function OptionRow({
  label,
  dimmed,
  children,
}: {
  label: string;
  dimmed?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        'flex h-8 items-center justify-between transition-opacity',
        dimmed && 'opacity-50',
      )}
    >
      <span className="text-xs text-fg">{label}</span>
      {children}
    </div>
  );
}

function Toggle({ value, onChange }: { value: boolean; onChange: (value: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      onClick={() => onChange(!value)}
      className={cn(
        'flex size-[18px] items-center justify-center rounded-[5px] border transition-colors',
        value
          ? 'border-accent bg-accent text-accent-fg'
          : 'border-border-strong bg-surface hover:border-accent/50',
      )}
    >
      {value && <CheckIcon size={11} weight="bold" aria-hidden />}
    </button>
  );
}

function NumberField({
  value,
  placeholder,
  disabled,
  onChange,
}: {
  value: number | null;
  placeholder: string;
  disabled?: boolean;
  onChange: (value: number | null) => void;
}) {
  return (
    <input
      value={value ?? ''}
      disabled={disabled}
      inputMode="numeric"
      spellCheck={false}
      placeholder={placeholder}
      onChange={(e) => {
        const text = e.target.value.trim();
        if (text === '') return onChange(null);
        const n = Number(text);
        if (Number.isInteger(n) && n >= 0) onChange(n);
      }}
      className="w-24 rounded-control border border-border bg-surface-2 px-2 py-1 text-right font-mono text-[12px] text-fg placeholder:text-subtle focus-visible:border-accent disabled:opacity-50"
    />
  );
}

// ── Auth ──────────────────────────────────────────────────────────────────
//
// Auth is a convenience layer over the Authorization header: Relay keeps the
// data model honest (a request is just method/url/headers/body) and writes the
// header for you. Editing it here and in Headers stays consistent.

const AUTH_HEADER = 'Authorization';

/** True for the Authorization header the Auth tab owns (bearer/basic). The
 *  Headers tab renders it read-only so it can't be silently disabled there —
 *  same detection as `currentAuth`, so a manual `token …` scheme is untouched. */
export function isAuthManagedHeader(item: KeyValue): boolean {
  return (
    item.name.toLowerCase() === AUTH_HEADER.toLowerCase() &&
    (item.value.startsWith('Bearer ') || item.value.startsWith('Basic '))
  );
}

function currentAuth(headers: KeyValue[]): { kind: 'none' | 'bearer' | 'basic'; raw: string } {
  const h = headers.find((x) => x.name.toLowerCase() === AUTH_HEADER.toLowerCase());
  if (!h) return { kind: 'none', raw: '' };
  if (h.value.startsWith('Bearer ')) return { kind: 'bearer', raw: h.value.slice(7) };
  if (h.value.startsWith('Basic ')) return { kind: 'basic', raw: h.value.slice(6) };
  return { kind: 'none', raw: h.value };
}

function setAuthHeader(headers: KeyValue[], value: string | null): KeyValue[] {
  const without = headers.filter((x) => x.name.toLowerCase() !== AUTH_HEADER.toLowerCase());
  if (value === null) return without;
  return [...without, { name: AUTH_HEADER, value, enabled: true }];
}

type AuthKind = 'none' | 'bearer' | 'basic' | 'apikey';

function AuthEditor({
  request,
  extraVars,
  onChange,
}: {
  request: HttpRequest;
  extraVars?: string[];
  onChange: (request: HttpRequest) => void;
}) {
  const auth = currentAuth(request.headers);
  const [user, setUser] = useState('');
  const [pass, setPass] = useState('');
  // The API key helper is session-local like basic's user/pass: the row it
  // writes is the source of truth, these fields are the convenience over it.
  const [apiKey, setApiKey] = useState({ name: '', value: '', in: 'header' as 'header' | 'query' });
  const [manualKind, setManualKind] = useState<AuthKind | null>(null);
  const kind: AuthKind = manualKind ?? auth.kind;

  const setHeaders = (value: string | null) =>
    onChange({ ...request, headers: setAuthHeader(request.headers, value) });

  /** Rewrite the API key row (dropping any previous one) into headers or query. */
  const writeApiKey = (next: typeof apiKey) => {
    setApiKey(next);
    const strip = (rows: KeyValue[]) =>
      rows.filter(
        (r) => !(apiKey.name && r.name === apiKey.name) && !(next.name && r.name === next.name),
      );
    let headers = strip(request.headers);
    let query = strip(request.query);
    if (next.name) {
      const row: KeyValue = { name: next.name, value: next.value, enabled: true };
      if (next.in === 'query') query = [...query, row];
      else headers = [...headers, row];
    }
    onChange({ ...request, headers, query });
  };

  const selectKind = (k: AuthKind) => {
    setManualKind(k);
    if (k === 'apikey') return; // apikey manages its own rows
    // Leaving apikey: clear any row it wrote.
    if (kind === 'apikey' && apiKey.name) writeApiKey({ ...apiKey, name: '' });
    setHeaders(k === 'none' ? null : k === 'bearer' ? 'Bearer ' : 'Basic ');
  };

  return (
    <div className="flex flex-col gap-3 px-3 py-3">
      <div className="flex gap-1">
        {(['none', 'bearer', 'basic', 'apikey'] as const).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => selectKind(k)}
            className={cn(
              'rounded-pill px-2.5 py-1 text-[11px] font-medium transition-colors',
              k === 'apikey' ? '' : 'capitalize',
              kind === k
                ? 'bg-accent-soft text-accent'
                : 'text-muted hover:bg-surface-2 hover:text-fg',
            )}
          >
            {k === 'apikey' ? 'API Key' : k}
          </button>
        ))}
      </div>

      {kind === 'apikey' && (
        <div className="flex flex-col gap-2">
          <div className="flex gap-2">
            <input
              value={apiKey.name}
              spellCheck={false}
              placeholder="Key (e.g. X-Api-Key)"
              onChange={(e) => writeApiKey({ ...apiKey, name: e.target.value })}
              className="min-w-0 flex-1 rounded-control border border-border bg-surface-2 px-3 py-2 font-mono text-[12.5px] text-fg placeholder:text-subtle focus-visible:border-accent"
            />
            <input
              value={apiKey.value}
              spellCheck={false}
              placeholder="Value"
              onChange={(e) => writeApiKey({ ...apiKey, value: e.target.value })}
              className="min-w-0 flex-1 rounded-control border border-border bg-surface-2 px-3 py-2 font-mono text-[12.5px] text-fg placeholder:text-subtle focus-visible:border-accent"
            />
          </div>
          <div className="flex gap-1">
            {(['header', 'query'] as const).map((where) => (
              <button
                key={where}
                type="button"
                onClick={() => writeApiKey({ ...apiKey, in: where })}
                className={cn(
                  'rounded-control px-2.5 py-1 text-[11px] capitalize transition-colors',
                  apiKey.in === where
                    ? 'bg-accent-soft text-accent'
                    : 'text-muted hover:bg-surface-2 hover:text-fg',
                )}
              >
                {where}
              </button>
            ))}
          </div>
          <p className="text-[11px] text-subtle">
            Added as a {apiKey.in} row; edit or disable it there too.
          </p>
        </div>
      )}

      {kind === 'bearer' && (
        <VarInput
          value={auth.raw}
          spellCheck={false}
          placeholder="Token or {{reference}}"
          allowExtract={false}
          extraSuggestions={extraVars}
          onChange={(v) => setHeaders(`Bearer ${v}`)}
          inputClassName="w-full rounded-control border border-border bg-surface-2 px-3 py-2 font-mono text-[12.5px] text-fg placeholder:text-subtle focus-visible:border-accent"
        />
      )}

      {kind === 'basic' && (
        <div className="flex flex-col gap-2">
          <div className="flex gap-2">
            <input
              value={user}
              placeholder="Username"
              onChange={(e) => {
                setUser(e.target.value);
                setHeaders(`Basic ${btoa(`${e.target.value}:${pass}`)}`);
              }}
              className="min-w-0 flex-1 rounded-control border border-border bg-surface-2 px-3 py-2 text-[12.5px] text-fg placeholder:text-subtle focus-visible:border-accent"
            />
            <input
              value={pass}
              type="password"
              placeholder="Password"
              onChange={(e) => {
                setPass(e.target.value);
                setHeaders(`Basic ${btoa(`${user}:${e.target.value}`)}`);
              }}
              className="min-w-0 flex-1 rounded-control border border-border bg-surface-2 px-3 py-2 text-[12.5px] text-fg placeholder:text-subtle focus-visible:border-accent"
            />
          </div>
          <p className="text-[11px] text-subtle">Encoded into the Authorization header.</p>
        </div>
      )}
    </div>
  );
}
