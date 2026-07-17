import type { HttpRequest, RoutineConfig, RunReport, Step } from '@/ipc';
import { condOf, slugify, valueKind } from './conditions';
import { flattenSteps } from './ops';

// Dependency analysis for single-step runs: which producer steps does a node
// reference, and which of them lack cached "last run" data? The closure is
// transitive — a missing producer may itself depend on missing data.

/** The one `{{reference}}` grammar (CLAUDE.md #4) — reused by every frontend
 *  consumer (export-code included) so the character class can't drift. */
export const REF_RE = /\{\{\s*([\w.$:@-]+)\s*\}\}/g;

function refsInText(text: string, out: Set<string>) {
  for (const m of text.matchAll(REF_RE)) out.add(m[1]);
}

/** All reference paths a step reads at run time (config headers included). */
function refsOf(
  step: Step,
  resolveRequest: (step: Extract<Step, { kind: 'request' }>) => HttpRequest,
  config: RoutineConfig | undefined,
): Set<string> {
  const out = new Set<string>();
  switch (step.kind) {
    case 'request': {
      const r = resolveRequest(step);
      refsInText(r.url, out);
      for (const h of r.headers) refsInText(h.value, out);
      for (const h of config?.defaultHeaders ?? []) {
        if (h.enabled ?? true) refsInText(h.value, out);
      }
      for (const q of r.query) refsInText(q.value, out);
      if (r.body.type === 'json' || r.body.type === 'text') refsInText(r.body.value.text, out);
      if (r.body.type === 'graphql') {
        refsInText(r.body.value.query, out);
        refsInText(r.body.value.variables, out);
      }
      if (r.body.type === 'form' || r.body.type === 'multipart') {
        for (const f of r.body.value.fields) refsInText(f.value, out);
      }
      if (r.body.type === 'file') refsInText(r.body.value.path, out);
      break;
    }
    case 'extract':
      for (const c of step.captures) {
        // Embedded refs in a capture path (e.g. items.{{idx}}.id) are their own
        // dependencies — a computed index may read from another step.
        refsInText(c.path, out);
        const path = c.path.trim().replace(/^\{\{\s*|\s*\}\}$/g, '');
        if (path) out.add(path);
      }
      break;
    case 'select': {
      // The source array is a dependency; embedded refs (source + label) too.
      const src = step.source.trim().replace(/^\{\{\s*|\s*\}\}$/g, '');
      if (src) out.add(src);
      refsInText(step.source, out);
      refsInText(step.label, out);
      break;
    }
    case 'prompt':
      refsInText(step.label, out);
      refsInText(step.default ?? '', out);
      break;
    case 'subroutine':
      // The input bindings feed the sub-routine; their values may hold refs.
      for (const a of step.inputs ?? []) refsInText(a.value, out);
      break;
    case 'condition':
    case 'assert':
      for (const rule of condOf(step).rules) {
        for (const side of [rule.left, rule.right ?? '']) {
          if (side.trim() && valueKind(side) === 'path') {
            out.add(side.trim().replace(/^\{\{\s*|\s*\}\}$/g, ''));
          }
        }
      }
      break;
    default:
      break;
  }
  return out;
}

/** Whether a step's cached record can stand in for running it. */
export function hasRunData(step: Step, report: RunReport | null): boolean {
  const rec = report?.steps.find((r) => r.stepId === step.id);
  if (!rec || rec.state !== 'succeeded') return false;
  if (step.kind === 'request') return rec.response != null;
  if (step.kind === 'subroutine') return rec.outputs != null;
  if (step.kind === 'extract' || step.kind === 'select' || step.kind === 'prompt')
    return rec.vars != null;
  return true;
}

/**
 * The producer steps `target` (transitively) depends on that have no cached
 * run data — in flow order, ready to prepend to a single-step run.
 */
export function missingDependencies(
  steps: Step[],
  target: Step,
  report: RunReport | null,
  config: RoutineConfig | undefined,
  vaultKeys: string[],
  resolveRequest: (step: Extract<Step, { kind: 'request' }>) => HttpRequest,
): Step[] {
  const flat = flattenSteps(steps);
  const requestBySlug = new Map<string, Step>();
  const extractByVar = new Map<string, Step>();
  for (const s of flat) {
    // Requests and subroutines are producers addressed by their slug.
    if (s.kind === 'request' || s.kind === 'subroutine')
      requestBySlug.set(slugify(s.name).toLowerCase(), s);
    if (s.kind === 'extract') {
      for (const c of s.captures) {
        const name = c.var.trim().toLowerCase();
        if (name && !extractByVar.has(name)) extractByVar.set(name, s);
      }
    }
    // Interactive steps produce a captured var too — register it as a producer.
    const captured = s.kind === 'select' ? s.capture : s.kind === 'prompt' ? s.var : '';
    const name = captured.trim().toLowerCase();
    if (name && !extractByVar.has(name)) extractByVar.set(name, s);
  }
  const vaultSet = new Set(vaultKeys.map((k) => k.toLowerCase()));

  /** Producer steps referenced by one step. */
  const producersOf = (step: Step): Step[] => {
    const producers: Step[] = [];
    for (const path of refsOf(step, resolveRequest, config)) {
      if (path.startsWith('$.')) {
        // Legacy path: the nearest request step before this one in flow order.
        const index = flat.findIndex((s) => s.id === step.id);
        const previous = flat
          .slice(0, index === -1 ? undefined : index)
          .filter((s) => s.kind === 'request')
          .at(-1);
        if (previous) producers.push(previous);
        continue;
      }
      const head = path.split('.')[0].toLowerCase();
      if (head === 'inputs' || vaultSet.has(head)) continue;
      const producer = requestBySlug.get(head) ?? extractByVar.get(head);
      if (producer && producer.id !== step.id) producers.push(producer);
    }
    return producers;
  };

  const missing = new Map<string, Step>();
  const visited = new Set<string>([target.id]);
  const queue: Step[] = [target];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;
    for (const producer of producersOf(current)) {
      if (visited.has(producer.id)) continue;
      visited.add(producer.id);
      if (!hasRunData(producer, report)) {
        missing.set(producer.id, producer);
        queue.push(producer); // its own inputs may be missing too
      }
    }
  }

  // Flow order so the batch executes upstream-first.
  return flat.filter((s) => missing.has(s.id));
}
