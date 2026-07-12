import { describe, expect, it } from 'vitest';
import type { KeyValue, RequestAuth } from '@/ipc';
import { duplicateEnabledNames } from '../KeyValueEditor';
import { authHeaderNote, authQueryNote } from '../RequestTabs';

const kv = (name: string, value: string, enabled = true): KeyValue => ({ name, value, enabled });

describe('authHeaderNote', () => {
  it('previews the header auth adds, or nothing when empty', () => {
    expect(authHeaderNote({ type: 'bearer', token: '{{token}}' })).toEqual({
      name: 'Authorization',
      value: 'Bearer {{token}}',
    });
    expect(authHeaderNote({ type: 'bearer', token: '' })).toBeNull();
    expect(authHeaderNote({ type: 'basic', username: 'u', password: 'p' })?.name).toBe(
      'Authorization',
    );
    expect(authHeaderNote({ type: 'apiKey', key: 'X-Api-Key', value: 'k', in: 'header' })).toEqual({
      name: 'X-Api-Key',
      value: 'k',
    });
    expect(authHeaderNote({ type: 'apiKey', key: 'k', value: 'v', in: 'query' })).toBeNull();
    expect(authHeaderNote({ type: 'none' })).toBeNull();
    expect(authHeaderNote(undefined)).toBeNull();
  });
});

describe('authQueryNote', () => {
  it('previews only api-key-in-query', () => {
    expect(authQueryNote({ type: 'apiKey', key: 'api_key', value: 'v', in: 'query' })).toEqual({
      name: 'api_key',
      value: 'v',
    });
    expect(authQueryNote({ type: 'apiKey', key: 'k', value: 'v', in: 'header' })).toBeNull();
    expect(authQueryNote({ type: 'bearer', token: 't' } as RequestAuth)).toBeNull();
    expect(authQueryNote(undefined)).toBeNull();
  });
});

describe('duplicateEnabledNames', () => {
  it('flags case-insensitive repeats among enabled rows only', () => {
    const dupes = duplicateEnabledNames([
      kv('X-Trace', '1'),
      kv('x-trace', '2'),
      kv('Accept', 'json'),
      kv('X-Off', 'a', false),
      kv('X-Off', 'b', false),
    ]);
    expect(dupes).toEqual(new Set(['x-trace']));
  });

  it('ignores blank names and single occurrences', () => {
    expect(duplicateEnabledNames([kv('', 'a'), kv('', 'b'), kv('Solo', 'x')])).toEqual(new Set());
  });
});
