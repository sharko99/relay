import { describe, expect, it } from 'vitest';
import { inferFromText, inferJson, typeAtPath } from '../inferTypes';
import type { TypeDecl } from '../ir';

const str: TypeDecl = { kind: 'primitive', name: 'string' };
const num: TypeDecl = { kind: 'primitive', name: 'number' };

describe('inferJson', () => {
  it('infers primitives and nesting', () => {
    expect(inferJson(['x'])).toEqual(str);
    expect(inferJson([{ user: { id: 1 } }])).toEqual({
      kind: 'object',
      fields: [
        {
          name: 'user',
          type: { kind: 'object', fields: [{ name: 'id', type: num, optional: false }] },
          optional: false,
        },
      ],
    });
  });

  it('merges array elements, widening missing keys to optional', () => {
    const t = inferJson([[{ id: 1 }, { id: 2, tag: 'a' }]]);
    expect(t).toEqual({
      kind: 'array',
      element: {
        kind: 'object',
        fields: [
          { name: 'id', type: num, optional: false },
          { name: 'tag', type: str, optional: true },
        ],
      },
    });
  });

  it('merges across samples the same way', () => {
    const t = inferJson([{ id: 1 }, { id: 1, name: 'x' }]);
    expect(t).toEqual({
      kind: 'object',
      fields: [
        { name: 'id', type: num, optional: false },
        { name: 'name', type: str, optional: true },
      ],
    });
  });

  it('unions conflicting primitives and keeps null distinct', () => {
    expect(inferJson([1, 'x'])).toEqual({ kind: 'union', members: [num, str] });
    expect(inferJson([{ a: null }, { a: 1 }])).toEqual({
      kind: 'object',
      fields: [
        {
          name: 'a',
          type: { kind: 'union', members: [{ kind: 'primitive', name: 'null' }, num] },
          optional: false,
        },
      ],
    });
  });

  it('types empty arrays and empty samples as unknown', () => {
    expect(inferJson([[]])).toEqual({ kind: 'array', element: { kind: 'unknown' } });
    expect(inferJson([])).toEqual({ kind: 'unknown' });
  });

  it('caps runaway depth', () => {
    let deep: unknown = 'leaf';
    for (let i = 0; i < 20; i++) deep = { next: deep };
    const t = inferJson([deep]);
    let cur = t;
    let depth = 0;
    while (cur.kind === 'object') {
      cur = cur.fields[0].type;
      depth++;
    }
    expect(cur.kind).toBe('unknown');
    expect(depth).toBeLessThan(12);
  });
});

describe('typeAtPath', () => {
  const decl = inferJson([{ items: [{ id: 1, meta: { tag: 'x' } }] }]);

  it('walks objects, arrays by index, and nested fields', () => {
    expect(typeAtPath(decl, ['items'])?.kind).toBe('array');
    expect(typeAtPath(decl, ['items', '0', 'id'])).toEqual(num);
    expect(typeAtPath(decl, ['items', '2', 'meta', 'tag'])).toEqual(str);
  });

  it('returns null when the type cannot guarantee the path', () => {
    expect(typeAtPath(decl, ['missing'])).toBeNull();
    expect(typeAtPath(decl, ['items', 'id'])).toBeNull();
    expect(typeAtPath({ kind: 'unknown' }, ['x'])).toBeNull();
  });

  it('resolves through a union when exactly one member matches', () => {
    const u = inferJson([{ a: 1 }, 'text']);
    expect(typeAtPath(u, ['a'])).toEqual(num);
  });
});

describe('inferFromText', () => {
  it('parses JSON and falls back to string', () => {
    expect(inferFromText('{"a":1}')).toEqual({
      kind: 'object',
      fields: [{ name: 'a', type: num, optional: false }],
    });
    expect(inferFromText('plain text')).toEqual(str);
  });
});
