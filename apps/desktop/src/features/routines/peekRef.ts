import type { RefPeekResult } from '@/design-system/RefPeek';
import { tr } from '@/i18n';
import type { RoutineConfig, RunReport, Step, StepRunRecord } from '@/ipc';
import { slugify } from './conditions';
import { flattenSteps } from './ops';

// Frontend twin of the engine's `resolve_path` (routine/run.rs), evaluated
// against the last run's report instead of a live context. Keep the lookup
// order and semantics in sync: step slug (case-insensitive) → extracted var
// (exact) → inputs → vault (bare names only), with `$.` reading the last
// request's body.

export interface PeekContext {
  report: RunReport | null;
  /** Steps of the open routine — powers "hasn't run yet" hints. */
  steps: Step[];
  config?: RoutineConfig;
  /** Vault lookup; `'secret'` for keys whose value must stay hidden. */
  vault: (name: string) => { value: string; variant: string } | 'secret' | null;
}

export function peekRef(raw: string, ctx: PeekContext): RefPeekResult {
  let path = raw.trim();
  const inner = /^\{\{\s*(.*?)\s*\}\}$/.exec(path);
  if (inner) path = inner[1];
  if (!path) return { kind: 'unknown' };

  const succeeded = (ctx.report?.steps ?? []).filter((r) => r.state === 'succeeded');
  // Only request steps produce an outcome the engine can address by slug.
  const outcomes = succeeded.filter((r) => r.response != null);

  if (path.startsWith('$.')) {
    const last = outcomes.at(-1);
    if (!last) return { kind: 'pending', note: tr().routines.peek.noRequestRun };
    return peekRef(`${last.slug}.body.${path.slice(2)}`, ctx);
  }

  const segs = path.split('.');
  const head = segs[0];

  // 1 · Step outcome by slug — exact first, then case-insensitive.
  const rec =
    outcomes.find((r) => r.slug === head) ??
    outcomes.find((r) => r.slug.toLowerCase() === head.toLowerCase());
  if (rec) {
    const value = fromRecord(rec, segs.slice(1));
    return value === undefined
      ? { kind: 'unknown' }
      : { kind: 'value', source: 'run', value, note: tr().routines.peek.fromLastRun };
  }

  // 1b · Subroutine outputs by slug — its child's vars + final response.
  const sub =
    succeeded.find((r) => r.outputs != null && r.slug === head) ??
    succeeded.find((r) => r.outputs != null && r.slug.toLowerCase() === head.toLowerCase());
  if (sub?.outputs) {
    try {
      const obj = JSON.parse(sub.outputs) as unknown;
      const value = segs.length === 1 ? obj : digJson(obj, segs.slice(1));
      if (value !== undefined) {
        return { kind: 'value', source: 'run', value, note: tr().routines.peek.fromLastRun };
      }
    } catch {
      // Malformed outputs — fall through to the other resolvers.
    }
  }

  // 2 · Extracted variables — exact name; later captures win.
  let varValue: unknown;
  let varFound = false;
  for (const r of succeeded) {
    for (const kv of r.vars ?? []) {
      if (kv.name === head) {
        varFound = true;
        varValue = reparse(kv.value);
      }
    }
  }
  if (varFound) {
    const value = segs.length === 1 ? varValue : digJson(varValue, segs.slice(1));
    return value === undefined
      ? { kind: 'unknown' }
      : { kind: 'value', source: 'var', value, note: tr().routines.peek.extractedLastRun };
  }

  // 3 · Routine inputs (defaults — a run may override them later).
  if (head === 'inputs') {
    const inputs = (ctx.config?.inputs ?? []).filter((i) => i.name.trim() !== '');
    if (segs.length === 1) {
      const all = Object.fromEntries(inputs.map((i) => [i.name.trim(), i.default ?? null]));
      return { kind: 'value', source: 'input', value: all, note: tr().routines.peek.inputDefaults };
    }
    const input = inputs.find((i) => i.name.trim() === segs[1]);
    if (input && segs.length === 2) {
      return {
        kind: 'value',
        source: 'input',
        value: input.default ?? null,
        note: tr().routines.peek.inputDefault,
      };
    }
    return { kind: 'unknown' };
  }

  // 4 · Vault keys resolve as plain strings, by exact bare name only.
  if (segs.length === 1) {
    const hit = ctx.vault(head);
    if (hit === 'secret') return { kind: 'secret' };
    if (hit) {
      return {
        kind: 'value',
        source: 'vault',
        value: hit.value,
        note: hit.variant ? tr().routines.peek.vaultVariant(hit.variant) : tr().routines.peek.vault,
      };
    }
  }

  // Unresolved — but is a declared producer simply waiting for a run?
  const pending = pendingProducer(ctx.steps, head);
  return pending ?? { kind: 'unknown' };
}

/** Mirror of the engine's step-outcome addressing (status/durationMs/headers/body). */
function fromRecord(rec: StepRunRecord, segs: string[]): unknown {
  const sub = segs[0] ?? 'body';
  if (sub === 'status') return rec.response?.status;
  if (sub === 'durationMs') return rec.durationMs ?? undefined;
  if (sub === 'headers') {
    const headers = rec.response?.headers ?? [];
    const name = segs.slice(1).join('.').toLowerCase();
    if (name === '') {
      return Object.fromEntries(headers.map((h) => [h.name.toLowerCase(), h.value]));
    }
    return headers.find((h) => h.name.toLowerCase() === name)?.value;
  }
  if (sub === 'body') {
    const body = rec.response?.body;
    if (!(body && typeof body === 'object' && 'text' in body)) return undefined;
    const text = body.text.text;
    let json: unknown;
    let parsed = true;
    try {
      json = JSON.parse(text);
    } catch {
      parsed = false;
    }
    const rest = segs.slice(1);
    if (rest.length === 0) return parsed ? json : text;
    return parsed ? digJson(json, rest) : undefined;
  }
  return undefined;
}

/** Walk a dot-path into parsed JSON; arrays by numeric index. */
function digJson(cur: unknown, segs: string[]): unknown {
  let current = cur;
  for (const seg of segs) {
    if (Array.isArray(current)) {
      const i = /^\d+$/.test(seg) ? Number(seg) : -1;
      if (i < 0 || i >= current.length) return undefined;
      current = current[i];
    } else if (current !== null && typeof current === 'object') {
      if (!Object.hasOwn(current, seg)) return undefined;
      current = (current as Record<string, unknown>)[seg];
    } else {
      return undefined;
    }
  }
  return current;
}

/** Recover the JSON type of a stringified extract value (seed_context parity). */
function reparse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** A step that would produce this head, if only it had run. */
function pendingProducer(steps: Step[], head: string): RefPeekResult | null {
  const h = head.toLowerCase();
  for (const s of flattenSteps(steps)) {
    if ((s.kind === 'request' || s.kind === 'subroutine') && slugify(s.name).toLowerCase() === h) {
      return { kind: 'pending', note: tr().routines.peek.hasntRun(s.name) };
    }
    if (s.kind === 'extract' && s.captures.some((c) => c.var.trim().toLowerCase() === h)) {
      return { kind: 'pending', note: tr().routines.peek.hasntRun(s.name) };
    }
    if (s.kind === 'select' && s.capture.trim().toLowerCase() === h) {
      return { kind: 'pending', note: tr().routines.peek.hasntRun(s.name) };
    }
    if (s.kind === 'prompt' && s.var.trim().toLowerCase() === h) {
      return { kind: 'pending', note: tr().routines.peek.hasntRun(s.name) };
    }
  }
  return null;
}
