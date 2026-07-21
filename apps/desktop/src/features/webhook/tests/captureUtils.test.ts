import { describe, expect, it } from 'vitest';
import { en } from '@/i18n/en';
import type { WebhookCapture } from '@/ipc';
import {
  bodyAsJson,
  bodyPreview,
  captureSource,
  captureToRequest,
  dayLabel,
  groupByDay,
  valueAtPath,
} from '../captureUtils';

function capture(overrides: Partial<WebhookCapture> = {}): WebhookCapture {
  return {
    id: 'c1',
    timestamp: 1_720_000_000_000,
    headers: [
      { name: 'host', value: 'smee.io', enabled: true },
      { name: 'content-type', value: 'application/json', enabled: true },
      { name: 'x-github-event', value: 'push', enabled: true },
      { name: 'x-forwarded-for', value: '10.0.0.1', enabled: true },
      { name: 'content-length', value: '42', enabled: true },
      { name: 'x-arr-log-id', value: 'azure-junk', enabled: true },
      { name: 'disguised-host', value: 'smee.io', enabled: true },
    ],
    query: [{ name: 'token', value: 't1', enabled: true }],
    body: '{"action":"opened"}',
    contentType: 'application/json',
    ...overrides,
  };
}

describe('captureToRequest', () => {
  it('drops transport headers, keeps provider ones, leaves the URL to fill in', () => {
    const req = captureToRequest(capture());
    const names = req.headers.map((h) => h.name);
    expect(names).toContain('content-type');
    expect(names).toContain('x-github-event');
    expect(names).not.toContain('host');
    expect(names).not.toContain('x-forwarded-for');
    expect(names).not.toContain('content-length');
    expect(names).not.toContain('x-arr-log-id');
    expect(names).not.toContain('disguised-host');
    expect(req.method).toBe('POST');
    expect(req.url).toBe('');
    expect(req.query).toEqual([{ name: 'token', value: 't1', enabled: true }]);
  });

  it('maps a JSON body to the json body kind', () => {
    const req = captureToRequest(capture());
    expect(req.body).toEqual({ type: 'json', value: { text: '{"action":"opened"}' } });
  });

  it('maps a non-JSON body to text with its content type', () => {
    const req = captureToRequest(
      capture({ body: 'a=1&b=2', contentType: 'application/x-www-form-urlencoded' }),
    );
    expect(req.body).toEqual({
      type: 'text',
      value: { text: 'a=1&b=2', contentType: 'application/x-www-form-urlencoded' },
    });
  });

  it('maps a missing body to none', () => {
    const req = captureToRequest(capture({ body: null, contentType: null }));
    expect(req.body).toEqual({ type: 'none' });
  });
});

describe('captureSource', () => {
  it('labels known providers, with the event topic when it carries one', () => {
    expect(captureSource(capture())).toBe('GitHub · push');
    expect(
      captureSource(
        capture({ headers: [{ name: 'Stripe-Signature', value: 'sig', enabled: true }] }),
      ),
    ).toBe('Stripe');
  });

  it('falls back to the user-agent product, then a generic label', () => {
    expect(
      captureSource(
        capture({
          headers: [
            { name: 'user-agent', value: 'Framer/2.0 (+https://framer.com)', enabled: true },
          ],
        }),
      ),
    ).toBe('Framer');
    expect(captureSource(capture({ headers: [] }))).toBe(en.integrations.webhook.sourceFallback);
  });
});

describe('bodyPreview', () => {
  it('flattens whitespace and truncates', () => {
    expect(bodyPreview(capture({ body: '{\n  "a": 1\n}' }))).toBe('{ "a": 1 }');
    expect(bodyPreview(capture({ body: `{"k":"${'x'.repeat(200)}"}` }))).toHaveLength(91);
    expect(bodyPreview(capture({ body: null }))).toBe(en.integrations.webhook.noBody);
    expect(bodyPreview(capture({ body: '   ' }))).toBe(en.integrations.webhook.noBody);
  });
});

describe('bodyAsJson', () => {
  it('pretty-prints JSON bodies and rejects the rest', () => {
    expect(bodyAsJson(capture({ body: '{"a":1}' }))).toBe('{\n  "a": 1\n}');
    expect(bodyAsJson(capture({ body: 'a=1&b=2' }))).toBeNull();
    expect(bodyAsJson(capture({ body: null }))).toBeNull();
  });
});

describe('groupByDay', () => {
  const HOUR = 3_600_000;
  const now = new Date(2026, 6, 11, 12).getTime(); // local noon, Jul 11 2026

  it('labels today and splits by calendar day, keeping order', () => {
    const captures = [
      capture({ id: 'a', timestamp: now - HOUR }),
      capture({ id: 'b', timestamp: now - 26 * HOUR }),
      capture({ id: 'c', timestamp: now - 27 * HOUR }),
    ];
    const groups = groupByDay(captures, now);
    expect(groups).toHaveLength(2);
    expect(groups[0].label).toBe(en.integrations.webhook.today);
    expect(groups[0].captures.map((c) => c.id)).toEqual(['a']);
    expect(groups[1].captures.map((c) => c.id)).toEqual(['b', 'c']);
    expect(groups[1].label).toBe(
      new Date(now - 26 * HOUR).toLocaleDateString(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
      }),
    );
  });

  it('adds the year for older years', () => {
    expect(dayLabel(new Date(2025, 0, 5, 12).getTime(), now)).toContain('2025');
  });
});

describe('valueAtPath', () => {
  const body = { a: { b: [{ c: 7 }] }, s: 'str' };
  it('walks dot paths through objects and arrays', () => {
    expect(valueAtPath(body, 'a.b.0.c')).toBe(7);
    expect(valueAtPath(body, 's')).toBe('str');
    expect(valueAtPath(body, '')).toBe(body);
    expect(valueAtPath(body, 'a.missing.deep')).toBeUndefined();
    expect(valueAtPath('scalar', 'a')).toBeUndefined();
  });
});
