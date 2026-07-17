import { slugify } from '@/features/routines/conditions';

// Identifier hygiene for generated code: step slugs and vault keys become
// JS identifiers / env names, sanitized and deduplicated per bundle.

/** Words that can't be a `const`/`let`/param name (strict mode included). */
const RESERVED = new Set([
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'let',
  'new',
  'null',
  'package',
  'return',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'undefined',
  'var',
  'void',
  'while',
  'with',
  'yield',
  'await',
  'async',
]);

/** Step/var name → safe camelCase identifier. */
export function camelIdent(name: string, fallback = 'value'): string {
  let ident = slugify(name);
  if (ident === 'step' && !/[a-zA-Z0-9]/.test(name)) ident = fallback;
  if (/^\d/.test(ident)) ident = `_${ident}`;
  if (RESERVED.has(ident)) ident = `${ident}_`;
  return ident;
}

export function pascal(name: string): string {
  const ident = camelIdent(name).replace(/^_/, '');
  return ident ? ident[0].toUpperCase() + ident.slice(1) : 'Value';
}

/** Vault key → env name: `apiKey` / `api-key` → `API_KEY`. */
export function screamingSnake(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean);
  const joined = words.map((w) => w.toUpperCase()).join('_');
  const snake = joined || 'VAR';
  return /^\d/.test(snake) ? `_${snake}` : snake;
}

/** Display name → kebab file/folder stem. */
export function kebab(name: string): string {
  const words = name.split(/[^a-zA-Z0-9]+/).filter(Boolean);
  return words.map((w) => w.toLowerCase()).join('-') || 'export';
}

/** Hands out unique names within one namespace ("login", "login2", …). */
export class IdentPool {
  private taken = new Set<string>();

  constructor(reserved: Iterable<string> = []) {
    for (const name of reserved) this.taken.add(name);
  }

  claim(base: string): string {
    if (!this.taken.has(base)) {
      this.taken.add(base);
      return base;
    }
    for (let i = 2; ; i++) {
      const candidate = `${base}${i}`;
      if (!this.taken.has(candidate)) {
        this.taken.add(candidate);
        return candidate;
      }
    }
  }

  has(name: string): boolean {
    return this.taken.has(name);
  }
}
