import { useState } from 'react';
import { cn } from '@/design-system/cn';
import { CheckIcon, LockSimpleIcon } from '@/design-system/icons';
import { VarInput } from '@/design-system/VarInput';
import type { HttpRequest, RequestAuth, RequestOptions } from '@/ipc';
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
        <TabButton
          active={tab === 'auth'}
          onClick={() => setTab('auth')}
          dot={(request.auth?.type ?? 'none') !== 'none'}
        >
          Auth
        </TabButton>
        <TabButton active={tab === 'options'} onClick={() => setTab('options')} dot={tunedOptions}>
          Options
        </TabButton>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {tab === 'params' && (
          <div className="px-3 py-2">
            {(() => {
              const note = authQueryNote(request.auth);
              return note ? <AuthNote note={note} /> : null;
            })()}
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
            {(() => {
              const note = authHeaderNote(request.auth);
              return note ? <AuthNote note={note} /> : null;
            })()}
            <KeyValueEditor
              items={request.headers}
              namePlaceholder="Header"
              extraVars={extraVars}
              warnDuplicates
              onChange={(headers) => onChange({ ...request, headers })}
            />
          </div>
        )}
        {tab === 'body' && (
          <BodyEditor
            requestId={requestId}
            request={request}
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

// Auth is a first-class request field (request.auth), applied to the effective
// header/query only at send time (Rust — src/http/auth.rs). The Headers/Params
// tabs show what it adds as a read-only note, so it can never be silently
// disabled or fight a manually-typed header for the same storage.

type AuthKind = RequestAuth['type'];

/** The header row auth contributes, for the Headers tab's read-only note.
 *  Basic's base64 is done Rust-side at send (after interpolation), so the note
 *  shows the scheme rather than a misleading pre-encoded blob. */
export function authHeaderNote(
  auth: RequestAuth | undefined,
): { name: string; value: string } | null {
  switch (auth?.type) {
    case 'bearer':
      return auth.token ? { name: 'Authorization', value: `Bearer ${auth.token}` } : null;
    case 'basic':
      return auth.username || auth.password
        ? { name: 'Authorization', value: `Basic (${auth.username || '…'} encoded at send)` }
        : null;
    case 'apiKey':
      return auth.in === 'header' && auth.key ? { name: auth.key, value: auth.value } : null;
    default:
      return null;
  }
}

/** The query row auth contributes (api-key in query), for the Params note. */
export function authQueryNote(
  auth: RequestAuth | undefined,
): { name: string; value: string } | null {
  return auth?.type === 'apiKey' && auth.in === 'query' && auth.key
    ? { name: auth.key, value: auth.value }
    : null;
}

/** Read-only row shown in Headers/Params to reveal what auth adds at send. */
function AuthNote({ note }: { note: { name: string; value: string } }) {
  return (
    <div
      className="mb-1 flex items-center gap-2 rounded-control border border-dashed border-border bg-surface-2/50 px-2 py-1.5 font-mono text-[11.5px]"
      title="Added at send from the Auth tab"
    >
      <LockSimpleIcon size={10} aria-hidden className="shrink-0 text-subtle" />
      <span className="shrink-0 text-fg">{note.name}</span>
      <span className="min-w-0 flex-1 truncate text-muted">{note.value}</span>
      <span className="shrink-0 text-[10px] uppercase tracking-wider text-subtle">Auth</span>
    </div>
  );
}

const AUTH_KINDS: [AuthKind, string][] = [
  ['none', 'None'],
  ['bearer', 'Bearer'],
  ['basic', 'Basic'],
  ['apiKey', 'API Key'],
];

/** A blank config for a kind, so switching preserves nothing stale. */
function blankAuth(kind: AuthKind): RequestAuth {
  switch (kind) {
    case 'bearer':
      return { type: 'bearer', token: '' };
    case 'basic':
      return { type: 'basic', username: '', password: '' };
    case 'apiKey':
      return { type: 'apiKey', key: '', value: '', in: 'header' };
    default:
      return { type: 'none' };
  }
}

function AuthEditor({
  request,
  extraVars,
  onChange,
}: {
  request: HttpRequest;
  extraVars?: string[];
  onChange: (request: HttpRequest) => void;
}) {
  const auth: RequestAuth = request.auth ?? { type: 'none' };
  const setAuth = (next: RequestAuth) => onChange({ ...request, auth: next });

  const fieldClass =
    'w-full rounded-control border border-border bg-surface-2 px-3 py-2 font-mono text-[12.5px] text-fg placeholder:text-subtle focus-visible:border-accent';

  return (
    <div className="flex flex-col gap-3 px-3 py-3">
      <div className="flex gap-1">
        {AUTH_KINDS.map(([kind, label]) => (
          <button
            key={kind}
            type="button"
            onClick={() => auth.type !== kind && setAuth(blankAuth(kind))}
            className={cn(
              'rounded-pill px-2.5 py-1 text-[11px] font-medium transition-colors',
              auth.type === kind
                ? 'bg-accent-soft text-accent'
                : 'text-muted hover:bg-surface-2 hover:text-fg',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {auth.type === 'bearer' && (
        <VarInput
          value={auth.token}
          spellCheck={false}
          placeholder="Token or {{reference}}"
          allowExtract={false}
          extraSuggestions={extraVars}
          onChange={(token) => setAuth({ ...auth, token })}
          inputClassName={fieldClass}
        />
      )}

      {auth.type === 'basic' && (
        <div className="flex flex-col gap-2">
          <div className="flex gap-2">
            <VarInput
              value={auth.username}
              spellCheck={false}
              placeholder="Username"
              allowExtract={false}
              extraSuggestions={extraVars}
              onChange={(username) => setAuth({ ...auth, username })}
              className="min-w-0 flex-1"
              inputClassName={cn(fieldClass, 'font-sans')}
            />
            <VarInput
              value={auth.password}
              spellCheck={false}
              placeholder="Password"
              allowExtract={false}
              extraSuggestions={extraVars}
              onChange={(password) => setAuth({ ...auth, password })}
              className="min-w-0 flex-1"
              inputClassName={cn(fieldClass, 'font-sans')}
            />
          </div>
          <p className="text-[11px] text-subtle">Encoded into the Authorization header at send.</p>
        </div>
      )}

      {auth.type === 'apiKey' && (
        <div className="flex flex-col gap-2">
          <div className="flex gap-2">
            <VarInput
              value={auth.key}
              spellCheck={false}
              placeholder="Key (e.g. X-Api-Key)"
              allowExtract={false}
              extraSuggestions={extraVars}
              onChange={(key) => setAuth({ ...auth, key })}
              className="min-w-0 flex-1"
              inputClassName={fieldClass}
            />
            <VarInput
              value={auth.value}
              spellCheck={false}
              placeholder="Value or {{reference}}"
              allowExtract={false}
              extraSuggestions={extraVars}
              onChange={(value) => setAuth({ ...auth, value })}
              className="min-w-0 flex-1"
              inputClassName={fieldClass}
            />
          </div>
          <div className="flex gap-1">
            {(['header', 'query'] as const).map((where) => (
              <button
                key={where}
                type="button"
                onClick={() => setAuth({ ...auth, in: where })}
                className={cn(
                  'rounded-control px-2.5 py-1 text-[11px] capitalize transition-colors',
                  auth.in === where
                    ? 'bg-accent-soft text-accent'
                    : 'text-muted hover:bg-surface-2 hover:text-fg',
                )}
              >
                {where}
              </button>
            ))}
          </div>
          <p className="text-[11px] text-subtle">Sent as a {auth.in} at send time.</p>
        </div>
      )}
    </div>
  );
}
