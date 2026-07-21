import { tr } from '@/i18n';
import type { HttpRequest, RequestBody, WebhookCapture } from '@/ipc';

/**
 * Transport/routing headers stamped by proxies and the channel relay — a
 * replay against your own handler should not carry them. Everything else
 * (content-type, user-agent, provider signature headers) stays.
 */
const DROP_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'accept-encoding',
  'via',
  'cdn-loop',
  'x-forwarded-for',
  'x-forwarded-proto',
  'x-forwarded-host',
  'x-forwarded-port',
  'x-real-ip',
  'cf-connecting-ip',
  'cf-ipcountry',
  'cf-ray',
  'cf-visitor',
  'cf-worker',
  // Stamped by smee.io's Azure front-end (observed live).
  'max-forwards',
  'client-ip',
  'disguised-host',
  'was-default-hostname',
  'x-appservice-proto',
  'x-arr-log-id',
  'x-arr-ssl',
  'x-client-ip',
  'x-client-port',
  'x-forwarded-tlsversion',
  'x-original-url',
  'x-site-deployment-id',
  'x-waws-unencoded-url',
]);

/**
 * A captured webhook as a replayable request: same headers (minus transport
 * noise), query and body — the URL is left empty for the user's own handler.
 */
export function captureToRequest(capture: WebhookCapture): HttpRequest {
  const headers = capture.headers.filter((h) => !DROP_HEADERS.has(h.name.toLowerCase()));
  let body: RequestBody = { type: 'none' };
  if (capture.body != null) {
    body = (capture.contentType ?? '').includes('json')
      ? { type: 'json', value: { text: capture.body } }
      : { type: 'text', value: { text: capture.body, contentType: capture.contentType } };
  }
  return {
    method: 'POST',
    url: '',
    headers,
    query: capture.query,
    body,
    options: { timeoutMs: 30_000, followRedirects: true, maxRedirects: 10, verifyTls: true },
  };
}

/** Well-known provider headers, checked before the user-agent fallback. */
const SOURCE_HEADERS: [header: string, label: string, withValue: boolean][] = [
  ['x-github-event', 'GitHub', true],
  ['stripe-signature', 'Stripe', false],
  ['x-shopify-topic', 'Shopify', true],
  ['x-slack-signature', 'Slack', false],
  ['twilio-signature', 'Twilio', false],
  ['x-gitlab-event', 'GitLab', true],
];

/** A short "who sent this" label for the inbox row. */
export function captureSource(capture: WebhookCapture): string {
  const header = (name: string) =>
    capture.headers.find((h) => h.name.toLowerCase() === name)?.value;
  for (const [name, label, withValue] of SOURCE_HEADERS) {
    const value = header(name);
    if (value !== undefined) return withValue && value ? `${label} · ${value}` : label;
  }
  const agent = header('user-agent');
  if (agent) {
    const product = agent.split(/[/ ]/, 1)[0];
    if (product) return product;
  }
  return tr().integrations.webhook.sourceFallback;
}

/** The body pretty-printed as JSON, or null when it isn't JSON. */
export function bodyAsJson(capture: WebhookCapture): string | null {
  if (capture.body == null) return null;
  try {
    return JSON.stringify(JSON.parse(capture.body), null, 2);
  } catch {
    return null;
  }
}

/** One quiet line of body for the inbox row. */
export function bodyPreview(capture: WebhookCapture, max = 90): string {
  if (capture.body == null) return tr().integrations.webhook.noBody;
  const flat = capture.body.replace(/\s+/g, ' ').trim();
  if (!flat) return tr().integrations.webhook.noBody;
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** Apple-style day heading: Today, else "Sat, Jul 10" (plus year once older). */
export function dayLabel(timestamp: number, now: number): string {
  const day = new Date(timestamp);
  const today = new Date(now);
  if (day.toDateString() === today.toDateString()) return tr().integrations.webhook.today;
  return day.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(day.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** Consecutive same-day runs of a newest-first capture list. */
export function groupByDay(
  captures: WebhookCapture[],
  now: number,
): { label: string; captures: WebhookCapture[] }[] {
  const groups: { label: string; captures: WebhookCapture[] }[] = [];
  for (const capture of captures) {
    const label = dayLabel(capture.timestamp, now);
    const last = groups.at(-1);
    if (last?.label === label) last.captures.push(capture);
    else groups.push({ label, captures: [capture] });
  }
  return groups;
}

/** The value a JsonTree path points at, for click-to-copy on the payload. */
export function valueAtPath(value: unknown, path: string): unknown {
  if (!path) return value;
  let current: unknown = value;
  for (const key of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}
