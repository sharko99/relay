import { enabledHeaders, finalUrl, graphqlPayload } from '@/features/requests/codegen';
import { condOf, ruleText, slugify, valueKind } from '@/features/routines/conditions';
import { hasRunData, REF_RE } from '@/features/routines/deps';
import { flattenSteps } from '@/features/routines/ops';
import { tr } from '@/i18n';
import type {
  Condition,
  HttpRequest,
  HttpResponse,
  KeyValue,
  RequestNode,
  Routine,
  RunReport,
  Step,
  StepRunRecord,
} from '@/ipc';
import { camelIdent, IdentPool, kebab, pascal, screamingSnake } from './identifiers';
import { inferFromText, inferJson, typeAtPath, UNKNOWN } from './inferTypes';
import type {
  BindMode,
  BundleIR,
  CondIR,
  CondSide,
  EnvVarIR,
  PathSeg,
  RequestFnIR,
  RoutineFnIR,
  RunDataStatus,
  StepIR,
  Template,
  TypeDecl,
  TypeField,
  ValuePath,
} from './ir';

// Request/routine + cached run data → BundleIR. Reference classification
// mirrors the engine's `resolve_path` precedence (routine/run.rs, frontend
// twin peekRef.ts): `$.` → last request body, step slug (case-insensitive),
// captured var (exact), `inputs.*`, bare vault key — with one extra rule the
// engine gets for free at run time: only steps already *emitted* are in
// scope, so generated code never reads a variable before its declaration.

export interface VaultKeyMeta {
  key: string;
  secret: boolean;
  /** A non-secret literal exists for the export variant (.env.example default). */
  hasDefault: boolean;
}

export interface RoutineSource {
  kind: 'routine';
  routine: Routine;
  /** Subroutine closure, by routine id. */
  childrenById: Map<string, Routine>;
  /** Persisted run report per routine id (main and children). */
  reportsById: Map<string, RunReport | null>;
  /** Workspace requests by id, for `sourceId` steps. */
  requestsById: Map<string, RequestNode>;
  vaultKeys: VaultKeyMeta[];
}

export interface RequestSource {
  kind: 'request';
  node: RequestNode;
  /** Recent history responses (newest first), the type-inference samples. */
  samples: HttpResponse[];
  vaultKeys: VaultKeyMeta[];
}

export type ExportSource = RoutineSource | RequestSource;

const RESPONSE_FIELDS = ['status', 'durationMs', 'headers', 'body'] as const;

interface SlugEntry {
  resultVar: string;
  kind: 'request' | 'subroutine';
  /** Request: inferred body type. Subroutine: the child's flat return type. */
  type: TypeDecl;
  /** Subroutine only: the child's captured var names (they win collisions). */
  childVars?: Set<string>;
}

interface VarEntry {
  varName: string;
  type: TypeDecl;
}

interface Scope {
  idents: IdentPool;
  options: IdentPool;
  /** Lowercased slug → producer, in emission order (already-run steps only). */
  slugs: Map<string, SlugEntry>;
  vars: Map<string, VarEntry>;
  inputs: Set<string>;
  lastRequest: { resultVar: string; bodyType: TypeDecl } | null;
}

interface Ctx {
  fnPool: IdentPool;
  typePool: IdentPool;
  envPool: IdentPool;
  env: Map<string, EnvVarIR>;
  vaultKeys: Map<string, VaultKeyMeta>;
  requests: RequestFnIR[];
  routines: RoutineFnIR[];
  warnings: Set<string>;
  source: RoutineSource | null;
  /** Child routines already analyzed, by routine id. */
  analyzed: Map<string, RoutineFnIR>;
  /** Routine ids on the current analysis stack (cycle guard). */
  visiting: Set<string>;
}

export function analyze(source: ExportSource): BundleIR {
  const ctx: Ctx = {
    fnPool: new IdentPool(),
    typePool: new IdentPool(),
    envPool: new IdentPool(),
    env: new Map(),
    vaultKeys: new Map(source.vaultKeys.map((k) => [k.key, k])),
    requests: [],
    routines: [],
    warnings: new Set(),
    source: source.kind === 'routine' ? source : null,
    analyzed: new Map(),
    visiting: new Set(),
  };

  if (source.kind === 'request') {
    const fn = analyzeRequest(
      source.node.name,
      source.node.request,
      ctx,
      null,
      sampleBodies(source.samples),
    );
    ctx.requests.push(fn);
    return {
      kind: 'request',
      displayName: source.node.name,
      slug: kebab(source.node.name),
      env: [...ctx.env.values()],
      requests: ctx.requests,
      routines: [],
      needsCookieJar: false,
      runData:
        source.samples.length > 0
          ? { state: 'complete', missing: [], missingIds: [] }
          : { state: 'none', missing: [source.node.name], missingIds: [] },
      warnings: [...ctx.warnings],
    };
  }

  const main = analyzeRoutine(source.routine, ctx);
  return {
    kind: 'routine',
    displayName: source.routine.name,
    slug: kebab(source.routine.name),
    env: [...ctx.env.values()],
    requests: ctx.requests,
    routines: [main, ...ctx.routines.filter((r) => r !== main)],
    needsCookieJar: needsCookieJar(source),
    runData: runDataStatus(source),
    warnings: [...ctx.warnings],
  };
}

/** Soft-gate status: which steps (main + closure) lack cached run data. */
export function runDataStatus(source: RoutineSource): RunDataStatus {
  const missing: { name: string; id: string; own: boolean }[] = [];
  let total = 0;
  const visit = (routine: Routine, own: boolean, seen: Set<string>) => {
    if (seen.has(routine.id)) return;
    seen.add(routine.id);
    const report = source.reportsById.get(routine.id) ?? null;
    for (const step of flattenSteps(routine.steps)) {
      if (step.kind === 'delay' || step.kind === 'condition' || step.kind === 'assert') continue;
      total++;
      if (!hasRunData(step, report)) missing.push({ name: step.name, id: step.id, own });
      if (step.kind === 'subroutine' && step.sourceId) {
        const child = source.childrenById.get(step.sourceId);
        if (child) visit(child, false, seen);
      }
    }
  };
  visit(source.routine, true, new Set());
  return {
    state: missing.length === 0 ? 'complete' : missing.length === total ? 'none' : 'partial',
    missing: missing.map((m) => m.name),
    // Only the main routine's own steps are runnable from its canvas.
    missingIds: missing.filter((m) => m.own).map((m) => m.id),
  };
}

function needsCookieJar(source: RoutineSource): boolean {
  const requestSteps = flattenSteps(source.routine.steps).filter((s) => s.kind === 'request');
  if (requestSteps.length < 2) return false;
  if (requestSteps.every((s) => s.kind === 'request' && s.request.options.useCookies === false))
    return false;
  for (const report of source.reportsById.values()) {
    for (const rec of report?.steps ?? []) {
      if (rec.response?.headers.some((h) => h.name.toLowerCase() === 'set-cookie')) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Routine analysis

function analyzeRoutine(routine: Routine, ctx: Ctx): RoutineFnIR {
  const cached = ctx.analyzed.get(routine.id);
  if (cached) return cached;
  ctx.visiting.add(routine.id);

  const report = ctx.source?.reportsById.get(routine.id) ?? null;
  const config = routine.config ?? {};
  const inputs = (config.inputs ?? [])
    .filter((i) => i.name.trim() !== '')
    .map((i) => ({ name: i.name.trim(), default: i.default ?? '' }));

  const fnName = ctx.fnPool.claim(`run${pascal(routine.name)}`);
  const scope: Scope = {
    // Module-level names the routine file uses: namespace imports (`api.*`,
    // `routines.*`) and the emitted utils. Locals must not shadow them.
    idents: new IdentPool([
      'api',
      'routines',
      'options',
      'env',
      'pace',
      'sleep',
      'dig',
      'asText',
      'evalRule',
      'exactlyOne',
      'createPacer',
      'fs',
      'result',
    ]),
    options: new IdentPool(['inputs']),
    slugs: new Map(),
    vars: new Map(),
    inputs: new Set(inputs.map((i) => i.name)),
    lastRequest: null,
  };

  // First pass: how each binding must be declared (duplicate slugs share one
  // `let`; anything first assigned inside a branch is hoisted so it stays
  // visible after the branch, like the engine's flat context).
  const bindPlan = planBindings(routine.steps);
  const hoisted: { name: string; type: TypeDecl }[] = [];

  const notes: string[] = [];
  if (config.continueOnError) {
    notes.push('continueOnError is not carried over: a failed call throws.');
  }
  if ((config.maxDurationMs ?? 0) > 0) {
    notes.push(`Relay caps this routine at ${config.maxDurationMs} ms per run.`);
  }

  const selects: RoutineFnIR['selects'] = [];
  const prompts: RoutineFnIR['prompts'] = [];
  // Subroutine results: the engine stores them in the vars bucket, so they
  // belong in this routine's flat outputs too.
  const subOutputs: RoutineFnIR['resultVars'] = [];

  const bindFor = (name: string, inBranch: boolean, type: TypeDecl): BindMode => {
    const plan = bindPlan.get(name);
    if (plan?.declared) return 'assign';
    if (plan) plan.declared = true;
    if (inBranch) {
      hoisted.push({ name, type });
      return 'hoist';
    }
    return plan && plan.count > 1 ? 'let' : 'const';
  };

  const walk = (list: Step[], inBranch: boolean): StepIR[] => {
    const out: StepIR[] = [];
    for (const step of list) {
      switch (step.kind) {
        case 'request': {
          const request = resolveRequest(step, ctx);
          if (!request) {
            ctx.warnings.add(tr().exportCode.dialog.warnings.sourceRequestMissing(step.name));
            break;
          }
          const rec = recordFor(report, step.id);
          const stepNotes: string[] = [];
          if (step.frozen) stepNotes.push('Frozen in Relay; exported as a live call.');
          const merged = withDefaultHeaders(request, config.defaultHeaders ?? []);
          const fn = analyzeRequest(step.name, merged, ctx, scope, bodySamples(rec));
          fn.notes.push(...stepNotes);
          ctx.requests.push(fn);

          // Resolve the args before the step enters scope — the engine
          // interpolates before storing the outcome, so self-refs don't
          // resolve.
          const args = fn.params.map((p) => ({
            param: p.name,
            value: parseTemplate(p.sourceRef, scope, ctx),
          }));
          const slug = slugify(step.name);
          const existing = scope.slugs.get(slug.toLowerCase());
          const resultVar = existing?.resultVar ?? scope.idents.claim(camelIdent(step.name));
          const bind: BindMode = existing
            ? 'assign'
            : bindFor(resultVar, inBranch, callResultType(fn.responseBodyType));
          scope.slugs.set(slug.toLowerCase(), {
            resultVar,
            kind: 'request',
            type: fn.responseBodyType,
          });
          scope.lastRequest = { resultVar, bodyType: fn.responseBodyType };
          out.push({
            kind: 'call',
            fn: fn.fnName,
            stepName: step.name,
            resultVar,
            bind,
            args,
            notes: stepNotes,
          });
          break;
        }
        case 'extract': {
          const bindings: Extract<StepIR, { kind: 'extract' }>['bindings'] = [];
          for (const capture of step.captures) {
            const name = capture.var.trim();
            if (!name) continue;
            const value = classifyCapturePath(capture.path, scope, ctx);
            const rec = recordFor(report, step.id);
            const sample = rec?.vars?.find((v) => v.name === name)?.value;
            const type = sample != null ? inferFromText(sample) : typeOfPath(value, scope);
            const existing = scope.vars.get(name);
            const varName = existing?.varName ?? scope.idents.claim(camelIdent(name));
            const bind: BindMode = existing ? 'assign' : bindFor(varName, inBranch, type);
            scope.vars.set(name, { varName, type });
            bindings.push({ varName, bind, value, type });
          }
          if (bindings.length > 0) out.push({ kind: 'extract', stepName: step.name, bindings });
          break;
        }
        case 'delay':
          out.push({ kind: 'delay', stepName: step.name, ms: step.ms });
          break;
        case 'select': {
          const name = step.capture.trim();
          if (!name) {
            ctx.warnings.add(tr().exportCode.dialog.warnings.noCaptureName(step.name));
            break;
          }
          const source = classifyCapturePath(step.source, scope, ctx);
          const rec = recordFor(report, step.id);
          const sample = rec?.vars?.find((v) => v.name === name)?.value;
          const sourceType = typeOfPath(source, scope);
          const itemType =
            sample != null
              ? inferFromText(sample)
              : sourceType.kind === 'array'
                ? sourceType.element
                : UNKNOWN;
          const paramName = scope.options.claim(`pick${pascal(name)}`);
          const itemTypeName = ctx.typePool.claim(pascal(name));
          const existing = scope.vars.get(name);
          const varName = existing?.varName ?? scope.idents.claim(camelIdent(name));
          const bind: BindMode = existing ? 'assign' : bindFor(varName, inBranch, itemType);
          scope.vars.set(name, { varName, type: itemType });
          selects.push({ paramName, stepName: step.name, itemTypeName });
          out.push({
            kind: 'select',
            stepName: step.name,
            paramName,
            source,
            itemTypeName,
            itemType,
            resultVar: varName,
            bind,
          });
          break;
        }
        case 'prompt': {
          const name = step.var.trim();
          if (!name) {
            ctx.warnings.add(tr().exportCode.dialog.warnings.noVariableName(step.name));
            break;
          }
          const paramName = scope.options.claim(camelIdent(name));
          const hasDefault = (step.default ?? '') !== '';
          const type: TypeDecl = { kind: 'primitive', name: 'string' };
          const existing = scope.vars.get(name);
          const varName = existing?.varName ?? scope.idents.claim(camelIdent(name));
          const bind: BindMode = existing ? 'assign' : bindFor(varName, inBranch, type);
          scope.vars.set(name, { varName, type });
          prompts.push({ paramName, stepName: step.name, label: step.label, optional: hasDefault });
          out.push({
            kind: 'prompt',
            stepName: step.name,
            paramName,
            default: hasDefault ? parseTemplate(step.default ?? '', scope, ctx) : null,
            resultVar: varName,
            bind,
          });
          break;
        }
        case 'subroutine': {
          const child = step.sourceId ? ctx.source?.childrenById.get(step.sourceId) : undefined;
          if (!child) {
            ctx.warnings.add(tr().exportCode.dialog.warnings.routineMissing(step.name));
            break;
          }
          if (ctx.visiting.has(child.id)) {
            ctx.warnings.add(tr().exportCode.dialog.warnings.circularReference(step.name));
            break;
          }
          const childIR = analyzeRoutine(child, ctx);
          // Args resolve in the caller's context, before the step's slug
          // enters scope (self-refs don't resolve).
          const args = (step.inputs ?? [])
            .filter((a) => a.name.trim() !== '' && a.value.trim() !== '')
            .map((a) => ({ input: a.name.trim(), value: parseTemplate(a.value, scope, ctx) }));
          // The child's interactive options surface on this routine too, so
          // callers can answer nested selects/prompts.
          const forwards: { child: string; parent: string }[] = [];
          for (const sel of childIR.selects) {
            const parent = scope.options.claim(sel.paramName);
            selects.push({ ...sel, paramName: parent, stepName: `${step.name} · ${sel.stepName}` });
            forwards.push({ child: sel.paramName, parent });
          }
          for (const pr of childIR.prompts) {
            const parent = scope.options.claim(pr.paramName);
            prompts.push({ ...pr, paramName: parent, stepName: `${step.name} · ${pr.stepName}` });
            forwards.push({ child: pr.paramName, parent });
          }
          const slug = slugify(step.name);
          const existing = scope.slugs.get(slug.toLowerCase());
          const resultVar = existing?.resultVar ?? scope.idents.claim(camelIdent(step.name));
          const bind: BindMode = existing
            ? 'assign'
            : bindFor(resultVar, inBranch, { kind: 'named', name: childIR.returnTypeName });
          scope.slugs.set(slug.toLowerCase(), {
            resultVar,
            kind: 'subroutine',
            type: childIR.returnType,
            childVars: new Set(childIR.resultVars.map((v) => v.name)),
          });
          if (!existing) {
            subOutputs.push({
              name: slug,
              varName: resultVar,
              type: { kind: 'named', name: childIR.returnTypeName },
            });
          }
          out.push({
            kind: 'subroutine',
            stepName: step.name,
            fnName: childIR.fnName,
            resultVar,
            bind,
            args,
            forwards,
          });
          break;
        }
        case 'condition': {
          out.push({
            kind: 'condition',
            stepName: step.name,
            cond: classifyCondition(condOf(step), scope, ctx),
            thenBranch: walk(step.thenBranch, true),
            elseBranch: walk(step.elseBranch, true),
          });
          break;
        }
        case 'assert': {
          const cond = condOf(step);
          const rules = cond.rules.filter((r) => r.left.trim() !== '');
          if (rules.length === 0) break; // no rules always passes
          out.push({
            kind: 'assert',
            stepName: step.name,
            cond: classifyCondition(cond, scope, ctx),
            text: rules.map(ruleText).join(` ${cond.combinator} `),
          });
          break;
        }
      }
    }
    return out;
  };

  const steps = walk(routine.steps, false);

  const resultVars = [
    ...[...scope.vars.entries()].map(([name, entry]) => ({
      name,
      varName: entry.varName,
      type: entry.type,
    })),
    ...subOutputs,
  ];
  const returnTypeName = ctx.typePool.claim(`${pascal(routine.name)}Result`);
  const ir: RoutineFnIR = {
    fnName,
    routineName: routine.name,
    notes,
    inputs,
    selects,
    prompts,
    config: {
      defaultDelayMs: config.defaultDelayMs ?? 10,
      retryAttempts: config.retryAttempts ?? 0,
      retryBackoffMs: config.retryBackoffMs ?? 500,
    },
    hoisted,
    steps,
    resultVars,
    lastRequestVar: scope.lastRequest?.resultVar ?? null,
    returnTypeName,
    returnType: routineReturnType(scope, resultVars, new Set(hoisted.map((h) => h.name))),
    optionsTypeName: ctx.typePool.claim(`${pascal(routine.name)}Options`),
  };

  ctx.visiting.delete(routine.id);
  ctx.analyzed.set(routine.id, ir);
  if (ctx.source && routine.id !== ctx.source.routine.id) ctx.routines.push(ir);
  return ir;
}

/** The flat outputs object: response fields of the last request, overlaid by
 *  the captured vars (vars win, like the engine's `subroutine_outputs`).
 *  Fields fed by hoisted bindings are optional — their branch may not run. */
function routineReturnType(
  scope: Scope,
  vars: { name: string; varName: string; type: TypeDecl }[],
  hoistedNames: Set<string>,
): TypeDecl {
  const fields: TypeField[] = [];
  if (scope.lastRequest) {
    const optional = hoistedNames.has(scope.lastRequest.resultVar);
    fields.push(
      { name: 'status', type: { kind: 'primitive', name: 'number' }, optional },
      { name: 'durationMs', type: { kind: 'primitive', name: 'number' }, optional },
      {
        name: 'headers',
        type: { kind: 'record', value: { kind: 'primitive', name: 'string' } },
        optional,
      },
      { name: 'body', type: scope.lastRequest.bodyType, optional },
    );
  }
  for (const v of vars) {
    const existing = fields.findIndex((f) => f.name === v.name);
    const field = { name: v.name, type: v.type, optional: hoistedNames.has(v.varName) };
    if (existing === -1) fields.push(field);
    else fields[existing] = field;
  }
  return { kind: 'object', fields };
}

/** Pre-scan every binding name: how often it's assigned and whether its
 *  first assignment sits inside a condition branch. */
function planBindings(steps: Step[]): Map<string, { count: number; declared: boolean }> {
  const plan = new Map<string, { count: number; declared: boolean }>();
  const bump = (name: string) => {
    const entry = plan.get(name);
    if (entry) entry.count++;
    else plan.set(name, { count: 1, declared: false });
  };
  // Names here are pre-dedupe (slug/var as written); collisions across kinds
  // are resolved later by the IdentPool, which only ever splits names apart —
  // a split name can't gain assignments, so the plan stays a safe upper bound.
  for (const s of flattenSteps(steps)) {
    if (s.kind === 'request' || s.kind === 'subroutine') bump(camelIdent(s.name));
    if (s.kind === 'extract') for (const c of s.captures) if (c.var.trim()) bump(camelIdent(c.var));
    if (s.kind === 'select' && s.capture.trim()) bump(camelIdent(s.capture));
    if (s.kind === 'prompt' && s.var.trim()) bump(camelIdent(s.var));
  }
  return plan;
}

function resolveRequest(step: Extract<Step, { kind: 'request' }>, ctx: Ctx): HttpRequest | null {
  if (!step.sourceId) return step.request;
  const node = ctx.source?.requestsById.get(step.sourceId);
  return node ? node.request : null;
}

/** Routine default headers, a step's own (enabled) header winning by name. */
function withDefaultHeaders(request: HttpRequest, defaults: KeyValue[]): HttpRequest {
  const extra = defaults.filter(
    (d) =>
      (d.enabled ?? true) &&
      d.name !== '' &&
      !request.headers.some(
        (h) => (h.enabled ?? true) && h.name.toLowerCase() === d.name.toLowerCase(),
      ),
  );
  if (extra.length === 0) return request;
  return { ...request, headers: [...request.headers, ...extra] };
}

// ---------------------------------------------------------------------------
// Request analysis

function sampleBodies(samples: HttpResponse[]): unknown[] {
  const out: unknown[] = [];
  for (const response of samples) {
    const body = response.body;
    if (typeof body === 'object' && body !== null && 'text' in body) {
      try {
        out.push(JSON.parse(body.text.text));
      } catch {
        out.push(body.text.text);
      }
    }
  }
  return out;
}

function bodySamples(rec: StepRunRecord | null): unknown[] {
  return rec?.response ? sampleBodies([rec.response]) : [];
}

function recordFor(report: RunReport | null, stepId: string): StepRunRecord | null {
  return report?.steps.find((r) => r.stepId === stepId) ?? null;
}

/**
 * One request step → one exported function. Non-env references become typed
 * string parameters (interpolation is text-based in the engine); vault keys
 * read from the generated env module inside the function.
 */
function analyzeRequest(
  name: string,
  request: HttpRequest,
  ctx: Ctx,
  scope: Scope | null,
  samples: unknown[],
): RequestFnIR {
  const fnName = ctx.fnPool.claim(camelIdent(name));
  const paramPool = new IdentPool(['env', 'body', 'response']);
  const params = new Map<string, string>();

  // Each distinct non-env ref becomes one parameter, named for its last
  // meaningful path segment (`login.body.access_token` → `accessToken`).
  const paramFor = (raw: string): string => {
    const existing = params.get(raw);
    if (existing) return existing;
    const segs = raw.replace(/^\$\./, '').split('.').filter(Boolean);
    const base = camelIdent(segs.at(-1) ?? raw, 'value');
    const name = paramPool.claim(base);
    params.set(raw, name);
    return name;
  };

  const template = (text: string): Template => {
    const parts: Template = [];
    let last = 0;
    for (const m of text.matchAll(REF_RE)) {
      if (m.index > last) parts.push({ kind: 'lit', text: text.slice(last, m.index) });
      const raw = m[1];
      const env = envRef(raw, scope, ctx);
      if (env) {
        parts.push({ kind: 'ref', path: env });
      } else if (scope === null) {
        // Outside a routine only vault keys resolve; keep the ref literal.
        ctx.warnings.add(tr().exportCode.dialog.warnings.noSourceHere(name, raw));
        parts.push({ kind: 'lit', text: m[0] });
      } else {
        parts.push({ kind: 'ref', path: { kind: 'var', varName: paramFor(raw), path: [] } });
      }
      last = m.index + m[0].length;
    }
    if (last < text.length) parts.push({ kind: 'lit', text: text.slice(last) });
    return parts;
  };

  const url = template(finalUrl(request));
  const headers = enabledHeaders(request).map((h) => ({
    name: h.name,
    value: template(h.value),
  }));

  const body = ((): RequestFnIR['body'] => {
    switch (request.body.type) {
      case 'none':
        return { kind: 'none' };
      case 'json':
        return { kind: 'json', text: template(request.body.value.text) };
      case 'graphql':
        // Compose the JSON POST payload, then template it — {{refs}} inside
        // the query/variables become function params, same as a json body.
        return {
          kind: 'json',
          text: template(graphqlPayload(request.body.value.query, request.body.value.variables)),
        };
      case 'text':
        return {
          kind: 'text',
          text: template(request.body.value.text),
          contentType: request.body.value.contentType,
        };
      case 'form':
        return {
          kind: 'form',
          fields: request.body.value.fields
            .filter((f) => (f.enabled ?? true) && f.name !== '')
            .map((f) => ({ name: f.name, value: template(f.value) })),
        };
      case 'multipart':
        return {
          kind: 'multipart',
          fields: request.body.value.fields
            .filter((f) => (f.enabled ?? true) && f.name !== '')
            .map((f) => ({
              name: f.name,
              value: template(f.value),
              filePath: f.filePath != null ? template(f.filePath) : null,
              contentType: f.contentType ?? null,
            })),
        };
      case 'file':
        return {
          kind: 'file',
          path: template(request.body.value.path),
          contentType: request.body.value.contentType,
        };
    }
  })();

  const notes: string[] = [];
  if (!request.options.verifyTls) {
    notes.push(
      'TLS verification is off in Relay; run with NODE_TLS_REJECT_UNAUTHORIZED=0 to match.',
    );
  }

  const responseBodyType = samples.length > 0 ? inferJson(samples) : UNKNOWN;
  return {
    fnName,
    stepName: name,
    method: request.method.toUpperCase(),
    docUrl: request.url,
    notes,
    url,
    headers,
    body,
    options: {
      timeoutMs: request.options.timeoutMs,
      followRedirects: request.options.followRedirects,
      maxRedirects: request.options.maxRedirects,
      verifyTls: request.options.verifyTls,
      useCookies: request.options.useCookies ?? true,
    },
    params: [...params.entries()].map(([raw, name]) => ({ name, sourceRef: `{{${raw}}}` })),
    responseTypeName: ctx.typePool.claim(`${pascal(name)}Body`),
    responseBodyType,
    hasRunData: samples.length > 0,
  };
}

// ---------------------------------------------------------------------------
// Reference classification (routine scope)

/** Bare single-segment vault key → env ref, the grammar's lowest precedence
 *  bucket — but the only one that exists outside a routine. */
function envRef(raw: string, scope: Scope | null, ctx: Ctx): ValuePath | null {
  if (raw.includes('.') || raw.startsWith('$')) return null;
  // Inside a routine, any step/var/input of the same name shadows the vault.
  if (scope) {
    if (scope.slugs.has(slugify(raw).toLowerCase()) || scope.vars.has(raw) || raw === 'inputs')
      return null;
  }
  const meta = ctx.vaultKeys.get(raw);
  if (!meta) return null;
  let entry = ctx.env.get(raw);
  if (!entry) {
    entry = {
      envName: ctx.envPool.claim(screamingSnake(raw)),
      vaultKey: raw,
      secret: meta.secret,
      hasDefault: meta.hasDefault,
    };
    ctx.env.set(raw, entry);
  }
  return { kind: 'env', envName: entry.envName, secret: entry.secret };
}

/** Engine-precedence classification of one reference path. */
function classifyRef(raw: string, scope: Scope, ctx: Ctx): ValuePath {
  const path = raw.trim().replace(/^\{\{\s*|\s*\}\}$/g, '');
  if (!path) return { kind: 'unresolved', raw };

  if (path.startsWith('$.')) {
    if (!scope.lastRequest) return { kind: 'unresolved', raw: path };
    return {
      kind: 'step',
      resultVar: scope.lastRequest.resultVar,
      path: ['body', ...path.slice(2).split('.').filter(Boolean)].map((seg) => ({
        kind: 'lit',
        seg,
      })),
    };
  }

  const segs = path.split('.');
  const head = segs[0];

  // 1 · Step outcome by slug (case-insensitive, like the engine).
  const slugEntry = scope.slugs.get(head.toLowerCase());
  if (slugEntry) return stepRef(slugEntry, segs.slice(1));

  // 2 · Captured var, exact name.
  const varEntry = scope.vars.get(head);
  if (varEntry) {
    return {
      kind: 'var',
      varName: varEntry.varName,
      path: segs.slice(1).map((seg) => ({ kind: 'lit', seg })),
    };
  }

  // 3 · Inputs.
  if (head === 'inputs' && segs.length === 2 && scope.inputs.has(segs[1])) {
    return { kind: 'input', name: segs[1] };
  }

  // 4 · Vault key.
  const env = envRef(path, scope, ctx);
  if (env) return env;

  return { kind: 'unresolved', raw: path };
}

/** Address into a step result. Requests and subroutines share the flat
 *  `status`/`durationMs`/`headers`/`body` surface; a subroutine's own vars
 *  win a name collision, mirroring `subroutine_outputs`. */
function stepRef(entry: SlugEntry, rest: string[]): ValuePath {
  const lit = (segs: string[]): PathSeg[] => segs.map((seg) => ({ kind: 'lit', seg }));
  if (rest.length === 0) {
    return {
      kind: 'step',
      resultVar: entry.resultVar,
      path: entry.kind === 'request' ? lit(['body']) : [],
    };
  }
  const sub = rest[0];
  if (entry.kind === 'subroutine' && entry.childVars?.has(sub)) {
    return { kind: 'step', resultVar: entry.resultVar, path: lit(rest) };
  }
  if (sub === 'headers' && rest.length > 1) {
    // Header names are case-insensitive and may contain dots — the generated
    // headers object is lowercase-keyed, so join what follows into one key.
    return {
      kind: 'step',
      resultVar: entry.resultVar,
      path: lit(['headers', rest.slice(1).join('.').toLowerCase()]),
    };
  }
  if ((RESPONSE_FIELDS as readonly string[]).includes(sub)) {
    return { kind: 'step', resultVar: entry.resultVar, path: lit(rest) };
  }
  // Unknown selector: default to the body dig, like `resolve_path`.
  return { kind: 'step', resultVar: entry.resultVar, path: lit(['body', ...rest]) };
}

/**
 * Capture-path semantics (`resolve_capture_path`): a single fully-wrapped
 * `{{ref}}` keeps plain-path meaning; embedded refs become dynamic segments
 * (`items.{{idx}}.id` digs with a computed index).
 */
function classifyCapturePath(text: string, scope: Scope, ctx: Ctx): ValuePath {
  const t = text.trim();
  const whole = /^\{\{\s*([^{}]*?)\s*\}\}$/.exec(t);
  if (whole) return classifyRef(whole[1], scope, ctx);
  if (!t.includes('{{')) return classifyRef(t, scope, ctx);

  // Mixed template: every segment must be either fully literal or exactly
  // one embedded ref — a ref fused to literal text inside one segment can't
  // be resolved statically.
  const segs = t.split('.');
  const headRe = /^\{\{\s*(.*?)\s*\}\}$/;
  if (headRe.test(segs[0]) || segs[0] === '') return { kind: 'unresolved', raw: t };
  let idx = 1;
  // The head may span several dots (e.g. `login.body.items`): extend it until
  // a segment carries a ref.
  while (idx < segs.length && !segs[idx].includes('{{')) idx++;
  const base = classifyRef(segs.slice(0, idx).join('.'), scope, ctx);
  if (base.kind === 'unresolved' || base.kind === 'env' || base.kind === 'input') {
    return base.kind === 'unresolved' ? base : { kind: 'unresolved', raw: t };
  }
  const extra: PathSeg[] = [];
  for (const seg of segs.slice(idx)) {
    const m = headRe.exec(seg);
    if (m) {
      const expr = classifyRef(m[1], scope, ctx);
      if (expr.kind === 'unresolved') return { kind: 'unresolved', raw: t };
      extra.push({ kind: 'dyn', expr });
    } else if (seg.includes('{{') || seg.includes('}}')) {
      return { kind: 'unresolved', raw: t };
    } else {
      extra.push({ kind: 'lit', seg });
    }
  }
  return { ...base, path: [...base.path, ...extra] };
}

function classifyCondition(cond: Condition, scope: Scope, ctx: Ctx): CondIR {
  return {
    combinator: cond.combinator,
    rules: cond.rules
      .filter((r) => r.left.trim() !== '')
      .map((r) => ({
        left: classifySide(r.left, scope, ctx),
        op: r.op,
        right: classifySide(r.right ?? '', scope, ctx),
      })),
  };
}

/** A condition rule side, read the way `rule_side` reads it. */
function classifySide(side: string, scope: Scope, ctx: Ctx): CondSide {
  const kind = valueKind(side);
  const t = side.trim();
  switch (kind) {
    case 'empty':
      return { kind: 'empty' };
    case 'number':
      return { kind: 'lit', value: Number(t) };
    case 'const':
      return { kind: 'lit', value: t === 'null' ? null : t === 'true' };
    case 'text':
      return { kind: 'lit', value: t.slice(1, -1) };
    case 'path':
      return { kind: 'value', path: classifyRef(t, scope, ctx) };
  }
}

/** Best-effort static type of a classified path, for extract/select vars
 *  that have no cached sample. */
function typeOfPath(path: ValuePath, scope: Scope): TypeDecl {
  if (path.kind === 'env' || path.kind === 'input') return { kind: 'primitive', name: 'string' };
  if (path.kind === 'unresolved') return UNKNOWN;
  const litPrefix: string[] = [];
  for (const seg of path.path) {
    if (seg.kind !== 'lit') return UNKNOWN;
    litPrefix.push(seg.seg);
  }
  if (path.kind === 'var') {
    const entry = [...scope.vars.values()].find((v) => v.varName === path.varName);
    return entry ? (typeAtPath(entry.type, litPrefix) ?? UNKNOWN) : UNKNOWN;
  }
  const entry = [...scope.slugs.values()].find((s) => s.resultVar === path.resultVar);
  if (!entry) return UNKNOWN;
  const [head, ...rest] = litPrefix;
  if (head === 'status' || head === 'durationMs') return { kind: 'primitive', name: 'number' };
  if (head === 'headers')
    return rest.length > 0
      ? { kind: 'primitive', name: 'string' }
      : { kind: 'record', value: { kind: 'primitive', name: 'string' } };
  if (entry.kind === 'subroutine') {
    return typeAtPath(entry.type, litPrefix) ?? UNKNOWN;
  }
  if (head === 'body' || head === undefined) {
    return typeAtPath(entry.type, rest) ?? UNKNOWN;
  }
  return UNKNOWN;
}

/** Interpolated text in routine scope → Template (unresolved refs stay
 *  literal, with a warning). */
function parseTemplate(text: string, scope: Scope, ctx: Ctx): Template {
  const parts: Template = [];
  let last = 0;
  for (const m of text.matchAll(REF_RE)) {
    if (m.index > last) parts.push({ kind: 'lit', text: text.slice(last, m.index) });
    const path = classifyRef(m[1], scope, ctx);
    if (path.kind === 'unresolved') {
      ctx.warnings.add(tr().exportCode.dialog.warnings.unresolved(m[1]));
      parts.push({ kind: 'lit', text: m[0] });
    } else {
      parts.push({ kind: 'ref', path });
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ kind: 'lit', text: text.slice(last) });
  return parts;
}

/** The `CallResult<T>` shape, for hoisted declarations. */
function callResultType(body: TypeDecl): TypeDecl {
  return {
    kind: 'object',
    fields: [
      { name: 'status', type: { kind: 'primitive', name: 'number' }, optional: false },
      { name: 'durationMs', type: { kind: 'primitive', name: 'number' }, optional: false },
      {
        name: 'headers',
        type: { kind: 'record', value: { kind: 'primitive', name: 'string' } },
        optional: false,
      },
      { name: 'body', type: body, optional: false },
    ],
  };
}
