import { describe, expect, it } from 'vitest';
import type { HttpRequest } from '@/ipc';
import { vaultifyRequest } from '../vaultify';

function request(partial: Partial<HttpRequest>): HttpRequest {
  return {
    method: 'GET',
    url: 'https://api.test',
    headers: [],
    query: [],
    body: { type: 'none' },
    options: { timeoutMs: null, followRedirects: true, maxRedirects: null, verifyTls: true },
    ...partial,
  };
}

describe('vaultifyRequest', () => {
  it('swaps every field occurrence and counts them', () => {
    const req = request({
      url: 'https://api.test/masada/clubs/1416/members',
      headers: [{ name: 'x-user-club-id', value: '/masada/clubs/1416', enabled: true }],
      body: { type: 'json', value: { text: '{"club":"/masada/clubs/1416"}' } },
    });
    const { request: next, replaced } = vaultifyRequest(req, [
      { key: 'clubId', value: '/masada/clubs/1416' },
    ]);
    expect(replaced).toBe(3);
    expect(next.url).toBe('https://api.test{{clubId}}/members');
    expect(next.headers[0].value).toBe('{{clubId}}');
    if (next.body.type === 'json') expect(next.body.value.text).toBe('{"club":"{{clubId}}"}');
  });

  it('prefers the longest value when literals nest', () => {
    const req = request({ url: 'https://api.test/v1/users' });
    const { request: next, replaced } = vaultifyRequest(req, [
      { key: 'base', value: 'https://api.test' },
      { key: 'baseV1', value: 'https://api.test/v1' },
    ]);
    expect(replaced).toBe(1);
    expect(next.url).toBe('{{baseV1}}/users');
  });

  it('never matches inside an inserted reference', () => {
    // "club" (the shorter literal) also appears inside the longer one — the
    // single-pass match against the original text must not cascade.
    const req = request({ url: 'https://x/clubs/1416' });
    const { request: next } = vaultifyRequest(req, [
      { key: 'clubId', value: '/clubs/1416' },
      { key: 'word', value: 'club' },
    ]);
    expect(next.url).toBe('https://x{{clubId}}');
  });

  it('ignores values too short to be meaningful', () => {
    const req = request({ url: 'https://api.test/eu/1' });
    const { replaced } = vaultifyRequest(req, [
      { key: 'region', value: 'eu' },
      { key: 'one', value: '1' },
    ]);
    expect(replaced).toBe(0);
  });

  it('reports zero for a request with no matches', () => {
    const { replaced, request: next } = vaultifyRequest(request({}), [
      { key: 'clubId', value: '/masada/clubs/1416' },
    ]);
    expect(replaced).toBe(0);
    expect(next.url).toBe('https://api.test');
  });
});
