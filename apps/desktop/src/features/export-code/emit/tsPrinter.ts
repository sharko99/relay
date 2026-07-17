import type { TypeDecl } from '../ir';

// TypeDecl → TypeScript type text. The same syntax works inside JSDoc
// braces (TS-flavored JSDoc), so both emitter flavors share this printer.

const IDENT = /^[A-Za-z_$][\w$]*$/;

/** Property key as it appears in a type or object literal. */
export function propKey(name: string): string {
  return IDENT.test(name) ? name : JSON.stringify(name);
}

/** Property access off an expression (`.name` or `['x-y']`). */
export function propAccess(name: string, optional: boolean): string {
  if (IDENT.test(name)) return `${optional ? '?.' : '.'}${name}`;
  return `${optional ? '?.' : ''}[${JSON.stringify(name)}]`;
}

export function printType(t: TypeDecl, indent = ''): string {
  switch (t.kind) {
    case 'primitive':
      return t.name;
    case 'unknown':
      return 'unknown';
    case 'named':
      return t.name;
    case 'record':
      return `Record<string, ${printType(t.value, indent)}>`;
    case 'array': {
      const el = printType(t.element, indent);
      return t.element.kind === 'union' ? `(${el})[]` : `${el}[]`;
    }
    case 'union':
      return t.members.map((m) => printType(m, indent)).join(' | ');
    case 'object': {
      if (t.fields.length === 0) return '{}';
      const inline = t.fields
        .map((f) => `${propKey(f.name)}${f.optional ? '?' : ''}: ${printType(f.type, indent)}`)
        .join('; ');
      if (inline.length <= 72 && !inline.includes('\n')) return `{ ${inline} }`;
      const inner = `${indent}  `;
      const lines = t.fields.map(
        (f) => `${inner}${propKey(f.name)}${f.optional ? '?' : ''}: ${printType(f.type, inner)};`,
      );
      return `{\n${lines.join('\n')}\n${indent}}`;
    }
  }
}
