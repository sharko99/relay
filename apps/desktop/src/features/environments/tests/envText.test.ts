import { describe, expect, it } from 'vitest';
import type { Vault } from '@/ipc';
import { applyEnvText, toEnvText } from '../envText';

const DEV = 'v-dev';
const PROD = 'v-prod';

function vault(): Vault {
  return {
    schemaVersion: 1,
    id: 'vault-1',
    name: 'Main',
    variants: [
      { id: DEV, name: 'Development', isDefault: true },
      { id: PROD, name: 'Production', isDefault: false },
    ],
    keys: [
      {
        key: 'API_URL',
        secret: false,
        cells: [
          { variant: DEV, kind: { type: 'value', value: 'http://localhost:3000' } },
          { variant: PROD, kind: { type: 'value', value: 'https://api.example.com' } },
        ],
      },
      {
        key: 'TOKEN',
        secret: true,
        cells: [{ variant: DEV, kind: { type: 'secret' } }],
      },
      {
        key: 'REGION',
        secret: false,
        cells: [{ variant: PROD, kind: { type: 'inherit', from: DEV } }],
      },
    ],
  };
}

describe('toEnvText', () => {
  it('emits only the variant’s literal cells, in key order', () => {
    expect(toEnvText(vault(), DEV)).toBe('API_URL=http://localhost:3000');
    expect(toEnvText(vault(), PROD)).toBe('API_URL=https://api.example.com');
  });
});

describe('applyEnvText', () => {
  it('round-trips unchanged text to the same vault', () => {
    const v = vault();
    expect(applyEnvText(v, DEV, toEnvText(v, DEV))).toEqual(v);
    expect(applyEnvText(v, PROD, toEnvText(v, PROD))).toEqual(v);
  });

  it('updates a value on the edited variant only', () => {
    const next = applyEnvText(vault(), DEV, 'API_URL=http://localhost:4000');
    const key = next.keys.find((k) => k.key === 'API_URL');
    expect(key?.cells).toContainEqual({
      variant: DEV,
      kind: { type: 'value', value: 'http://localhost:4000' },
    });
    expect(key?.cells).toContainEqual({
      variant: PROD,
      kind: { type: 'value', value: 'https://api.example.com' },
    });
  });

  it('a removed line clears the literal cell but keeps the key', () => {
    const next = applyEnvText(vault(), DEV, '');
    const key = next.keys.find((k) => k.key === 'API_URL');
    expect(key).toBeDefined();
    expect(key?.cells.find((c) => c.variant === DEV)).toBeUndefined();
    expect(key?.cells.find((c) => c.variant === PROD)).toBeDefined();
  });

  it('never touches secret keys, even when the text names them', () => {
    const next = applyEnvText(vault(), DEV, 'TOKEN=leaked\nAPI_URL=x');
    const token = next.keys.find((k) => k.key === 'TOKEN');
    expect(token).toEqual(vault().keys[1]);
    expect(next.keys.filter((k) => k.key === 'TOKEN')).toHaveLength(1);
  });

  it('keeps inherit cells that have no line', () => {
    const next = applyEnvText(vault(), PROD, '');
    const region = next.keys.find((k) => k.key === 'REGION');
    expect(region?.cells).toEqual([{ variant: PROD, kind: { type: 'inherit', from: DEV } }]);
  });

  it('a line for an inherit cell replaces it with a literal', () => {
    const next = applyEnvText(vault(), PROD, 'REGION=eu-west-1');
    const region = next.keys.find((k) => k.key === 'REGION');
    expect(region?.cells).toEqual([{ variant: PROD, kind: { type: 'value', value: 'eu-west-1' } }]);
  });

  it('appends unknown keys as plain keys on this variant', () => {
    const next = applyEnvText(vault(), DEV, 'NEW_KEY=abc');
    const key = next.keys.at(-1);
    expect(key).toEqual({
      key: 'NEW_KEY',
      secret: false,
      cells: [{ variant: DEV, kind: { type: 'value', value: 'abc' } }],
    });
  });

  it('skips comments, blanks and malformed lines; tolerates export; last duplicate wins', () => {
    const text = [
      '# comment',
      '',
      'no equals sign',
      '=orphan',
      'export API_URL=first',
      'API_URL=second',
    ].join('\n');
    const next = applyEnvText(vault(), DEV, text);
    const key = next.keys.find((k) => k.key === 'API_URL');
    expect(key?.cells.find((c) => c.variant === DEV)?.kind).toEqual({
      type: 'value',
      value: 'second',
    });
    expect(next.keys).toHaveLength(vault().keys.length);
  });
});
