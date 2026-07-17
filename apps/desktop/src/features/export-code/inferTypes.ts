import type { TypeDecl, TypeField } from './ir';

// JSON samples → TypeDecl. Types are inferred from real run data (cached
// responses, extracted vars), so they describe what the API actually
// returned — merging several samples widens optionality and unions.

const MAX_DEPTH = 8;
/** Total field budget per inference, so a huge payload can't explode types. */
const MAX_FIELDS = 800;

export const UNKNOWN: TypeDecl = { kind: 'unknown' };

export function inferJson(samples: unknown[]): TypeDecl {
  if (samples.length === 0) return UNKNOWN;
  const budget = { left: MAX_FIELDS };
  return samples.map((s) => inferOne(s, MAX_DEPTH, budget)).reduce((acc, t) => mergeTypes(acc, t));
}

function inferOne(value: unknown, depth: number, budget: { left: number }): TypeDecl {
  if (depth <= 0 || budget.left <= 0) return UNKNOWN;
  if (value === null) return { kind: 'primitive', name: 'null' };
  switch (typeof value) {
    case 'string':
      return { kind: 'primitive', name: 'string' };
    case 'number':
      return { kind: 'primitive', name: 'number' };
    case 'boolean':
      return { kind: 'primitive', name: 'boolean' };
    case 'object': {
      if (Array.isArray(value)) {
        if (value.length === 0) return { kind: 'array', element: UNKNOWN };
        const element = value
          .map((v) => inferOne(v, depth - 1, budget))
          .reduce((acc, t) => mergeTypes(acc, t));
        return { kind: 'array', element };
      }
      const fields: TypeField[] = [];
      for (const [name, child] of Object.entries(value)) {
        if (budget.left-- <= 0) break;
        fields.push({ name, type: inferOne(child, depth - 1, budget), optional: false });
      }
      return { kind: 'object', fields };
    }
    default:
      return UNKNOWN;
  }
}

/** Widening merge: same-shape types unify, objects union their fields
 *  (one-sided keys go optional), the rest becomes a union. */
export function mergeTypes(a: TypeDecl, b: TypeDecl): TypeDecl {
  if (a.kind === 'unknown') return b.kind === 'unknown' ? a : b;
  if (b.kind === 'unknown') return a;
  if (a.kind === 'primitive' && b.kind === 'primitive') {
    return a.name === b.name ? a : union([a, b]);
  }
  if (a.kind === 'array' && b.kind === 'array') {
    return { kind: 'array', element: mergeTypes(a.element, b.element) };
  }
  if (a.kind === 'object' && b.kind === 'object') {
    const byName = new Map(a.fields.map((f) => [f.name, f]));
    const fields: TypeField[] = a.fields.map((f) => ({ ...f }));
    for (const f of b.fields) {
      const existing = byName.get(f.name);
      if (existing) {
        const merged = fields.find((x) => x.name === f.name);
        if (merged) {
          merged.type = mergeTypes(merged.type, f.type);
          merged.optional = merged.optional || f.optional;
        }
      } else {
        fields.push({ ...f, optional: true });
      }
    }
    const inB = new Set(b.fields.map((f) => f.name));
    for (const f of fields) if (!inB.has(f.name) && byName.has(f.name)) f.optional = true;
    return { kind: 'object', fields };
  }
  if (a.kind === 'union') return union([...a.members, b]);
  if (b.kind === 'union') return union([a, ...b.members]);
  return union([a, b]);
}

function union(members: TypeDecl[]): TypeDecl {
  const flat = members.flatMap((m) => (m.kind === 'union' ? m.members : [m]));
  const out: TypeDecl[] = [];
  for (const m of flat) {
    // Nulls and primitives dedupe by name; structured members merge pairwise
    // with their own kind so `A | A'` collapses instead of stacking.
    const mate = out.findIndex(
      (o) =>
        (o.kind === 'primitive' && m.kind === 'primitive' && o.name === m.name) ||
        (o.kind === 'object' && m.kind === 'object') ||
        (o.kind === 'array' && m.kind === 'array'),
    );
    if (mate === -1) {
      out.push(m);
    } else if (m.kind !== 'primitive') {
      out[mate] = mergeTypes(out[mate], m);
    }
  }
  return out.length === 1 ? out[0] : { kind: 'union', members: out };
}

/**
 * Walk a dot-path into a type — the static twin of the engine's `dig`.
 * Numeric segments enter arrays; a union resolves when exactly one member
 * does. `null` means the type can't guarantee the path (the emitter then
 * falls back to a runtime `dig`).
 */
export function typeAtPath(decl: TypeDecl, segs: string[]): TypeDecl | null {
  let current = decl;
  for (const seg of segs) {
    if (current.kind === 'array') {
      if (!/^\d+$/.test(seg)) return null;
      current = current.element;
      continue;
    }
    if (current.kind === 'object') {
      const field = current.fields.find((f) => f.name === seg);
      if (!field) return null;
      current = field.type;
      continue;
    }
    if (current.kind === 'union') {
      const hits = current.members
        .map((m) => typeAtPath(m, [seg]))
        .filter((t): t is TypeDecl => t !== null);
      if (hits.length !== 1) return null;
      current = hits[0];
      continue;
    }
    return null;
  }
  return current;
}

/** Parse-then-infer for stringified run values (extract vars, outputs). */
export function inferFromText(text: string): TypeDecl {
  try {
    return inferJson([JSON.parse(text)]);
  } catch {
    return { kind: 'primitive', name: 'string' };
  }
}
