import { describe, expect, it } from 'vitest';
import { en } from '@/i18n/en';
import { urlHint } from '../urlValidation';

describe('urlHint', () => {
  it('stays silent on valid, empty, and unjudgeable input', () => {
    expect(urlHint('https://api.example.com/v1/users')).toBeNull();
    expect(urlHint('http://localhost:3000/health?q=1')).toBeNull();
    expect(urlHint('')).toBeNull();
    expect(urlHint('   ')).toBeNull();
    // Templated URLs resolve at send time — never flagged.
    expect(urlHint('{{base_url}}/json')).toBeNull();
    expect(urlHint('https://api.example.com/{{login.body.id}}')).toBeNull();
  });

  it('flags a space that breaks parsing (e.g. a method pasted in)', () => {
    expect(urlHint('GET https://certauth.cryptomix.com/json/')).toBe(en.requests.bar.hintSpaces);
    expect(urlHint('https ://api.example.com')).toBe(en.requests.bar.hintSpaces);
  });

  it('tolerates a space the URL parser can encode (path/query)', () => {
    // The engine sends this fine (the space is percent-encoded), so no hint.
    expect(urlHint('https://api.example.com/a b')).toBeNull();
  });

  it('flags a missing scheme', () => {
    expect(urlHint('api.example.com/v1')).toBe(en.requests.bar.hintScheme);
    expect(urlHint('example.com')).toBe(en.requests.bar.hintScheme);
  });

  it('flags an otherwise unparseable URL', () => {
    expect(urlHint('https://')).toBe(en.requests.bar.hintInvalid);
  });
});
