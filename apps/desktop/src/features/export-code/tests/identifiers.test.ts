import { describe, expect, it } from 'vitest';
import { camelIdent, IdentPool, kebab, pascal, screamingSnake } from '../identifiers';

describe('camelIdent', () => {
  it('camelCases like the reference slugify', () => {
    expect(camelIdent('Get profile')).toBe('getProfile');
    expect(camelIdent('Create OAuth Token')).toBe('createOauthToken');
  });

  it('escapes reserved words and leading digits', () => {
    expect(camelIdent('delete')).toBe('delete_');
    expect(camelIdent('new')).toBe('new_');
    expect(camelIdent('2 Fast')).toBe('_2Fast');
  });

  it('falls back for names with no usable characters', () => {
    expect(camelIdent('***', 'value')).toBe('value');
  });
});

describe('pascal', () => {
  it('capitalizes and survives digit-led names', () => {
    expect(pascal('get profile')).toBe('GetProfile');
    expect(pascal('2 fast')).toBe('2Fast');
  });
});

describe('screamingSnake', () => {
  it('splits camelCase and separators', () => {
    expect(screamingSnake('apiKey')).toBe('API_KEY');
    expect(screamingSnake('base-url')).toBe('BASE_URL');
    expect(screamingSnake('TOKEN')).toBe('TOKEN');
  });

  it('guards digit-led and empty names', () => {
    expect(screamingSnake('2fa_code')).toBe('_2FA_CODE');
    expect(screamingSnake('$$$')).toBe('VAR');
  });
});

describe('kebab', () => {
  it('builds file stems', () => {
    expect(kebab('Checkout Flow')).toBe('checkout-flow');
    expect(kebab('***')).toBe('export');
  });
});

describe('IdentPool', () => {
  it('suffixes duplicates', () => {
    const pool = new IdentPool(['env']);
    expect(pool.claim('login')).toBe('login');
    expect(pool.claim('login')).toBe('login2');
    expect(pool.claim('login')).toBe('login3');
    expect(pool.claim('env')).toBe('env2');
  });
});
