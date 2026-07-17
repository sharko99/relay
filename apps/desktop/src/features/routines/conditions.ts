import type { Combinator, Condition, Rule, RuleOp, RunReport, Step } from '@/ipc';

// Shared condition vocabulary: operators, combinators, and how rule sides are
// read at run time (literal vs value path).

export const OPS: { id: RuleOp; label: string }[] = [
  { id: 'eq', label: '==' },
  { id: 'ne', label: '!=' },
  { id: 'gt', label: '>' },
  { id: 'gte', label: '>=' },
  { id: 'lt', label: '<' },
  { id: 'lte', label: '<=' },
  { id: 'contains', label: 'contains' },
  { id: 'exists', label: 'exists' },
  { id: 'notExists', label: 'not exists' },
];

export const NO_RIGHT: readonly RuleOp[] = ['exists', 'notExists'];

export const COMBINATORS: { id: Combinator; hint: string }[] = [
  { id: 'and', hint: 'all rules must pass' },
  { id: 'or', hint: 'any rule may pass' },
  { id: 'xor', hint: 'exactly one rule passes' },
];

export const EMPTY_CONDITION: Condition = { combinator: 'and', rules: [] };

export function condOf(step: Extract<Step, { kind: 'condition' | 'assert' }>): Condition {
  return step.condition ?? EMPTY_CONDITION;
}

export function opLabel(op: RuleOp): string {
  return OPS.find((o) => o.id === op)?.label ?? op;
}

export function ruleText(rule: Rule): string {
  return NO_RIGHT.includes(rule.op)
    ? `${rule.left} ${opLabel(rule.op)}`
    : `${rule.left} ${opLabel(rule.op)} ${rule.right ?? ''}`;
}

/** How a rule side will be read at run time. */
export function valueKind(v: string): 'path' | 'number' | 'text' | 'const' | 'empty' {
  const t = v.trim();
  if (!t) return 'empty';
  if (/^-?\d+(\.\d+)?$/.test(t)) return 'number';
  if (t === 'true' || t === 'false' || t === 'null') return 'const';
  if (/^(".*"|'.*')$/.test(t)) return 'text';
  return 'path';
}

/** Step name → path segment, e.g. "Get profile" → `getProfile`. */
export function slugify(name: string): string {
  const words = name.split(/[^a-zA-Z0-9]+/).filter(Boolean);
  if (!words.length) return 'step';
  return words
    .map((w, i) => (i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()))
    .join('');
}

function pathsFromJson(value: unknown, base: string, depth: number, out: string[]) {
  if (out.length > 400 || depth <= 0) return;
  if (Array.isArray(value)) {
    if (value.length > 0) {
      out.push(`${base}.0`);
      pathsFromJson(value[0], `${base}.0`, depth - 1, out);
    }
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      out.push(`${base}.${key}`);
      pathsFromJson(child, `${base}.${key}`, depth - 1, out);
    }
  }
}

/** Real value paths mined from the last run's responses and variables —
 *  `login.body.access_token`-grade suggestions instead of guesses. */
export function runSuggestions(report: RunReport | null): string[] {
  if (!report) return [];
  const out: string[] = [];
  for (const rec of report.steps) {
    if (rec.state !== 'succeeded') continue;
    if (rec.vars) {
      for (const v of rec.vars) {
        out.push(v.name);
        // A capture that grabbed an object/array is as referable as a body:
        // mine `contact.givenName`-style paths out of its stored value.
        try {
          pathsFromJson(JSON.parse(v.value), v.name, 4, out);
        } catch {
          // Plain string var — the bare name is the whole reference.
        }
      }
    }
    // A subroutine's outputs (its vars + final response) resolve under its slug.
    if (rec.outputs) {
      try {
        pathsFromJson(JSON.parse(rec.outputs), rec.slug, 4, out);
      } catch {
        // Malformed outputs — nothing to mine.
      }
    }
    if (!rec.response) continue;
    out.push(`${rec.slug}.status`, `${rec.slug}.durationMs`);
    for (const h of rec.response.headers.slice(0, 16)) {
      out.push(`${rec.slug}.headers.${h.name.toLowerCase()}`);
    }
    const body = rec.response.body;
    if (typeof body === 'object' && body !== null && 'text' in body) {
      try {
        pathsFromJson(JSON.parse(body.text.text), `${rec.slug}.body`, 4, out);
      } catch {
        // Non-JSON body — `slug.body` (raw text) is still referable.
        out.push(`${rec.slug}.body`);
      }
    }
  }
  return out;
}

/** Every value path the routine can offer a rule side. */
export function valueSuggestions(steps: Step[]): string[] {
  const out = new Set<string>();
  const walk = (list: Step[]) => {
    for (const s of list) {
      if (s.kind === 'request' || s.kind === 'subroutine') {
        // A subroutine also exposes its child's vars, but those are only known
        // after a run (mined from `outputs` by runSuggestions).
        const base = slugify(s.name);
        out.add(`${base}.status`);
        out.add(`${base}.body`);
        out.add(`${base}.durationMs`);
      } else if (s.kind === 'extract') {
        for (const c of s.captures) {
          if (c.var.trim()) out.add(c.var.trim());
        }
      } else if (s.kind === 'select') {
        if (s.capture.trim()) out.add(s.capture.trim());
      } else if (s.kind === 'prompt') {
        if (s.var.trim()) out.add(s.var.trim());
      } else if (s.kind === 'condition') {
        walk(s.thenBranch);
        walk(s.elseBranch);
      }
    }
  };
  walk(steps);
  return [...out];
}
