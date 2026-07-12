import { describe, expect, it } from 'vitest';
import type { KeyValue } from '@/ipc';
import { duplicateEnabledNames } from '../KeyValueEditor';
import { isAuthManagedHeader } from '../RequestTabs';

const kv = (name: string, value: string, enabled = true): KeyValue => ({ name, value, enabled });

describe('isAuthManagedHeader', () => {
  it('locks the Authorization header the Auth tab owns (bearer/basic, any case)', () => {
    expect(isAuthManagedHeader(kv('Authorization', 'Bearer {{token}}'))).toBe(true);
    expect(isAuthManagedHeader(kv('authorization', 'Basic abc'))).toBe(true);
    expect(isAuthManagedHeader(kv('Authorization', 'Bearer '))).toBe(true); // empty token
  });

  it('leaves other schemes and headers editable', () => {
    expect(isAuthManagedHeader(kv('Authorization', 'token ghp_x'))).toBe(false); // GitHub scheme
    expect(isAuthManagedHeader(kv('X-Api-Key', 'abc'))).toBe(false);
    expect(isAuthManagedHeader(kv('Content-Type', 'application/json'))).toBe(false);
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
