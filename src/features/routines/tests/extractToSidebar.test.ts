import { describe, expect, it } from 'vitest';
import type { HttpRequest, HttpResponse, RunReport, StepRunRecord } from '@/ipc';
import { resolveRequestForExtraction } from '../extractToSidebar';

function response(body: unknown): HttpResponse {
  return {
    status: 200,
    statusText: 'OK',
    httpVersion: 'HTTP/1.1',
    headers: [{ name: 'Content-Type', value: 'application/json' }],
    body: { text: { text: JSON.stringify(body) } },
    sizeBytes: 0,
    truncated: false,
    finalUrl: 'https://api.test',
    redirected: false,
    timing: { dnsMs: null, tcpMs: null, tlsMs: null, ttfbMs: 5, downloadMs: 5, totalMs: 10 },
  };
}

function record(partial: Partial<StepRunRecord>): StepRunRecord {
  return {
    stepId: 's1',
    slug: 'step',
    state: 'succeeded',
    detail: null,
    durationMs: 10,
    resolvedRequest: null,
    response: null,
    conditionResult: null,
    vars: null,
    outputs: null,
    finishedAt: null,
    ...partial,
  };
}

function request(url: string): HttpRequest {
  return {
    method: 'GET',
    url,
    headers: [],
    query: [],
    body: { type: 'none' },
    options: { timeoutMs: null, followRedirects: true, maxRedirects: null, verifyTls: true },
  };
}

describe('resolveRequestForExtraction', () => {
  const report: RunReport = {
    ok: true,
    error: null,
    steps: [
      record({
        slug: 'getContacts',
        response: response({ 'hydra:member': [{ '@id': '/contacts/1' }] }),
      }),
    ],
  };

  it('interpolates colon and @ keys — same grammar as every other site', () => {
    const { request: resolved, unresolved } = resolveRequestForExtraction(
      request('https://api.test{{getContacts.body.hydra:member.0.@id}}'),
      report,
      undefined,
    );
    expect(resolved.url).toBe('https://api.test/contacts/1');
    expect(unresolved).toEqual([]);
  });

  it('reports unresolvable references instead of dropping them', () => {
    const { request: resolved, unresolved } = resolveRequestForExtraction(
      request('https://api.test/{{missing.body.x}}'),
      report,
      undefined,
    );
    expect(resolved.url).toBe('https://api.test/{{missing.body.x}}');
    expect(unresolved).toEqual(['{{missing.body.x}}']);
  });
});
