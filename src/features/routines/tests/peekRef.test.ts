import { describe, expect, it } from 'vitest';
import type { HttpResponse, RunReport, Step, StepRunRecord } from '@/ipc';
import { type PeekContext, peekRef } from '../peekRef';

function response(body: unknown): HttpResponse {
  return {
    status: 200,
    statusText: 'OK',
    httpVersion: 'HTTP/1.1',
    headers: [{ name: 'Content-Type', value: 'application/json' }],
    body: { text: { text: typeof body === 'string' ? body : JSON.stringify(body) } },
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
    durationMs: 215,
    resolvedRequest: null,
    response: null,
    conditionResult: null,
    vars: null,
    outputs: null,
    finishedAt: null,
    ...partial,
  };
}

function ctx(overrides: Partial<PeekContext> = {}): PeekContext {
  return { report: null, steps: [], vault: () => null, ...overrides };
}

function reportOf(steps: StepRunRecord[]): RunReport {
  return { ok: true, error: null, steps };
}

describe('peekRef', () => {
  const getContacts = record({
    slug: 'getContacts',
    response: response({ 'hydra:member': [{ givenName: 'Ada' }], total: 2 }),
  });
  const extractStep = record({
    stepId: 's2',
    slug: 'grabContact',
    vars: [{ name: 'contact', value: '{"givenName":"Ada"}', enabled: true }],
  });

  it('resolves step body paths, braces optional', () => {
    const c = ctx({ report: reportOf([getContacts]) });
    for (const raw of ['getContacts.body.total', '{{ getContacts.body.total }}']) {
      const r = peekRef(raw, c);
      expect(r).toMatchObject({ kind: 'value', source: 'run', value: 2 });
    }
  });

  it('digs arrays and colon keys, and matches slugs case-insensitively', () => {
    const r = peekRef(
      'getcontacts.body.hydra:member.0.givenName',
      ctx({ report: reportOf([getContacts]) }),
    );
    expect(r).toMatchObject({ kind: 'value', value: 'Ada' });
  });

  it('digs JSON-LD @-keys inside extracted vars', () => {
    const rec = record({
      slug: 'grab',
      vars: [{ name: 'contact', value: '{"@id":"/masada/contacts/1"}', enabled: true }],
    });
    const r = peekRef('contact.@id', ctx({ report: reportOf([rec]) }));
    expect(r).toMatchObject({ kind: 'value', value: '/masada/contacts/1' });
  });

  it('resolves status, durationMs, and headers case-insensitively', () => {
    const c = ctx({ report: reportOf([getContacts]) });
    expect(peekRef('getContacts.status', c)).toMatchObject({ value: 200 });
    expect(peekRef('getContacts.durationMs', c)).toMatchObject({ value: 215 });
    expect(peekRef('getContacts.headers.content-type', c)).toMatchObject({
      value: 'application/json',
    });
  });

  it('resolves extracted vars and paths into them', () => {
    const c = ctx({ report: reportOf([extractStep]) });
    expect(peekRef('contact', c)).toMatchObject({ kind: 'value', source: 'var' });
    expect(peekRef('contact.givenName', c)).toMatchObject({ value: 'Ada' });
    expect(peekRef('contact.missing', c)).toEqual({ kind: 'unknown' });
  });

  it('reads `$.` as the last request body', () => {
    const r = peekRef('$.total', ctx({ report: reportOf([getContacts, extractStep]) }));
    expect(r).toMatchObject({ kind: 'value', value: 2 });
  });

  it('resolves input defaults and vault keys (bare names only)', () => {
    const c = ctx({
      config: { inputs: [{ name: 'user', default: 'ada' }] },
      vault: (name) => (name === 'api_base' ? { value: 'https://x', variant: 'Prod' } : null),
    });
    expect(peekRef('inputs.user', c)).toMatchObject({ value: 'ada', source: 'input' });
    expect(peekRef('api_base', c)).toMatchObject({ value: 'https://x', source: 'vault' });
    expect(peekRef('api_base.nested', c)).toEqual({ kind: 'unknown' });
  });

  it('flags secrets without a value', () => {
    expect(peekRef('token', ctx({ vault: () => 'secret' }))).toEqual({ kind: 'secret' });
  });

  it('reports declared-but-unrun producers as pending', () => {
    const steps: Step[] = [
      {
        kind: 'extract',
        id: 'e1',
        name: 'Grab contact',
        captures: [{ var: 'contact', path: 'x.body' }],
      },
    ];
    const r = peekRef('contact.givenName', ctx({ steps }));
    expect(r.kind).toBe('pending');
  });

  it('returns unknown for unresolvable references', () => {
    expect(peekRef('nope.body.x', ctx())).toEqual({ kind: 'unknown' });
  });
});
