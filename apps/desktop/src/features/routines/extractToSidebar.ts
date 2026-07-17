import type { HttpRequest, RoutineConfig, RunReport } from '@/ipc';
import { activeVaultKeys } from '@/stores/vaults';

// "Extract to sidebar": turn a routine request step into a standalone
// workspace request. Vault references stay as references (they resolve at
// send time in the sidebar too); routine-only references inline their
// last-run value when one exists, and stay as plain text otherwise — the
// caller warns about those.

const REF_RE = /\{\{\s*([\w.$:@-]+)\s*\}\}/g;

interface RunCtx {
  steps: Map<
    string,
    { status: number; durationMs: number; headers: [string, string][]; body: unknown }
  >;
  vars: Map<string, string>;
  lastRequest: string | null;
}

function buildRunContext(report: RunReport | null): RunCtx {
  const ctx: RunCtx = { steps: new Map(), vars: new Map(), lastRequest: null };
  for (const rec of report?.steps ?? []) {
    if (rec.state !== 'succeeded') continue;
    if (rec.response) {
      const text =
        rec.response.body !== 'empty' && 'text' in rec.response.body
          ? rec.response.body.text.text
          : null;
      let body: unknown;
      try {
        body = text != null ? JSON.parse(text) : undefined;
      } catch {
        body = text;
      }
      ctx.steps.set(rec.slug.toLowerCase(), {
        status: rec.response.status,
        durationMs: rec.durationMs ?? 0,
        headers: rec.response.headers.map((h) => [h.name.toLowerCase(), h.value]),
        body,
      });
      ctx.lastRequest = rec.slug.toLowerCase();
    }
    for (const v of rec.vars ?? []) ctx.vars.set(v.name, v.value);
  }
  return ctx;
}

function dig(value: unknown, segs: string[]): unknown {
  let cur = value;
  for (const seg of segs) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = Array.isArray(cur) ? cur[Number(seg)] : (cur as Record<string, unknown>)[seg];
    if (cur === undefined) return undefined;
  }
  return cur;
}

function asText(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** Mirror of the engine's `resolve_path`, against last-run data. */
function resolveRef(path: string, ctx: RunCtx): string | undefined {
  let p = path;
  if (p.startsWith('$.')) {
    if (!ctx.lastRequest) return undefined;
    p = `${ctx.lastRequest}.body.${p.slice(2)}`;
  }
  const segs = p.split('.');
  const head = segs[0].toLowerCase();

  const outcome = ctx.steps.get(head);
  if (outcome) {
    const section = segs[1] ?? 'body';
    if (section === 'status') return String(outcome.status);
    if (section === 'durationMs') return String(outcome.durationMs);
    if (section === 'headers') {
      const name = segs.slice(2).join('.').toLowerCase();
      return outcome.headers.find(([n]) => n === name)?.[1];
    }
    if (section === 'body') return asText(dig(outcome.body, segs.slice(2)));
    return undefined;
  }

  const variable = ctx.vars.get(segs[0]);
  if (variable !== undefined) {
    if (segs.length === 1) return variable;
    try {
      return asText(dig(JSON.parse(variable), segs.slice(1)));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export interface ExtractionResult {
  request: HttpRequest;
  /** `{{…}}` tokens left as plain text because they have no run data. */
  unresolved: string[];
}

export function resolveRequestForExtraction(
  request: HttpRequest,
  report: RunReport | null,
  config: RoutineConfig | undefined,
): ExtractionResult {
  const ctx = buildRunContext(report);
  const vault = new Set(activeVaultKeys().map((k) => k.toLowerCase()));
  const inputs = new Map(
    (config?.inputs ?? []).map((i) => [i.name.trim(), i.default] as [string, string]),
  );
  const unresolved = new Set<string>();

  const interp = (text: string) =>
    text.replace(REF_RE, (whole, path: string) => {
      const head = path.split('.')[0];
      // Vault references keep working in the sidebar — leave them intact.
      if (vault.has(head.toLowerCase())) return whole;
      if (head === 'inputs') {
        const fallback = inputs.get(path.split('.')[1] ?? '');
        if (fallback !== undefined) return fallback;
        unresolved.add(whole);
        return whole;
      }
      const resolved = resolveRef(path, ctx);
      if (resolved !== undefined) return resolved;
      unresolved.add(whole);
      return whole;
    });

  const body: HttpRequest['body'] =
    request.body.type === 'json'
      ? { type: 'json', value: { text: interp(request.body.value.text) } }
      : request.body.type === 'text'
        ? { type: 'text', value: { ...request.body.value, text: interp(request.body.value.text) } }
        : request.body.type === 'form'
          ? {
              type: 'form',
              value: {
                fields: request.body.value.fields.map((f) => ({ ...f, value: interp(f.value) })),
              },
            }
          : request.body.type === 'multipart'
            ? {
                type: 'multipart',
                value: {
                  fields: request.body.value.fields.map((f) => ({ ...f, value: interp(f.value) })),
                },
              }
            : request.body.type === 'graphql'
              ? {
                  type: 'graphql',
                  value: {
                    query: interp(request.body.value.query),
                    variables: interp(request.body.value.variables),
                  },
                }
              : request.body;

  return {
    request: {
      ...request,
      url: interp(request.url),
      headers: request.headers.map((h) => ({ ...h, value: interp(h.value) })),
      query: request.query.map((q) => ({ ...q, value: interp(q.value) })),
      body,
    },
    unresolved: [...unresolved],
  };
}
