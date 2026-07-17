import type { HttpRequest, Step } from '@/ipc';
import { slugify } from './conditions';
import type { SeqRef } from './layout';

function defaultRequest(): HttpRequest {
  return {
    method: 'GET',
    url: '',
    headers: [],
    query: [],
    body: { type: 'none' },
    options: { timeoutMs: 30_000, followRedirects: true, maxRedirects: 10, verifyTls: true },
  };
}

/** A fresh request step (new id, not frozen) wrapping `request`. */
export function requestStep(
  name: string,
  request: HttpRequest,
): Extract<Step, { kind: 'request' }> {
  return { kind: 'request', id: crypto.randomUUID(), name, request, frozen: false };
}

export function newStep(kind: Step['kind']): Step {
  const id = crypto.randomUUID();
  switch (kind) {
    case 'request':
      return requestStep('Request', defaultRequest());
    case 'subroutine':
      // Real ones are created by dragging a routine in (with a sourceId); this
      // bare fallback keeps the exhaustive switch honest.
      return { kind: 'subroutine', id, name: 'Routine', sourceId: null, inputs: [] };
    case 'extract':
      return { kind: 'extract', id, name: 'Extract', captures: [{ var: '', path: '' }] };
    case 'delay':
      return { kind: 'delay', id, name: 'Wait', ms: 1000 };
    case 'select':
      return { kind: 'select', id, name: 'Select', source: '', label: '', capture: '' };
    case 'prompt':
      return { kind: 'prompt', id, name: 'Ask', var: '', label: '', default: '' };
    case 'condition':
      return {
        kind: 'condition',
        id,
        name: 'If',
        condition: { combinator: 'and', rules: [{ left: '', op: 'eq', right: '' }] },
        thenBranch: [],
        elseBranch: [],
      };
    case 'assert':
      return {
        kind: 'assert',
        id,
        name: 'Assert',
        condition: { combinator: 'and', rules: [{ left: '', op: 'eq', right: '' }] },
      };
  }
}

/** Rename a step and rewrite every `{{oldSlug.…}}` reference (and braceless
 *  condition/extract paths) across the routine, so renames — including
 *  auto-naming — never silently break references. */
export function renameStep(steps: Step[], id: string, newName: string): Step[] {
  const target = flattenSteps(steps).find((s) => s.id === id);
  if (!target) return steps;
  const oldSlug = slugify(target.name);
  const newSlug = slugify(newName);
  const next = updateStep(steps, id, { name: newName });
  return oldSlug === newSlug ? next : rewriteRefs(next, oldSlug, newSlug);
}

function rewritePath(path: string, oldSlug: string, newSlug: string): string {
  const t = path.trim();
  return t === oldSlug || t.startsWith(`${oldSlug}.`) ? newSlug + t.slice(oldSlug.length) : path;
}

function rewriteText(text: string, oldSlug: string, newSlug: string): string {
  return text
    .replaceAll(`{{${oldSlug}.`, `{{${newSlug}.`)
    .replaceAll(`{{${oldSlug}}}`, `{{${newSlug}}}`);
}

function rewriteRefs(steps: Step[], oldSlug: string, newSlug: string): Step[] {
  const text = (t: string) => rewriteText(t, oldSlug, newSlug);
  const path = (p: string) => rewritePath(p, oldSlug, newSlug);
  return steps.map((s): Step => {
    switch (s.kind) {
      case 'request': {
        const r = s.request;
        return {
          ...s,
          request: {
            ...r,
            url: text(r.url),
            headers: r.headers.map((h) => ({ ...h, value: text(h.value) })),
            query: r.query.map((q) => ({ ...q, value: text(q.value) })),
            body:
              r.body.type === 'json'
                ? { type: 'json', value: { text: text(r.body.value.text) } }
                : r.body.type === 'text'
                  ? { type: 'text', value: { ...r.body.value, text: text(r.body.value.text) } }
                  : r.body.type === 'form'
                    ? {
                        ...r.body,
                        value: {
                          fields: r.body.value.fields.map((f) => ({ ...f, value: text(f.value) })),
                        },
                      }
                    : r.body.type === 'multipart'
                      ? {
                          ...r.body,
                          value: {
                            fields: r.body.value.fields.map((f) => ({
                              ...f,
                              value: text(f.value),
                            })),
                          },
                        }
                      : r.body.type === 'graphql'
                        ? {
                            type: 'graphql',
                            value: {
                              query: text(r.body.value.query),
                              variables: text(r.body.value.variables),
                            },
                          }
                        : r.body,
          },
        };
      }
      case 'extract':
        return { ...s, captures: s.captures.map((c) => ({ ...c, path: path(c.path) })) };
      case 'select':
        return { ...s, source: path(s.source), label: text(s.label) };
      case 'prompt':
        return { ...s, label: text(s.label), default: text(s.default ?? '') };
      case 'condition':
        return {
          ...s,
          condition: s.condition
            ? {
                ...s.condition,
                rules: s.condition.rules.map((r) => ({
                  ...r,
                  left: path(r.left),
                  right: r.right != null ? path(r.right) : r.right,
                })),
              }
            : s.condition,
          thenBranch: rewriteRefs(s.thenBranch, oldSlug, newSlug),
          elseBranch: rewriteRefs(s.elseBranch, oldSlug, newSlug),
        };
      default:
        return s;
    }
  });
}

/** Deep-clone a step under fresh ids (branches included) so a pasted step
 *  never collides with the original — even inside the same routine. */
export function cloneStepWithFreshIds(step: Step): Step {
  const id = crypto.randomUUID();
  if (step.kind === 'assert') {
    return {
      ...step,
      id,
      condition: step.condition
        ? { ...step.condition, rules: step.condition.rules.map((r) => ({ ...r })) }
        : step.condition,
    };
  }
  if (step.kind === 'condition') {
    return {
      ...step,
      id,
      condition: step.condition
        ? { ...step.condition, rules: step.condition.rules.map((r) => ({ ...r })) }
        : step.condition,
      thenBranch: step.thenBranch.map(cloneStepWithFreshIds),
      elseBranch: step.elseBranch.map(cloneStepWithFreshIds),
    };
  }
  return { ...step, id };
}

/** Locate the sequence holding a step, for inserting relative to it. */
export function seqOfStep(
  steps: Step[],
  id: string,
  seq: SeqRef = { path: [] },
): { seq: SeqRef; index: number } | null {
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (s.id === id) return { seq, index: i };
    if (s.kind === 'condition') {
      const hit =
        seqOfStep(s.thenBranch, id, {
          path: [...seq.path, { conditionId: s.id, branch: 'then' }],
        }) ??
        seqOfStep(s.elseBranch, id, { path: [...seq.path, { conditionId: s.id, branch: 'else' }] });
      if (hit) return hit;
    }
  }
  return null;
}

/** Depth-first list of every step, branches included. */
export function flattenSteps(steps: Step[]): Step[] {
  const out: Step[] = [];
  const walk = (list: Step[]) => {
    for (const s of list) {
      out.push(s);
      if (s.kind === 'condition') {
        walk(s.thenBranch);
        walk(s.elseBranch);
      }
    }
  };
  walk(steps);
  return out;
}

function modifySeq(steps: Step[], path: SeqRef['path'], fn: (arr: Step[]) => Step[]): Step[] {
  if (path.length === 0) return fn(steps);
  const [head, ...rest] = path;
  return steps.map((s) => {
    if (s.kind === 'condition' && s.id === head.conditionId) {
      return head.branch === 'then'
        ? { ...s, thenBranch: modifySeq(s.thenBranch, rest, fn) }
        : { ...s, elseBranch: modifySeq(s.elseBranch, rest, fn) };
    }
    return s;
  });
}

export function insertStep(steps: Step[], seq: SeqRef, index: number, step: Step): Step[] {
  return modifySeq(steps, seq.path, (arr) => {
    const next = [...arr];
    next.splice(index, 0, step);
    return next;
  });
}

export function updateStep(steps: Step[], id: string, patch: Record<string, unknown>): Step[] {
  return steps.map((s) => {
    if (s.id === id) return { ...s, ...patch } as Step;
    if (s.kind === 'condition') {
      return {
        ...s,
        thenBranch: updateStep(s.thenBranch, id, patch),
        elseBranch: updateStep(s.elseBranch, id, patch),
      };
    }
    return s;
  });
}

export function removeStep(steps: Step[], id: string): Step[] {
  const out: Step[] = [];
  for (const s of steps) {
    if (s.id === id) continue;
    if (s.kind === 'condition') {
      out.push({
        ...s,
        thenBranch: removeStep(s.thenBranch, id),
        elseBranch: removeStep(s.elseBranch, id),
      });
    } else {
      out.push(s);
    }
  }
  return out;
}

/** Whether two sequence refs address the same array (root or a branch). */
function seqEqual(a: SeqRef, b: SeqRef): boolean {
  return (
    a.path.length === b.path.length &&
    a.path.every((p, i) => p.conditionId === b.path[i].conditionId && p.branch === b.path[i].branch)
  );
}

/**
 * Move a step (with its whole subtree) to a target sequence + index — the
 * canvas drag-reorder commit. No-ops when the target is inside the step's own
 * branches (a condition can't contain itself) so the flow can never be
 * corrupted; a same-position drop resolves to an identical tree.
 */
export function moveStep(steps: Step[], id: string, seq: SeqRef, index: number): Step[] {
  const step = flattenSteps(steps).find((s) => s.id === id);
  const from = seqOfStep(steps, id);
  if (!step || !from) return steps;
  if (step.kind === 'condition') {
    const ownConditions = new Set(
      flattenSteps([step]).flatMap((s) => (s.kind === 'condition' ? [s.id] : [])),
    );
    if (seq.path.some((p) => ownConditions.has(p.conditionId))) return steps;
  }
  // Within one sequence, removing the step shifts a later target left by one.
  const target = seqEqual(from.seq, seq) && index > from.index ? index - 1 : index;
  return insertStep(removeStep(steps, id), seq, target, step);
}
