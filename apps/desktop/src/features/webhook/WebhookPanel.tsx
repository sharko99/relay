import { useEffect, useRef, useState } from 'react';
import { openContextMenu } from '@/design-system/ContextMenu';
import { cn } from '@/design-system/cn';
import { CheckIcon, CopyIcon, RefreshIcon, WebhookIcon } from '@/design-system/icons';
import { JsonTree } from '@/features/routines/JsonTree';
import { tr, useI18n } from '@/i18n';
import { commands, type WebhookCapture, type WebhookConnState } from '@/ipc';
import { useToast } from '@/stores/toast';
import { useWebhook } from '@/stores/webhook';
import {
  bodyAsJson,
  bodyPreview,
  captureSource,
  captureToRequest,
  groupByDay,
  valueAtPath,
} from './captureUtils';

// The webhook listener panel — a primary main-area view (like the canvas).
// One channel URL per workspace; the inbox lists this session's captures,
// newest first. Chrome is select-none (context menus live here); payload
// content opts back in with select-text.

function copyText(text: string, notice: string) {
  void navigator.clipboard.writeText(text).catch(() => {});
  useToast.getState().show({ message: notice }, { durationMs: 2500 });
}

function copyCaptureCurl(capture: WebhookCapture) {
  void commands
    .exportCurl(captureToRequest(capture))
    .then((curl) => copyText(curl, tr().integrations.webhook.curlCopied));
}

function captureMenu(capture: WebhookCapture): Parameters<typeof openContextMenu>[1] {
  const { saveAsRequest, removeCapture } = useWebhook.getState();
  const w = tr().integrations.webhook;
  const json = bodyAsJson(capture);
  return [
    { label: w.saveAsRequest, run: () => void saveAsRequest(capture.id) },
    { label: w.copyAsCurl, run: () => copyCaptureCurl(capture) },
    ...(capture.body != null
      ? [{ label: w.copyBody, run: () => copyText(capture.body ?? '', w.bodyCopied) }]
      : []),
    ...(json != null ? [{ label: w.copyBodyAsJson, run: () => copyText(json, w.jsonCopied) }] : []),
    'separator' as const,
    { label: tr().common.delete, danger: true, run: () => removeCapture(capture.id) },
  ];
}

function statusLabel(status: WebhookConnState): string {
  const w = tr().integrations.webhook;
  const labels: Record<WebhookConnState, string> = {
    idle: w.statusIdle,
    connecting: w.statusConnecting,
    listening: w.statusListening,
    error: w.statusError,
  };
  return labels[status];
}

function StatusDot({ status, className }: { status: WebhookConnState; className?: string }) {
  return (
    <span
      className={cn(
        'size-1.5 shrink-0 rounded-full',
        status === 'listening' && 'animate-pulse bg-status-success',
        status === 'connecting' && 'animate-pulse bg-status-redirect',
        status === 'error' && 'bg-status-server-error',
        status === 'idle' && 'bg-border-strong',
        className,
      )}
    />
  );
}

/** The channel URL as a click-to-copy pill. */
function UrlPill({ url, className }: { url: string; className?: string }) {
  const t = useI18n((s) => s.t);
  return (
    <button
      type="button"
      title={url}
      onClick={() => copyText(url, t.integrations.webhook.urlCopied)}
      className={cn(
        'flex min-w-0 items-center gap-1.5 rounded-control border border-border bg-surface-2 px-2 py-1 font-mono text-[11px] text-fg transition-colors hover:border-border-strong',
        className,
      )}
    >
      <span className="min-w-0 truncate">{url}</span>
      <CopyIcon size={11} aria-hidden className="shrink-0 text-subtle" />
    </button>
  );
}

function CaptureRow({ capture, selected }: { capture: WebhookCapture; selected: boolean }) {
  const select = useWebhook((s) => s.select);
  return (
    <button
      type="button"
      onClick={() => select(capture.id)}
      onContextMenu={(e) => {
        select(capture.id);
        openContextMenu(e, captureMenu(capture));
      }}
      className={cn(
        'flex w-full flex-col gap-0.5 rounded-control px-2.5 py-2 text-left transition-colors',
        selected ? 'bg-accent-soft' : 'hover:bg-surface-2',
      )}
    >
      <span className="flex items-baseline gap-2">
        <span className="min-w-0 truncate text-xs font-medium text-fg">
          {captureSource(capture)}
        </span>
        <span className="ml-auto shrink-0 font-mono text-[10px] tabular-nums text-subtle">
          {new Date(capture.timestamp).toLocaleTimeString(undefined, { hour12: false })}
        </span>
      </span>
      <span className="min-w-0 truncate font-mono text-[10.5px] text-subtle">
        {bodyPreview(capture)}
      </span>
    </button>
  );
}

function KeyValueList({
  title,
  pairs,
}: {
  title: string;
  pairs: { name: string; value: string }[];
}) {
  const t = useI18n((s) => s.t);
  if (pairs.length === 0) return null;
  return (
    <section>
      <h3 className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-subtle">
        {title}
      </h3>
      <div className="flex flex-col font-mono text-[11.5px]">
        {pairs.map((pair, i) => (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: headers can repeat
            key={`${pair.name}-${i}`}
            type="button"
            title={t.integrations.webhook.copyValue}
            onClick={() => copyText(pair.value, t.integrations.webhook.namedCopied(pair.name))}
            className="flex items-baseline gap-2 rounded px-1.5 py-1 text-left hover:bg-accent-soft"
          >
            <span className="shrink-0 text-fg">{pair.name}</span>
            <span className="min-w-0 select-text truncate text-muted">{pair.value}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

/** Quiet copy-with-confirmation icon for the Body heading row. */
function BodyCopy({ text }: { text: string }) {
  const t = useI18n((s) => s.t);
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title={t.integrations.webhook.copyBody}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      className={cn(
        'shrink-0 transition-colors',
        copied ? 'text-status-success' : 'text-subtle hover:text-fg',
      )}
    >
      {copied ? (
        <CheckIcon size={12} weight="bold" aria-hidden />
      ) : (
        <CopyIcon size={12} aria-hidden />
      )}
    </button>
  );
}

function CaptureDetail({ capture }: { capture: WebhookCapture }) {
  const t = useI18n((s) => s.t);
  const saveAsRequest = useWebhook((s) => s.saveAsRequest);
  let json: unknown;
  let parsed = false;
  if (capture.body != null) {
    try {
      json = JSON.parse(capture.body);
      parsed = true;
    } catch {
      // Not JSON — shown raw below.
    }
  }
  // Body-less deliveries reach us as whitespace or as smee's default `{}`.
  const emptyBody =
    capture.body == null ||
    capture.body.trim() === '' ||
    (parsed && json !== null && typeof json === 'object' && Object.keys(json).length === 0);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <span className="min-w-0 truncate text-xs font-medium text-fg">
          {captureSource(capture)}
        </span>
        <span className="shrink-0 font-mono text-[10px] tabular-nums text-subtle">
          {new Date(capture.timestamp).toLocaleString()}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => copyCaptureCurl(capture)}
            className="rounded-control border border-border bg-surface-2 px-2.5 py-1 text-xs text-fg transition-colors hover:border-border-strong"
          >
            {t.integrations.webhook.copyAsCurl}
          </button>
          <button
            type="button"
            onClick={() => void saveAsRequest(capture.id)}
            className="rounded-control bg-accent px-2.5 py-1 text-xs font-semibold text-accent-fg transition-opacity hover:opacity-90"
          >
            {t.integrations.webhook.saveAsRequest}
          </button>
        </div>
      </div>

      <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden p-3">
        <section>
          <div className="mb-1 flex items-center justify-between gap-2">
            <h3 className="flex items-baseline gap-2 text-[10px] font-semibold uppercase tracking-wider text-subtle">
              {t.integrations.webhook.body}
              {capture.contentType && (
                <span className="font-mono text-[10px] normal-case tracking-normal">
                  {capture.contentType}
                </span>
              )}
            </h3>
            {!emptyBody && <BodyCopy text={bodyAsJson(capture) ?? capture.body ?? ''} />}
          </div>
          {emptyBody ? (
            <p className="py-2 text-xs text-subtle">{t.integrations.webhook.noBodyDetail}</p>
          ) : parsed ? (
            <JsonTree
              value={json}
              rootPath=""
              onCopy={(path) => {
                const value = valueAtPath(json, path.replace(/^\./, ''));
                const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
                copyText(text ?? '', t.integrations.webhook.valueCopied);
              }}
              className="max-h-none"
            />
          ) : (
            <pre className="select-text overflow-auto whitespace-pre-wrap rounded-control border border-border bg-surface-2 p-2 font-mono text-[11px] leading-relaxed text-fg">
              {capture.body}
            </pre>
          )}
        </section>
        <KeyValueList title={t.integrations.webhook.headers} pairs={capture.headers} />
        <KeyValueList title={t.integrations.webhook.query} pairs={capture.query} />
      </div>
    </div>
  );
}

/** Centered guidance when the inbox is empty. */
function EmptyInbox() {
  const t = useI18n((s) => s.t);
  const url = useWebhook((s) => s.url);
  const armed = useWebhook((s) => s.armed);
  const status = useWebhook((s) => s.status);
  const arm = useWebhook((s) => s.arm);

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center">
      <WebhookIcon size={28} aria-hidden className="text-subtle" />
      {armed ? (
        <p className="text-sm text-fg">
          {status === 'listening' ? t.integrations.webhook.waiting : statusLabel(status)}
        </p>
      ) : (
        <>
          <p className="text-sm text-fg">{t.integrations.webhook.emptyTitle}</p>
          <p className="max-w-md text-xs text-muted">{t.integrations.webhook.emptyHint}</p>
        </>
      )}
      {url && <UrlPill url={url} className="max-w-md" />}
      {!armed && (
        <button
          type="button"
          onClick={() => void arm()}
          className="rounded-control bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg transition-opacity hover:opacity-90"
        >
          {t.integrations.webhook.startListening}
        </button>
      )}
    </div>
  );
}

export function WebhookPanel() {
  const t = useI18n((s) => s.t);
  const url = useWebhook((s) => s.url);
  const armed = useWebhook((s) => s.armed);
  const status = useWebhook((s) => s.status);
  const statusMessage = useWebhook((s) => s.statusMessage);
  const captures = useWebhook((s) => s.captures);
  const selectedId = useWebhook((s) => s.selectedId);
  const panelRef = useRef<HTMLDivElement>(null);

  const selected = captures.find((c) => c.id === selectedId) ?? null;

  // Arrow-key the inbox whenever focus is anywhere inside the panel (the
  // root is always mounted; the list itself isn't while the inbox is empty).
  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const s = useWebhook.getState();
      if (s.captures.length === 0) return;
      e.preventDefault();
      const index = s.captures.findIndex((c) => c.id === s.selectedId);
      const next =
        e.key === 'ArrowDown' ? Math.min(index + 1, s.captures.length - 1) : Math.max(index - 1, 0);
      s.select(s.captures[next]?.id ?? null);
    };
    el.addEventListener('keydown', onKey);
    return () => el.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div ref={panelRef} className="flex min-h-0 flex-1 select-none flex-col">
      <div className="flex shrink-0 items-center gap-2.5 border-b border-border bg-surface px-3 py-2.5">
        <WebhookIcon size={14} aria-hidden className="shrink-0 text-accent" />
        <span className="shrink-0 text-sm font-medium text-fg">{t.integrations.webhook.title}</span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
          <StatusDot status={armed ? status : 'idle'} />
          <span className="min-w-0 truncate" title={statusMessage ?? undefined}>
            {armed
              ? status === 'error' && statusMessage
                ? statusMessage
                : statusLabel(status)
              : t.integrations.webhook.statusIdle}
          </span>
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {url && <UrlPill url={url} className="max-w-72" />}
          <button
            type="button"
            title={t.integrations.webhook.newChannelUrl}
            onClick={() => void useWebhook.getState().regenerate()}
            className="rounded-control border border-border bg-surface-2 p-1.5 text-muted transition-colors hover:border-border-strong hover:text-fg"
          >
            <RefreshIcon size={12} aria-hidden />
          </button>
          {armed ? (
            <button
              type="button"
              onClick={() => void useWebhook.getState().disarm()}
              className="rounded-control border border-border bg-surface-2 px-3 py-1 text-xs font-medium text-fg transition-colors hover:border-border-strong"
            >
              {t.integrations.webhook.stop}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void useWebhook.getState().arm()}
              className="rounded-control bg-accent px-3 py-1 text-xs font-semibold text-accent-fg transition-opacity hover:opacity-90"
            >
              {t.integrations.webhook.startListening}
            </button>
          )}
        </div>
      </div>

      {captures.length === 0 ? (
        <EmptyInbox />
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="flex w-72 shrink-0 flex-col border-r border-border">
            <div className="flex shrink-0 items-center border-b border-border px-3 py-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-subtle">
                {t.integrations.webhook.inbox(captures.length)}
              </span>
              <button
                type="button"
                onClick={() => useWebhook.getState().clearCaptures()}
                className="ml-auto text-[11px] text-subtle transition-colors hover:text-fg"
              >
                {t.integrations.webhook.clear}
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
              {groupByDay(captures, Date.now()).map((group) => (
                <div key={group.label} className="flex flex-col gap-0.5 pt-2 first:pt-0">
                  <div className="px-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-subtle">
                    {group.label}
                  </div>
                  {group.captures.map((capture) => (
                    <CaptureRow
                      key={capture.id}
                      capture={capture}
                      selected={capture.id === selectedId}
                    />
                  ))}
                </div>
              ))}
            </div>
          </div>
          {selected ? (
            <CaptureDetail capture={selected} />
          ) : (
            <div className="flex flex-1 items-center justify-center">
              <p className="text-xs text-subtle">{t.integrations.webhook.selectCapture}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
