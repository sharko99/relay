import type { HttpRequest, RoutineConfig, Step } from '@/ipc';

// Find & replace over the routine document. One walker enumerates every
// searchable text field (step names, request URLs/headers/query/bodies,
// condition rules, extract captures, routine settings) and is shared by
// search and replace, so the two can never disagree about what a field is.
//
// Linked steps (sourceId) are excluded here: the run engine resolves them to
// their source file's *current* content, so their searchable text is the live
// sidebar request — walked separately via `walkLinkedRequest` and written
// back to the file by the caller.
//
// Search operates on raw text only. `{{references}}` are never resolved, so
// vault values can't leak into results (secrets invariant).

/** One searchable text field in the routine document or a linked request. */
export interface TextField {
  /** Stable key: owner id + field path. Index-based, so it survives
   *  re-searches of an unchanged doc and resets when the doc reflows. */
  key: string;
  /** Owning canvas step, or null for routine settings / linked requests. */
  stepId: string | null;
  /** Source id when the field lives in a linked sidebar request. */
  sourceId: string | null;
  /** Short field label, e.g. `Header x-user-club-id`. */
  label: string;
  text: string;
}

/** A field holding at least one occurrence of the query. */
export interface FieldMatch extends TextField {
  /** Match start offsets within `text`, ascending. */
  starts: number[];
}

export interface SearchQuery {
  query: string;
  caseSensitive: boolean;
}

/** Per-field replace picks: ordinals of the matches to replace within the
 *  field's `starts`, or null for "every occurrence". Absent field = skip. */
export type ReplaceSelection = Map<string, ReadonlySet<number> | null>;

type Visit = (field: TextField) => string | null;

/** Mutation-tracking wrapper around a visit callback. */
class Walk {
  changed = false;
  constructor(private readonly visit: Visit) {}

  text(
    key: string,
    stepId: string | null,
    sourceId: string | null,
    label: string,
    value: string,
  ): string {
    const next = this.visit({ key, stepId, sourceId, label, text: value });
    if (next != null && next !== value) {
      this.changed = true;
      return next;
    }
    return value;
  }
}

/** Non-overlapping occurrences of the query, as start offsets. */
export function findStarts(text: string, q: SearchQuery): number[] {
  if (!q.query) return [];
  let hay = text;
  let needle = q.query;
  if (!q.caseSensitive) {
    const lowered = text.toLowerCase();
    // Exotic one-to-many case mappings (e.g. 'İ') would misalign offsets —
    // fall back to exact matching rather than risk corrupting a replace.
    if (lowered.length === text.length) {
      hay = lowered;
      needle = q.query.toLowerCase();
    }
  }
  if (needle.length === 0 || needle.length > hay.length) return [];
  const starts: number[] = [];
  let i = hay.indexOf(needle);
  while (i !== -1) {
    starts.push(i);
    i = hay.indexOf(needle, i + needle.length);
  }
  return starts;
}

/** Rebuild `text` with the selected occurrences swapped for `replacement`. */
export function replaceStarts(
  text: string,
  starts: number[],
  picks: ReadonlySet<number> | null,
  matchLength: number,
  replacement: string,
): string {
  let out = '';
  let cursor = 0;
  starts.forEach((start, ordinal) => {
    if (picks && !picks.has(ordinal)) return;
    out += text.slice(cursor, start) + replacement;
    cursor = start + matchLength;
  });
  return out + text.slice(cursor);
}

function walkRequest(
  w: Walk,
  req: HttpRequest,
  base: string,
  stepId: string | null,
  sourceId: string | null,
): HttpRequest {
  const f = (key: string, label: string, value: string) =>
    w.text(`${base}.${key}`, stepId, sourceId, label, value);

  const url = f('url', 'URL', req.url);
  const headers = req.headers.map((h, i) => ({
    ...h,
    name: f(`h${i}.name`, 'Header name', h.name),
    value: f(`h${i}.value`, `Header ${h.name || `#${i + 1}`}`, h.value),
  }));
  const query = req.query.map((p, i) => ({
    ...p,
    name: f(`q${i}.name`, 'Query name', p.name),
    value: f(`q${i}.value`, `Query ${p.name || `#${i + 1}`}`, p.value),
  }));

  let body = req.body;
  if (body.type === 'json') {
    body = { type: 'json', value: { text: f('body', 'Body', body.value.text) } };
  } else if (body.type === 'graphql') {
    body = {
      type: 'graphql',
      value: {
        query: f('body.query', 'GraphQL query', body.value.query),
        variables: f('body.variables', 'GraphQL variables', body.value.variables),
      },
    };
  } else if (body.type === 'text') {
    body = { type: 'text', value: { ...body.value, text: f('body', 'Body', body.value.text) } };
  } else if (body.type === 'form') {
    body = {
      type: 'form',
      value: {
        fields: body.value.fields.map((fl, i) => ({
          ...fl,
          name: f(`f${i}.name`, 'Field name', fl.name),
          value: f(`f${i}.value`, `Field ${fl.name || `#${i + 1}`}`, fl.value),
        })),
      },
    };
  } else if (body.type === 'multipart') {
    body = {
      type: 'multipart',
      value: {
        fields: body.value.fields.map((fl, i) => ({
          ...fl,
          name: f(`f${i}.name`, 'Field name', fl.name),
          value: f(`f${i}.value`, `Field ${fl.name || `#${i + 1}`}`, fl.value),
          filePath: fl.filePath != null ? f(`f${i}.path`, 'File path', fl.filePath) : fl.filePath,
        })),
      },
    };
  } else if (body.type === 'file') {
    body = {
      type: 'file',
      value: { ...body.value, path: f('body.path', 'File path', body.value.path) },
    };
  }

  return { ...req, url, headers, query, body };
}

function walkStep(w: Walk, step: Step): Step {
  switch (step.kind) {
    case 'request': {
      // Linked steps mirror their source (name and content) — their text
      // lives in the sidebar file, walked via walkLinkedRequest instead.
      if (step.sourceId) return step;
      const name = w.text(`${step.id}.name`, step.id, null, 'Name', step.name);
      return { ...step, name, request: walkRequest(w, step.request, step.id, step.id, null) };
    }
    case 'extract': {
      const name = w.text(`${step.id}.name`, step.id, null, 'Name', step.name);
      return {
        ...step,
        name,
        captures: step.captures.map((c, i) => ({
          var: w.text(`${step.id}.c${i}.var`, step.id, null, 'Capture var', c.var),
          path: w.text(`${step.id}.c${i}.path`, step.id, null, 'Capture path', c.path),
        })),
      };
    }
    case 'condition': {
      const name = w.text(`${step.id}.name`, step.id, null, 'Name', step.name);
      const condition = step.condition
        ? {
            ...step.condition,
            rules: step.condition.rules.map((r, i) => ({
              ...r,
              left: w.text(`${step.id}.r${i}.left`, step.id, null, 'Rule left', r.left),
              right:
                r.right != null
                  ? w.text(`${step.id}.r${i}.right`, step.id, null, 'Rule right', r.right)
                  : r.right,
            })),
          }
        : step.condition;
      return {
        ...step,
        name,
        condition,
        thenBranch: step.thenBranch.map((s) => walkStep(w, s)),
        elseBranch: step.elseBranch.map((s) => walkStep(w, s)),
      };
    }
    case 'assert': {
      const name = w.text(`${step.id}.name`, step.id, null, 'Name', step.name);
      const condition = step.condition
        ? {
            ...step.condition,
            rules: step.condition.rules.map((r, i) => ({
              ...r,
              left: w.text(`${step.id}.r${i}.left`, step.id, null, 'Rule left', r.left),
              right:
                r.right != null
                  ? w.text(`${step.id}.r${i}.right`, step.id, null, 'Rule right', r.right)
                  : r.right,
            })),
          }
        : step.condition;
      return { ...step, name, condition };
    }
    case 'subroutine': {
      // The name mirrors the source routine (its text lives in that file); the
      // input-binding values are local to this step and may hold {{refs}}.
      const inputs = (step.inputs ?? []).map((a, i) => ({
        ...a,
        value: w.text(`${step.id}.in${i}.value`, step.id, null, 'Input', a.value),
      }));
      return { ...step, inputs };
    }
    case 'delay':
      return { ...step, name: w.text(`${step.id}.name`, step.id, null, 'Name', step.name) };
    case 'select':
      return {
        ...step,
        name: w.text(`${step.id}.name`, step.id, null, 'Name', step.name),
        source: w.text(`${step.id}.source`, step.id, null, 'Source', step.source),
        label: w.text(`${step.id}.label`, step.id, null, 'Label', step.label),
        capture: w.text(`${step.id}.capture`, step.id, null, 'Capture var', step.capture),
      };
    case 'prompt':
      return {
        ...step,
        name: w.text(`${step.id}.name`, step.id, null, 'Name', step.name),
        var: w.text(`${step.id}.var`, step.id, null, 'Variable', step.var),
        label: w.text(`${step.id}.label`, step.id, null, 'Prompt', step.label),
        default: w.text(`${step.id}.default`, step.id, null, 'Default', step.default ?? ''),
      };
  }
}

function walkConfig(w: Walk, config: RoutineConfig): RoutineConfig {
  return {
    ...config,
    inputs: config.inputs?.map((inp, i) => ({
      ...inp,
      name: w.text(`config.i${i}.name`, null, null, 'Input name', inp.name),
      default:
        inp.default != null
          ? w.text(
              `config.i${i}.default`,
              null,
              null,
              `Input ${inp.name || `#${i + 1}`}`,
              inp.default,
            )
          : inp.default,
    })),
    defaultHeaders: config.defaultHeaders?.map((h, i) => ({
      ...h,
      name: w.text(`config.h${i}.name`, null, null, 'Default header name', h.name),
      value: w.text(
        `config.h${i}.value`,
        null,
        null,
        `Default header ${h.name || `#${i + 1}`}`,
        h.value,
      ),
    })),
  };
}

/** Walk every text field of the routine document, applying `visit`. */
export function walkRoutineText(
  steps: Step[],
  config: RoutineConfig | undefined,
  visit: Visit,
): { steps: Step[]; config: RoutineConfig | undefined; changed: boolean } {
  const w = new Walk(visit);
  const nextSteps = steps.map((s) => walkStep(w, s));
  const nextConfig = config ? walkConfig(w, config) : config;
  return { steps: nextSteps, config: nextConfig, changed: w.changed };
}

/** Walk one standalone request's text fields (key space `req`). */
export function walkRequestText(
  request: HttpRequest,
  visit: Visit,
): { request: HttpRequest; changed: boolean } {
  const w = new Walk(visit);
  const next = walkRequest(w, request, 'req', null, null);
  return { request: next, changed: w.changed };
}

/** Walk a linked sidebar request's text fields (key space `src.<sourceId>`). */
export function walkLinkedRequest(
  request: HttpRequest,
  sourceId: string,
  visit: Visit,
): { request: HttpRequest; changed: boolean } {
  const w = new Walk(visit);
  const next = walkRequest(w, request, `src.${sourceId}`, null, sourceId);
  return { request: next, changed: w.changed };
}

/** All matching fields across the document and the given linked requests. */
export function searchRoutine(
  steps: Step[],
  config: RoutineConfig | undefined,
  linked: { sourceId: string; request: HttpRequest }[],
  q: SearchQuery,
): FieldMatch[] {
  const out: FieldMatch[] = [];
  const collect: Visit = (field) => {
    const starts = findStarts(field.text, q);
    if (starts.length) out.push({ ...field, starts });
    return null;
  };
  walkRoutineText(steps, config, collect);
  for (const l of linked) walkLinkedRequest(l.request, l.sourceId, collect);
  return out;
}

function replacingVisit(
  sel: ReplaceSelection,
  q: SearchQuery,
  replacement: string,
  count: { replaced: number },
): Visit {
  return (field) => {
    const picks = sel.get(field.key);
    if (picks === undefined) return null;
    const starts = findStarts(field.text, q);
    if (!starts.length) return null;
    const n = picks === null ? starts.length : starts.filter((_, i) => picks.has(i)).length;
    if (n === 0) return null;
    count.replaced += n;
    return replaceStarts(field.text, starts, picks, q.query.length, replacement);
  };
}

/** Apply the selected replacements to the routine document. */
export function replaceInRoutine(
  steps: Step[],
  config: RoutineConfig | undefined,
  sel: ReplaceSelection,
  q: SearchQuery,
  replacement: string,
): { steps: Step[]; config: RoutineConfig | undefined; changed: boolean; replaced: number } {
  const count = { replaced: 0 };
  const result = walkRoutineText(steps, config, replacingVisit(sel, q, replacement, count));
  return { ...result, replaced: count.replaced };
}

/** Apply the selected replacements to one linked request's content. */
export function replaceInLinkedRequest(
  request: HttpRequest,
  sourceId: string,
  sel: ReplaceSelection,
  q: SearchQuery,
  replacement: string,
): { request: HttpRequest; changed: boolean; replaced: number } {
  const count = { replaced: 0 };
  const result = walkLinkedRequest(request, sourceId, replacingVisit(sel, q, replacement, count));
  return { ...result, replaced: count.replaced };
}
