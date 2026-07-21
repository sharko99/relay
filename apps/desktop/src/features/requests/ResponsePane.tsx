import { useEffect, useMemo, useState } from 'react';
import { openContextMenu } from '@/design-system/ContextMenu';
import { cn } from '@/design-system/cn';
import { CheckIcon as PhCheckIcon, CopyIcon as PhCopyIcon } from '@/design-system/icons';
import { StatusBadge } from '@/design-system/StatusBadge';
import { tr, useI18n } from '@/i18n';
import type { HistoryEntry, HttpRequest, HttpResponse, KeyValue, ResponseBody } from '@/ipc';
import { useToast } from '@/stores/toast';
import { HistoryMenu } from './HistoryMenu';

type BodyKind = 'empty' | 'binary' | 'json' | 'text';

function formatBody(body: ResponseBody): { text: string; kind: BodyKind } {
  if (body === 'empty') return { text: '', kind: 'empty' };
  if ('binary' in body) return { text: '', kind: 'binary' };
  const raw = body.text.text;
  try {
    return { text: JSON.stringify(JSON.parse(raw), null, 2), kind: 'json' };
  } catch {
    return { text: raw, kind: 'text' };
  }
}

// ── JSON highlighting ────────────────────────────────────────────────────────
//
// A static highlighted <pre> instead of a read-only CodeMirror: CodeMirror
// virtualizes long documents, which would break native selection and ⌘A.
// Colors mirror the request editor's highlight style.

/** Above this size, skip highlighting to keep rendering instant. */
const HIGHLIGHT_LIMIT = 500_000;

const JSON_TOKEN =
  /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],:])/g;

export function highlightJson(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const m of text.matchAll(JSON_TOKEN)) {
    const idx = m.index ?? 0;
    if (idx > last) nodes.push(text.slice(last, idx));
    if (m[1] !== undefined) {
      // A string is a property key when a colon follows it.
      nodes.push(
        <span key={key++} className={m[2] ? 'text-fg' : 'text-method-get'}>
          {m[1]}
        </span>,
      );
      if (m[2] !== undefined) {
        nodes.push(
          <span key={key++} className="text-subtle">
            {m[2]}
          </span>,
        );
      }
    } else if (m[3] !== undefined || m[4] !== undefined) {
      nodes.push(
        <span key={key++} className="text-accent">
          {m[3] ?? m[4]}
        </span>,
      );
    } else if (m[5] !== undefined) {
      nodes.push(
        <span key={key++} className="text-subtle">
          {m[5]}
        </span>,
      );
    }
    last = idx + m[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function ResponsePane({
  response,
  error,
  sending,
  stopped,
  requestId,
  onRestore,
}: {
  response: HttpResponse | null;
  error: string | null;
  sending: boolean;
  stopped: boolean;
  requestId: string;
  onRestore: (request: HttpRequest) => void;
}) {
  const t = useI18n((s) => s.t);
  const [viewed, setViewed] = useState<HistoryEntry | null>(null);
  const [tab, setTab] = useState<'body' | 'headers'>('body');

  // A new live response (or switching request) drops back to "latest".
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on live change
  useEffect(() => setViewed(null), [response, requestId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on request switch
  useEffect(() => setTab('body'), [requestId]);

  const shown = viewed?.response ?? response;
  const body = useMemo(() => (shown ? formatBody(shown.body) : null), [shown]);
  const contentType =
    shown?.headers
      .find((h) => h.name.toLowerCase() === 'content-type')
      ?.value.split(';')[0]
      .trim()
      .toLowerCase() ?? null;
  // Binary images render inline; anything else binary stays a label (the
  // meta bar already shows the size). Truncated bodies would be broken images.
  const imageSrc =
    shown && typeof shown.body === 'object' && 'binary' in shown.body
      ? contentType?.startsWith('image/') && !shown.truncated
        ? `data:${contentType};base64,${shown.body.binary.base64}`
        : null
      : null;
  const kindLabels: Record<BodyKind, string> = {
    empty: t.requests.response.noBody,
    binary: t.requests.response.binary,
    json: 'JSON',
    text: t.requests.response.text,
  };
  const bodyLabel =
    body?.kind === 'binary' && contentType
      ? `${t.requests.response.binary} · ${contentType}`
      : body
        ? kindLabels[body.kind]
        : undefined;
  const rendered = useMemo(() => {
    if (!body?.text) return null;
    return body.kind === 'json' && body.text.length <= HIGHLIGHT_LIMIT
      ? highlightJson(body.text)
      : body.text;
  }, [body]);

  return (
    <section className="flex min-h-0 flex-1 flex-col bg-bg">
      <div className="flex h-9 shrink-0 items-center gap-4 border-b border-border px-3">
        {shown ? (
          <>
            <StatusBadge status={shown.status} statusText={shown.statusText} />
            <Metric
              label={t.requests.response.time}
              value={`${Math.round(shown.timing.totalMs)} ms`}
            />
            <Metric label={t.requests.response.size} value={formatSize(shown.sizeBytes)} />
            <div className="ml-auto flex items-center gap-1">
              <TabButton active={tab === 'body'} onClick={() => setTab('body')}>
                {t.requests.response.body}
              </TabButton>
              <TabButton active={tab === 'headers'} onClick={() => setTab('headers')}>
                {t.requests.response.headers}
              </TabButton>
            </div>
            <span className="font-mono text-[11px] text-subtle">{shown.httpVersion}</span>
          </>
        ) : (
          <span className="text-xs text-subtle">{t.requests.response.title}</span>
        )}
        <div className={shown ? '' : 'ml-auto'}>
          <HistoryMenu requestId={requestId} onView={setViewed} />
        </div>
      </div>

      {viewed && (
        <div className="flex shrink-0 items-center gap-3 border-b border-border bg-accent-soft px-3 py-1.5 text-[11px]">
          <span className="text-accent">
            {t.requests.response.viewingSaved(new Date(viewed.ts).toLocaleString())}
          </span>
          <button
            type="button"
            onClick={() => onRestore(viewed.request)}
            className="ml-auto rounded-control px-2 py-0.5 text-muted hover:bg-surface-2 hover:text-fg"
          >
            {t.requests.response.restoreRequest}
          </button>
          <button
            type="button"
            onClick={() => setViewed(null)}
            className="rounded-control px-2 py-0.5 text-muted hover:bg-surface-2 hover:text-fg"
          >
            {t.requests.response.backToLatest}
          </button>
        </div>
      )}

      <div
        className="relative min-h-0 flex-1"
        onContextMenu={(e) => {
          if (tab !== 'body' || !body?.text) return;
          const selection = window.getSelection()?.toString();
          openContextMenu(e, [
            ...(selection
              ? [
                  {
                    label: t.requests.response.copySelection,
                    hint: '⌘C',
                    run: () => void navigator.clipboard.writeText(selection),
                  },
                ]
              : []),
            {
              label: t.requests.response.copyBody,
              run: () => void navigator.clipboard.writeText(body.text),
            },
          ]);
        }}
      >
        {!sending && tab === 'body' && body?.text && <CopyButton text={body.text} />}
        <div className="h-full overflow-auto">
          {sending && <Centered>{t.requests.response.sending}</Centered>}
          {!sending && error && !viewed && (
            <div className="m-3 rounded-card border border-status-server-error/30 bg-status-server-error/5 p-3">
              <p className="font-mono text-xs text-status-server-error">{error}</p>
            </div>
          )}
          {!sending && !error && !shown && stopped && (
            <Centered>{t.requests.response.stopped}</Centered>
          )}
          {!sending && !error && !shown && !stopped && (
            <Centered>
              {t.requests.response.pressToSendBefore} <Kbd>⌘↵</Kbd>{' '}
              {t.requests.response.pressToSendAfter}
            </Centered>
          )}
          {!sending && shown && tab === 'headers' && <HeadersList headers={shown.headers} />}
          {!sending && shown && tab === 'body' && body && imageSrc && (
            <div className="flex justify-center p-3">
              <img
                src={imageSrc}
                alt={t.requests.response.imageAlt}
                className="max-w-full rounded-control border border-border"
              />
            </div>
          )}
          {!sending && shown && tab === 'body' && body && !imageSrc && (
            <pre
              data-response-body
              className="whitespace-pre-wrap break-words p-3 font-mono text-[12.5px] leading-relaxed text-fg"
            >
              {rendered ?? <span className="text-subtle">{bodyLabel}</span>}
            </pre>
          )}
        </div>
      </div>
    </section>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'rounded-control px-2 py-0.5 text-[11px] transition-colors',
        active ? 'bg-surface-2 text-fg' : 'text-subtle hover:text-fg',
      )}
    >
      {children}
    </button>
  );
}

/** Response headers, one copy-on-click row per header. */
function HeadersList({ headers }: { headers: KeyValue[] }) {
  const t = useI18n((s) => s.t);
  return (
    <div className="flex flex-col p-2 font-mono text-[11.5px]">
      {headers.map((h, i) => (
        <button
          // biome-ignore lint/suspicious/noArrayIndexKey: headers can repeat
          key={`${h.name}-${i}`}
          type="button"
          title={t.requests.response.copyValue}
          onClick={() => {
            void navigator.clipboard.writeText(h.value).catch(() => {});
            useToast
              .getState()
              .show({ message: tr().requests.response.headerCopied(h.name) }, { durationMs: 2500 });
          }}
          className="flex items-baseline gap-2 rounded px-1.5 py-1 text-left hover:bg-accent-soft"
        >
          <span className="shrink-0 text-fg">{h.name}</span>
          <span className="min-w-0 select-text truncate text-muted">{h.value}</span>
        </button>
      ))}
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const t = useI18n((s) => s.t);
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title={t.requests.response.copyResponse}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      className={cn(
        'absolute right-3 top-2 z-10 rounded-control border border-border bg-surface/85 p-1.5 backdrop-blur transition-colors',
        copied ? 'text-status-success' : 'text-muted hover:text-fg',
      )}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </button>
  );
}

function CopyIcon() {
  return <PhCopyIcon size={13} aria-hidden />;
}

function CheckIcon() {
  return <PhCheckIcon size={13} weight="bold" aria-hidden />;
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <span className="font-mono text-[11px] text-muted">
      <span className="text-subtle">{label} </span>
      {value}
    </span>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center gap-1.5 text-sm text-subtle">
      {children}
    </div>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-muted">
      {children}
    </kbd>
  );
}
