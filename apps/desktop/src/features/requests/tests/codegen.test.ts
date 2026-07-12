import { describe, expect, it } from 'vitest';
import type { HttpRequest } from '@/ipc';
import { toFetch, toPython } from '../codegen';

function req(overrides: Partial<HttpRequest> = {}): HttpRequest {
  return {
    method: 'GET',
    url: 'https://api.example.com/v1/items?page=1',
    headers: [
      { name: 'Authorization', value: 'Bearer {{token}}', enabled: true },
      { name: 'X-Debug', value: '1', enabled: false },
    ],
    query: [
      { name: 'page', value: '1', enabled: true },
      { name: 'limit', value: '50', enabled: true },
      { name: 'off', value: 'x', enabled: false },
    ],
    body: { type: 'none' },
    options: {
      timeoutMs: 30000,
      followRedirects: true,
      maxRedirects: 10,
      verifyTls: true,
      useCookies: true,
    },
    ...overrides,
  };
}

describe('toFetch', () => {
  it('appends missing query rows, skips disabled rows and headers', () => {
    const code = toFetch(req());
    expect(code).toContain('"https://api.example.com/v1/items?page=1&limit=50"');
    expect(code).toContain('"Authorization": "Bearer {{token}}"');
    expect(code).not.toContain('X-Debug');
    expect(code).not.toContain('off=x');
    expect(code).not.toContain('body:');
  });

  it('adds a content type for JSON bodies unless one is set', () => {
    const code = toFetch(
      req({ method: 'POST', body: { type: 'json', value: { text: '{"a":1}' } } }),
    );
    expect(code).toContain('"Content-Type": "application/json"');
    expect(code).toContain('body: "{\\"a\\":1}"');
  });

  it('renders form bodies as URLSearchParams and multipart as FormData', () => {
    const form = toFetch(
      req({
        method: 'POST',
        body: { type: 'form', value: { fields: [{ name: 'a', value: '1', enabled: true }] } },
      }),
    );
    expect(form).toContain('new URLSearchParams({');
    const multi = toFetch(
      req({
        method: 'POST',
        body: {
          type: 'multipart',
          value: {
            fields: [
              { name: 'file', value: '', filePath: '/tmp/a.pdf', contentType: null, enabled: true },
              { name: 'purpose', value: 'test', filePath: null, contentType: null, enabled: true },
            ],
          },
        },
      }),
    );
    expect(multi).toContain('const form = new FormData();');
    expect(multi).toContain('// /tmp/a.pdf');
    expect(multi).toContain('form.append("purpose", "test");');
  });
});

describe('auth', () => {
  it('bearer/basic/apikey materialize into fetch + python', () => {
    const bearer = toFetch(req({ auth: { type: 'bearer', token: '{{token}}' } }));
    expect(bearer).toContain('"Authorization": "Bearer {{token}}"');
    const apiHeader = toPython(
      req({ auth: { type: 'apiKey', key: 'X-Api-Key', value: 'k', in: 'header' } }),
    );
    expect(apiHeader).toContain('"X-Api-Key": "k"');
    const apiQuery = toFetch(
      req({
        url: 'https://api.example.com/v1/items',
        query: [],
        auth: { type: 'apiKey', key: 'api_key', value: 'k', in: 'query' },
      }),
    );
    expect(apiQuery).toContain('api_key=k');
    const basic = toFetch(req({ auth: { type: 'basic', username: 'u', password: 'p' } }));
    expect(basic).toContain(`"Authorization": "Basic ${btoa('u:p')}"`);
  });
});

describe('toPython', () => {
  it('uses the method helper and carries the timeout', () => {
    const code = toPython(req({ method: 'POST', body: { type: 'json', value: { text: '{}' } } }));
    expect(code).toContain('response = requests.post(');
    expect(code).toContain('timeout=30');
    expect(code).toContain('"Content-Type": "application/json"');
  });

  it('falls back to requests.request for uncommon methods', () => {
    expect(toPython(req({ method: 'PURGE' }))).toContain('requests.request("PURGE", ');
  });

  it('renders multipart as files=', () => {
    const code = toPython(
      req({
        method: 'POST',
        body: {
          type: 'multipart',
          value: {
            fields: [
              { name: 'file', value: '', filePath: '/tmp/a.pdf', contentType: null, enabled: true },
            ],
          },
        },
      }),
    );
    expect(code).toContain('"file": open("/tmp/a.pdf", "rb")');
  });
});
