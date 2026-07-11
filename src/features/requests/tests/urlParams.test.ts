import { describe, expect, it } from 'vitest';
import { mergeParamsFromUrl, paramsFromUrl, urlWithParams } from '../urlParams';

const kv = (name: string, value: string, enabled = true) => ({ name, value, enabled });

describe('urlParams sync', () => {
  it('parses query params from a URL', () => {
    expect(paramsFromUrl('https://x.test/a?b=1&c=hello%20world&flag')).toEqual([
      kv('b', '1'),
      kv('c', 'hello%20world'),
      kv('flag', ''),
    ]);
    expect(paramsFromUrl('https://x.test/a')).toEqual([]);
  });

  it('keeps {{references}} untouched in both directions', () => {
    const url = 'https://{{base_url}}/me?token={{auth_token}}';
    expect(paramsFromUrl(url)).toEqual([kv('token', '{{auth_token}}')]);
    expect(urlWithParams('https://{{base_url}}/me', [kv('token', '{{auth_token}}')])).toBe(url);
  });

  it('writes enabled rows into the URL and drops the rest', () => {
    const url = urlWithParams('https://x.test/a?old=1', [
      kv('b', '1'),
      kv('skip', 'x', false),
      kv('', 'nameless'),
    ]);
    expect(url).toBe('https://x.test/a?b=1');
    expect(urlWithParams('https://x.test/a?old=1', [])).toBe('https://x.test/a');
  });

  it('merges URL edits while preserving disabled rows', () => {
    const existing = [kv('a', '1'), kv('debug', 'true', false)];
    expect(mergeParamsFromUrl(existing, 'https://x.test?b=2&c=3')).toEqual([
      kv('b', '2'),
      kv('c', '3'),
      kv('debug', 'true', false),
    ]);
  });

  it('round-trips: url → params → url', () => {
    const url = 'https://api.github.com/search?q=relay&per_page=10';
    expect(urlWithParams(url, paramsFromUrl(url))).toBe(url);
  });
});
