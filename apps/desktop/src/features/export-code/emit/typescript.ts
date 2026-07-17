import type {
  BundleIR,
  CondIR,
  CondSide,
  PathSeg,
  RequestFnIR,
  RoutineFnIR,
  StepIR,
  Template,
  TypeDecl,
  ValuePath,
} from '../ir';
import { docBlock } from './docs';
import { clientFile, compareFile, cookiesFile, envFile } from './runtime';
import { printType, propAccess, propKey } from './tsPrinter';
import type { BundleFile, EmitOptions, Emitter } from './types';

// BundleIR → TypeScript or JavaScript source files. One generator, two
// flavors: JS drops annotations and documents shapes as JSDoc instead.
// Env files are deliberately absent — the Rust side composes .env.example
// and .env so secret values never pass through here (CLAUDE.md #8).

const STR: TypeDecl = { kind: 'primitive', name: 'string' };
const NUM: TypeDecl = { kind: 'primitive', name: 'number' };
const UNKNOWN: TypeDecl = { kind: 'unknown' };

interface F {
  ts: boolean;
  /** Import specifier extension ('' for TS, '.js' for JS). */
  ext: string;
}

/** Module-level helpers a file body turned out to need. */
interface Used {
  dig: boolean;
  asText: boolean;
  sleep: boolean;
  pacer: boolean;
  compare: boolean;
  env: boolean;
  api: boolean;
  routines: boolean;
  /** Named types referenced by emitted annotations/casts (TS imports). */
  typeNames: Set<string>;
}

const newUsed = (): Used => ({
  dig: false,
  asText: false,
  sleep: false,
  pacer: false,
  compare: false,
  env: false,
  api: false,
  routines: false,
  typeNames: new Set(),
});

interface Shapes {
  /** resultVar → result shape (request CallResult body / subroutine flat). */
  result: Map<string, { kind: 'call' | 'sub'; type: TypeDecl }>;
  varType: Map<string, TypeDecl>;
  /** Bindings that may be undefined (declared `let …;` up front). */
  hoisted: Set<string>;
  /** Var name → access expression, when vars aren't bare locals (`params.x`). */
  varCode: Map<string, string> | null;
}

const newShapes = (): Shapes => ({
  result: new Map(),
  varType: new Map(),
  hoisted: new Set(),
  varCode: null,
});

interface Expr {
  code: string;
  type: TypeDecl;
  maybeUndefined: boolean;
}

export const typescriptEmitter: Emitter = {
  id: 'typescript',
  emit(ir: BundleIR, opts: EmitOptions): BundleFile[] {
    const f: F = { ts: opts.flavor === 'ts', ext: opts.flavor === 'ts' ? '' : '.js' };
    const x = f.ts ? 'ts' : 'js';
    const files: BundleFile[] = [];
    const anyCondition = ir.routines.some((r) => hasCondition(r.steps));

    for (const fn of ir.requests) files.push(requestFile(fn, ir, f, x));
    if (ir.requests.length > 0) {
      files.push({
        relPath: `src/requests/index.${x}`,
        contents: ir.requests
          .map((fn) => `export { ${fn.fnName} } from './${fn.fnName}${f.ext}';\n`)
          .join(''),
      });
    }

    const [main, ...children] = ir.routines;
    if (main) files.push(routineFile(main, ir, f, x, true));
    for (const child of children) files.push(routineFile(child, ir, f, x, false));
    if (children.length > 0) {
      files.push({
        relPath: `src/routines/index.${x}`,
        contents: children
          .map((r) => `export { ${r.fnName} } from './${r.fnName}${f.ext}';\n`)
          .join(''),
      });
    }

    if (f.ts) files.push(typesFile(ir));
    files.push({ relPath: `src/client.${x}`, contents: clientFile(f, ir.needsCookieJar) });
    if (ir.needsCookieJar) files.push({ relPath: `src/cookies.${x}`, contents: cookiesFile(f) });
    if (anyCondition) files.push({ relPath: `src/compare.${x}`, contents: compareFile(f) });
    if (ir.env.length > 0) {
      files.push({
        relPath: `src/env.${x}`,
        contents: envFile(
          f,
          ir.env.map((e) => e.envName),
          opts.zeroDeps,
        ),
      });
    }
    files.push(indexFile(ir, f, x));

    files.push({ relPath: 'README.md', contents: readme(ir, opts) });
    if (opts.standalone) {
      files.push(mainFile(ir, f, x));
      files.push({ relPath: 'package.json', contents: packageJson(ir, opts) });
      if (f.ts) files.push({ relPath: 'tsconfig.json', contents: TSCONFIG });
      files.push({ relPath: '.gitignore', contents: 'node_modules/\n.env\n' });
    }
    return files;
  },
};

function hasCondition(steps: StepIR[]): boolean {
  return steps.some(
    (s) =>
      (s.kind === 'assert' && s.cond.rules.length > 0) ||
      (s.kind === 'condition' &&
        (s.cond.rules.length > 0 || hasCondition(s.thenBranch) || hasCondition(s.elseBranch))),
  );
}

// ---------------------------------------------------------------------------
// Expressions

function pathExpr(path: ValuePath, sh: Shapes, safe: boolean, used: Used, f: F): Expr {
  switch (path.kind) {
    case 'env':
      used.env = true;
      return { code: `env.${path.envName}`, type: STR, maybeUndefined: false };
    case 'input':
      return { code: `inputs${propAccess(path.name, false)}`, type: STR, maybeUndefined: false };
    case 'unresolved':
      return { code: 'undefined', type: UNKNOWN, maybeUndefined: true };
    case 'var': {
      const code = sh.varCode?.get(path.varName) ?? path.varName;
      const base: Expr = {
        code,
        type: sh.varType.get(path.varName) ?? UNKNOWN,
        maybeUndefined: sh.hoisted.has(path.varName),
      };
      return walkSegs(base, path.path, sh, safe, used, f);
    }
    case 'step': {
      const entry = sh.result.get(path.resultVar);
      const base: Expr = {
        code: path.resultVar,
        type:
          entry === undefined
            ? UNKNOWN
            : entry.kind === 'call'
              ? callResultShape(entry.type)
              : entry.type,
        maybeUndefined: sh.hoisted.has(path.resultVar),
      };
      return walkSegs(base, path.path, sh, safe, used, f);
    }
  }
}

/** The shape `apiFetch` resolves to, for typed path walking. */
function callResultShape(body: TypeDecl): TypeDecl {
  return {
    kind: 'object',
    fields: [
      { name: 'status', type: NUM, optional: false },
      { name: 'statusText', type: STR, optional: false },
      { name: 'headers', type: { kind: 'record', value: STR }, optional: false },
      { name: 'body', type: body, optional: false },
      { name: 'durationMs', type: NUM, optional: false },
      { name: 'url', type: STR, optional: false },
    ],
  };
}

/** Typed property walk; anything the type can't guarantee falls back to a
 *  runtime `dig` (undefined when missing, like the engine). */
function walkSegs(base: Expr, segs: PathSeg[], sh: Shapes, safe: boolean, used: Used, f: F): Expr {
  let cur = base;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const type = cur.type;
    if (
      seg.kind === 'dyn' ||
      type.kind === 'unknown' ||
      type.kind === 'union' ||
      type.kind === 'named'
    ) {
      return digRest(cur, segs.slice(i), sh, safe, used, f);
    }
    const opt = safe || cur.maybeUndefined;
    if (type.kind === 'object') {
      const field = type.fields.find((x) => x.name === seg.seg);
      if (field === undefined) return digRest(cur, segs.slice(i), sh, safe, used, f);
      cur = {
        code: cur.code + propAccess(seg.seg, opt),
        type: field.type,
        maybeUndefined: cur.maybeUndefined || field.optional,
      };
    } else if (type.kind === 'array') {
      if (!/^\d+$/.test(seg.seg)) return digRest(cur, segs.slice(i), sh, safe, used, f);
      cur = {
        code: `${cur.code}${opt ? '?.' : ''}[${Number(seg.seg)}]`,
        type: type.element,
        maybeUndefined: true,
      };
    } else if (type.kind === 'record') {
      cur = {
        code: `${cur.code}${opt ? '?.' : ''}[${JSON.stringify(seg.seg)}]`,
        type: type.value,
        maybeUndefined: cur.maybeUndefined,
      };
    } else {
      // Scalar with segments left: never resolves, mirror dig's undefined.
      return digRest(cur, segs.slice(i), sh, safe, used, f);
    }
  }
  return cur;
}

function digRest(base: Expr, segs: PathSeg[], sh: Shapes, safe: boolean, used: Used, f: F): Expr {
  used.dig = true;
  const parts = segs.map((seg) =>
    seg.kind === 'lit'
      ? JSON.stringify(seg.seg)
      : textOf(pathExpr(seg.expr, sh, safe, used, f), used),
  );
  return {
    code: `dig(${base.code}, [${parts.join(', ')}])`,
    type: UNKNOWN,
    maybeUndefined: true,
  };
}

/** Stringify an expression the way the engine's `value_to_string` does. */
function textOf(expr: Expr, used: Used): string {
  if (expr.type.kind === 'primitive' && expr.type.name === 'string' && !expr.maybeUndefined) {
    return expr.code;
  }
  if (
    expr.type.kind === 'primitive' &&
    (expr.type.name === 'number' || expr.type.name === 'boolean')
  ) {
    return `String(${expr.code})`;
  }
  used.asText = true;
  return `asText(${expr.code})`;
}

/** How an expression appears inside a template literal. */
function interp(expr: Expr, used: Used): string {
  if (expr.type.kind === 'primitive' && expr.type.name !== 'null') return expr.code;
  used.asText = true;
  return `asText(${expr.code})`;
}

function escapeTemplateText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
}

function templateExpr(tpl: Template, sh: Shapes, used: Used, f: F): string {
  if (tpl.length === 0) return "''";
  if (tpl.length === 1 && tpl[0].kind === 'lit') return JSON.stringify(tpl[0].text);
  if (tpl.length === 1 && tpl[0].kind === 'ref') {
    return textOf(pathExpr(tpl[0].path, sh, false, used, f), used);
  }
  const inner = tpl
    .map((part) =>
      part.kind === 'lit'
        ? escapeTemplateText(part.text)
        : `\${${interp(pathExpr(part.path, sh, false, used, f), used)}}`,
    )
    .join('');
  return `\`${inner}\``;
}

function condExpr(cond: CondIR, sh: Shapes, used: Used, f: F): string {
  used.compare = true;
  const side = (s: CondSide): string => {
    if (s.kind === 'empty') return 'undefined';
    if (s.kind === 'lit') return JSON.stringify(s.value);
    return pathExpr(s.path, sh, true, used, f).code;
  };
  const rules = cond.rules.map((r) => `evalRule(${side(r.left)}, '${r.op}', ${side(r.right)})`);
  if (cond.combinator === 'xor' && rules.length > 1) return `exactlyOne(${rules.join(', ')})`;
  return rules.join(cond.combinator === 'or' ? ' || ' : ' && ');
}

// ---------------------------------------------------------------------------
// Request function files

function requestFile(fn: RequestFnIR, ir: BundleIR, f: F, x: string): BundleFile {
  const used = newUsed();
  const sh = newShapes();
  if (fn.params.length > 0) {
    sh.varCode = new Map(fn.params.map((p) => [p.name, `params.${p.name}`]));
    for (const p of fn.params) sh.varType.set(p.name, STR);
  }

  const lines: string[] = [];
  const needsFs =
    fn.body.kind === 'file' ||
    (fn.body.kind === 'multipart' && fn.body.fields.some((p) => p.filePath));

  // Headers, with the body-implied content type unless the user set one.
  const headerRows = fn.headers.map((h) => ({
    name: h.name,
    expr: templateExpr(h.value, sh, used, f),
  }));
  const bodyContentType =
    fn.body.kind === 'json'
      ? 'application/json'
      : fn.body.kind === 'text' || fn.body.kind === 'file'
        ? fn.body.contentType
        : null;
  if (
    bodyContentType !== null &&
    !headerRows.some((h) => h.name.toLowerCase() === 'content-type')
  ) {
    headerRows.push({ name: 'Content-Type', expr: JSON.stringify(bodyContentType) });
  }
  const headerMap = new Map(headerRows.map((h) => [h.name.toLowerCase(), h]));

  const pre: string[] = [];
  let bodyExpr: string | null = null;
  switch (fn.body.kind) {
    case 'none':
      break;
    case 'json':
      bodyExpr = templateExpr(fn.body.text, sh, used, f);
      break;
    case 'text':
      bodyExpr = templateExpr(fn.body.text, sh, used, f);
      break;
    case 'form': {
      const entries = fn.body.fields.map(
        (fl) => `    [${JSON.stringify(fl.name)}, ${templateExpr(fl.value, sh, used, f)}],`,
      );
      bodyExpr = `new URLSearchParams([\n${entries.join('\n')}\n  ])`;
      break;
    }
    case 'multipart': {
      pre.push('  const form = new FormData();');
      for (const part of fn.body.fields) {
        if (part.filePath) {
          const pathExprText = templateExpr(part.filePath, sh, used, f);
          const blob = part.contentType
            ? `new Blob([await readFile(${pathExprText})], { type: ${JSON.stringify(part.contentType)} })`
            : `new Blob([await readFile(${pathExprText})])`;
          pre.push(
            `  form.append(${JSON.stringify(part.name)}, ${blob}, basename(${pathExprText}));`,
          );
        } else {
          pre.push(
            `  form.append(${JSON.stringify(part.name)}, ${templateExpr(part.value, sh, used, f)});`,
          );
        }
      }
      bodyExpr = 'form';
      break;
    }
    case 'file':
      bodyExpr = `new Blob([await readFile(${templateExpr(fn.body.path, sh, used, f)})])`;
      break;
  }

  const optionDiffs: string[] = [];
  const o = fn.options;
  if (o.timeoutMs !== 30000)
    optionDiffs.push(`timeoutMs: ${o.timeoutMs === null ? 'null' : o.timeoutMs}`);
  if (!o.followRedirects) optionDiffs.push('followRedirects: false');
  if (o.maxRedirects !== null && o.maxRedirects !== 10)
    optionDiffs.push(`maxRedirects: ${o.maxRedirects}`);
  if (!o.useCookies && ir.needsCookieJar) optionDiffs.push('useCookies: false');
  const optionsArg =
    optionDiffs.length > 0 ? `{ ${optionDiffs.join(', ')}, ...overrides }` : 'overrides';

  const urlExpr = templateExpr(fn.url, sh, used, f);
  const initParts: string[] = [];
  if (headerMap.size > 0) {
    const rows = [...headerMap.values()].map((h) => `      ${propKey(h.name)}: ${h.expr},`);
    initParts.push(`    headers: {\n${rows.join('\n')}\n    },`);
  }
  if (bodyExpr !== null) initParts.push(`    body: ${bodyExpr},`);
  const init = initParts.length > 0 ? `{\n${initParts.join('\n')}\n  }` : '{}';

  const paramsType = `{ ${fn.params.map((p) => `${p.name}: string`).join('; ')} }`;
  const paramsSig = fn.params.length > 0 ? `params${f.ts ? `: ${paramsType}` : ''}, ` : '';
  const generic = f.ts ? `<${fn.responseTypeName}>` : '';

  const doc = docBlock([
    fn.stepName,
    `${fn.method} ${fn.docUrl || '(no URL)'}`,
    ...fn.notes,
    ...(fn.hasRunData ? [] : ['Response type unknown: run this step in Relay to infer it.']),
    ...(f.ts
      ? []
      : [
          ...(fn.params.length > 0 ? [`@param {${paramsType}} params`] : []),
          '@param {CallOptions} [overrides]',
          `@returns {Promise<CallResult<${fn.responseTypeName}>>}`,
        ]),
  ]);

  lines.push(doc.trimEnd());
  lines.push(
    `export async function ${fn.fnName}(${paramsSig}overrides${f.ts ? '?: CallOptions' : ''})${
      f.ts ? `: Promise<CallResult<${fn.responseTypeName}>>` : ''
    } {`,
  );
  lines.push(...pre);
  lines.push(
    `  return apiFetch${generic}(${JSON.stringify(fn.method)}, ${urlExpr}, ${init}, ${optionsArg});`,
  );
  lines.push('}');

  const imports: string[] = [];
  if (needsFs) {
    imports.push(`import { readFile } from 'node:fs/promises';`);
    if (fn.body.kind === 'multipart') imports.push(`import { basename } from 'node:path';`);
  }
  const clientVals = ['apiFetch', ...(used.asText ? ['asText'] : [])];
  imports.push(`import { ${clientVals.join(', ')} } from '../client${f.ext}';`);
  if (f.ts) imports.push(`import type { CallOptions, CallResult } from '../client';`);
  if (used.env) imports.push(`import { env } from '../env${f.ext}';`);
  if (f.ts) imports.push(`import type { ${fn.responseTypeName} } from '../types';`);

  const typedef = f.ts
    ? ''
    : `/** @typedef {${printType(fn.responseBodyType)}} ${fn.responseTypeName} */\n\n`;

  return {
    relPath: `src/requests/${fn.fnName}.${x}`,
    contents: `${imports.join('\n')}\n\n${typedef}${lines.join('\n')}\n`,
  };
}

// ---------------------------------------------------------------------------
// Routine files

function routineFile(r: RoutineFnIR, ir: BundleIR, f: F, x: string, isMain: boolean): BundleFile {
  const used = newUsed();
  const sh = newShapes();
  for (const h of r.hoisted) sh.hoisted.add(h.name);
  const rel = isMain ? './' : '../';

  const members = optionMembers(r);
  const hasOptions = members.length > 0;
  const required = members.some((m) => !m.optional);

  const body: string[] = [];
  if (r.inputs.length > 0) {
    const defaults = r.inputs
      .map((i) => `${propKey(i.name)}: ${JSON.stringify(i.default)}`)
      .join(', ');
    body.push(`  const inputs = { ${defaults}, ...options.inputs };`);
  }
  const callCount = countCalls(r.steps);
  const paced = callCount > 1 && r.config.defaultDelayMs > 0;
  if (paced) {
    used.pacer = true;
    body.push(`  const pace = createPacer(${r.config.defaultDelayMs});`);
  }
  for (const h of r.hoisted) {
    collectTypeNames(h.type, used.typeNames);
    body.push(`  let ${h.name}${f.ts ? `: ${printType(h.type)} | undefined` : ''};`);
  }
  if (body.length > 0) body.push('');

  body.push(...emitSteps(r.steps, '  ', { r, ir, sh, used, f, paced }));

  body.push('');
  body.push(...returnStmt(r, sh, '  '));

  const doc = docBlock([
    r.routineName,
    ...r.notes,
    ...(f.ts
      ? []
      : hasOptions
        ? [`@param {${r.optionsTypeName}} options`, `@returns {Promise<${r.returnTypeName}>}`]
        : [`@returns {Promise<${r.returnTypeName}>}`]),
  ]);

  const optionsSig = hasOptions
    ? `options${f.ts ? `: ${r.optionsTypeName}` : ''}${required ? '' : ' = {}'}`
    : '';
  const fnLines = [
    doc.trimEnd(),
    `export async function ${r.fnName}(${optionsSig})${f.ts ? `: Promise<${r.returnTypeName}>` : ''} {`,
    ...body,
    '}',
  ];

  const imports: string[] = [];
  if (used.api) imports.push(`import * as api from '${rel}requests${f.ts ? '' : '/index.js'}';`);
  if (used.routines) {
    imports.push(
      isMain
        ? `import * as routines from './routines${f.ts ? '' : '/index.js'}';`
        : `import * as routines from './index${f.ext}';`,
    );
  }
  const clientBits = [
    used.pacer ? 'createPacer' : null,
    used.sleep ? 'sleep' : null,
    used.dig ? 'dig' : null,
    used.asText ? 'asText' : null,
  ].filter((b): b is string => b !== null);
  if (clientBits.length > 0) {
    imports.push(`import { ${clientBits.join(', ')} } from '${rel}client${f.ext}';`);
  }
  if (used.compare) {
    imports.push(`import { evalRule, exactlyOne } from '${rel}compare${f.ext}';`);
  }
  if (used.env) imports.push(`import { env } from '${rel}env${f.ext}';`);
  if (f.ts) {
    const names = new Set<string>([r.returnTypeName]);
    if (hasOptions) names.add(r.optionsTypeName);
    for (const s of r.selects) names.add(s.itemTypeName);
    for (const n of used.typeNames) names.add(n);
    imports.push(`import type { ${[...names].sort().join(', ')} } from '${rel}types';`);
  }

  const typedefs = f.ts ? '' : jsTypedefs(r);

  return {
    relPath: isMain ? `src/routine.${x}` : `src/routines/${r.fnName}.${x}`,
    contents: `${imports.join('\n')}\n\n${typedefs}${fnLines.join('\n')}\n`,
  };
}

interface StepCtx {
  r: RoutineFnIR;
  ir: BundleIR;
  sh: Shapes;
  used: Used;
  f: F;
  paced: boolean;
}

function countCalls(steps: StepIR[]): number {
  let n = 0;
  for (const s of steps) {
    if (s.kind === 'call') n++;
    if (s.kind === 'condition') n += countCalls(s.thenBranch) + countCalls(s.elseBranch);
  }
  return n;
}

function bindPrefix(bind: string, name: string): string {
  if (bind === 'const') return `const ${name} = `;
  if (bind === 'let') return `let ${name} = `;
  return `${name} = `;
}

function emitSteps(steps: StepIR[], indent: string, c: StepCtx): string[] {
  const { sh, used, f } = c;
  const out: string[] = [];
  const comment = (text: string) => out.push(`${indent}// ${text}`);

  for (const step of steps) {
    if (out.length > 0) out.push('');
    switch (step.kind) {
      case 'call': {
        const fn = c.ir.requests.find((q) => q.fnName === step.fn);
        comment(step.stepName);
        if (c.paced) out.push(`${indent}await pace();`);
        used.api = true;
        const args = step.args.map((a) => {
          const value = templateExpr(a.value, sh, used, f);
          return value === propKey(a.param) ? value : `${propKey(a.param)}: ${value}`;
        });
        const retry =
          c.r.config.retryAttempts > 0
            ? `{ retryAttempts: ${c.r.config.retryAttempts}, retryBackoffMs: ${c.r.config.retryBackoffMs} }`
            : null;
        const callArgs: string[] = [];
        if (args.length > 0) callArgs.push(`{ ${args.join(', ')} }`);
        else if (retry !== null && (fn?.params.length ?? 0) > 0) callArgs.push('{}');
        if (retry !== null) callArgs.push(retry);
        out.push(
          `${indent}${bindPrefix(step.bind, step.resultVar)}await api.${step.fn}(${callArgs.join(', ')});`,
        );
        sh.result.set(step.resultVar, { kind: 'call', type: fn?.responseBodyType ?? UNKNOWN });
        break;
      }
      case 'extract': {
        comment(step.stepName);
        for (const b of step.bindings) {
          const expr = pathExpr(b.value, sh, false, used, f);
          let code = expr.code;
          if (f.ts && expr.type.kind === 'unknown' && b.type.kind !== 'unknown') {
            collectTypeNames(b.type, used.typeNames);
            code = `${code} as ${printType(b.type)}`;
          }
          out.push(`${indent}${bindPrefix(b.bind, b.varName)}${code};`);
          sh.varType.set(b.varName, b.type);
        }
        break;
      }
      case 'delay':
        comment(step.stepName);
        used.sleep = true;
        out.push(`${indent}await sleep(${step.ms});`);
        break;
      case 'select': {
        comment(step.stepName);
        const src = pathExpr(step.source, sh, false, used, f);
        let srcCode = src.code;
        // Cast unless the source is statically an array of the item shape.
        const typedMatch =
          src.type.kind === 'array' && printType(src.type.element) === printType(step.itemType);
        if (f.ts && !typedMatch) srcCode = `${srcCode} as ${step.itemTypeName}[]`;
        out.push(
          `${indent}${bindPrefix(step.bind, step.resultVar)}await options.${step.paramName}(${srcCode});`,
        );
        sh.varType.set(step.resultVar, step.itemType);
        break;
      }
      case 'prompt': {
        comment(step.stepName);
        const fallback =
          step.default !== null ? ` ?? ${templateExpr(step.default, sh, used, f)}` : '';
        out.push(
          `${indent}${bindPrefix(step.bind, step.resultVar)}options.${step.paramName}${fallback};`,
        );
        sh.varType.set(step.resultVar, STR);
        break;
      }
      case 'subroutine': {
        comment(step.stepName);
        used.routines = true;
        const child = c.ir.routines.find((q) => q.fnName === step.fnName);
        const parts: string[] = [];
        if (step.args.length > 0) {
          const inputs = step.args
            .map((a) => `${propKey(a.input)}: ${templateExpr(a.value, sh, used, f)}`)
            .join(', ');
          parts.push(`inputs: { ${inputs} }`);
        }
        for (const fwd of step.forwards) parts.push(`${propKey(fwd.child)}: options.${fwd.parent}`);
        const arg = parts.length > 0 ? `{ ${parts.join(', ')} }` : '';
        out.push(
          `${indent}${bindPrefix(step.bind, step.resultVar)}await routines.${step.fnName}(${arg});`,
        );
        sh.result.set(step.resultVar, { kind: 'sub', type: child?.returnType ?? UNKNOWN });
        break;
      }
      case 'assert': {
        comment(step.stepName);
        const message = `Assert "${step.stepName}" failed: ${step.text}`;
        out.push(`${indent}if (!(${condExpr(step.cond, sh, used, f)})) {`);
        out.push(`${indent}  throw new Error(${JSON.stringify(message)});`);
        out.push(`${indent}}`);
        break;
      }
      case 'condition': {
        comment(step.stepName);
        if (step.cond.rules.length === 0) {
          // No rules always passes (engine rule); the branch runs unwrapped.
          out.push(...emitSteps(step.thenBranch, indent, c));
          break;
        }
        out.push(`${indent}if (${condExpr(step.cond, sh, used, f)}) {`);
        out.push(...emitSteps(step.thenBranch, `${indent}  `, c));
        if (step.elseBranch.length > 0) {
          out.push(`${indent}} else {`);
          out.push(...emitSteps(step.elseBranch, `${indent}  `, c));
        }
        out.push(`${indent}}`);
        break;
      }
    }
  }
  return out;
}

function returnStmt(r: RoutineFnIR, sh: Shapes, indent: string): string[] {
  const lines: string[] = [];
  const varEntries = r.resultVars.map((v) =>
    propKey(v.name) === v.varName ? v.varName : `${propKey(v.name)}: ${v.varName}`,
  );
  if (r.lastRequestVar === null) {
    if (varEntries.length === 0) return [`${indent}return {};`];
    return [`${indent}return { ${varEntries.join(', ')} };`];
  }
  const v = r.lastRequestVar;
  const response = `status: ${v}.status, durationMs: ${v}.durationMs, headers: ${v}.headers, body: ${v}.body`;
  const spread = sh.hoisted.has(v) ? `...(${v} ? { ${response} } : {})` : response;
  lines.push(`${indent}return {`);
  lines.push(`${indent}  ${spread},`);
  for (const entry of varEntries) lines.push(`${indent}  ${entry},`);
  lines.push(`${indent}};`);
  return lines;
}

// ---------------------------------------------------------------------------
// Options / types

interface OptionMember {
  name: string;
  type: string;
  doc: string;
  optional: boolean;
}

function optionMembers(r: RoutineFnIR): OptionMember[] {
  const members: OptionMember[] = [];
  if (r.inputs.length > 0) {
    const fields = r.inputs.map((i) => `${propKey(i.name)}?: string`).join('; ');
    const defaults = r.inputs.map((i) => `${i.name} = ${JSON.stringify(i.default)}`).join(', ');
    members.push({
      name: 'inputs',
      type: `{ ${fields} }`,
      doc: `Routine inputs. Defaults: ${defaults}`,
      optional: true,
    });
  }
  for (const s of r.selects) {
    members.push({
      name: s.paramName,
      type: `(items: ${s.itemTypeName}[]) => ${s.itemTypeName} | Promise<${s.itemTypeName}>`,
      doc: `Answers the "${s.stepName}" select step.`,
      optional: false,
    });
  }
  for (const p of r.prompts) {
    members.push({
      name: p.paramName,
      type: 'string',
      doc: p.label !== '' ? p.label : `Answers the "${p.stepName}" prompt step.`,
      optional: p.optional,
    });
  }
  return members;
}

function collectTypeNames(t: TypeDecl, out: Set<string>): void {
  switch (t.kind) {
    case 'named':
      out.add(t.name);
      break;
    case 'array':
      collectTypeNames(t.element, out);
      break;
    case 'record':
      collectTypeNames(t.value, out);
      break;
    case 'union':
      for (const m of t.members) collectTypeNames(m, out);
      break;
    case 'object':
      for (const field of t.fields) collectTypeNames(field.type, out);
      break;
    default:
      break;
  }
}

function selectItemTypes(r: RoutineFnIR): { name: string; type: TypeDecl }[] {
  const out: { name: string; type: TypeDecl }[] = [];
  const walk = (steps: StepIR[]) => {
    for (const s of steps) {
      if (s.kind === 'select') out.push({ name: s.itemTypeName, type: s.itemType });
      if (s.kind === 'condition') {
        walk(s.thenBranch);
        walk(s.elseBranch);
      }
    }
  };
  walk(r.steps);
  return out;
}

function typesFile(ir: BundleIR): BundleFile {
  const lines: string[] = [
    '// Types inferred from real run data in Relay. Steps without run data',
    '// type as `unknown` — run them in Relay and export again to fill in.',
    '',
  ];
  for (const fn of ir.requests) {
    lines.push(docBlock([`${fn.stepName} response body.`]).trimEnd());
    lines.push(`export type ${fn.responseTypeName} = ${printType(fn.responseBodyType)};`);
    lines.push('');
  }
  for (const r of ir.routines) {
    for (const item of selectItemTypes(r)) {
      lines.push(`export type ${item.name} = ${printType(item.type)};`);
      lines.push('');
    }
  }
  for (const r of ir.routines) {
    const members = optionMembers(r);
    if (members.length > 0) {
      lines.push(docBlock([`Options for ${r.fnName}().`]).trimEnd());
      lines.push(`export interface ${r.optionsTypeName} {`);
      for (const m of members) {
        lines.push(docBlock([m.doc], '  ').trimEnd());
        lines.push(`  ${m.name}${m.optional ? '?' : ''}: ${m.type};`);
      }
      lines.push('}');
      lines.push('');
    }
    lines.push(
      docBlock([`${r.routineName} outputs: final response fields plus captured vars.`]).trimEnd(),
    );
    lines.push(`export type ${r.returnTypeName} = ${printType(r.returnType)};`);
    lines.push('');
  }
  return { relPath: 'src/types.ts', contents: `${lines.join('\n').trimEnd()}\n` };
}

/** JS flavor: the routine's shapes as JSDoc typedefs at the top of its file. */
function jsTypedefs(r: RoutineFnIR): string {
  const lines: string[] = [];
  for (const item of selectItemTypes(r)) {
    lines.push(`/** @typedef {${printType(item.type)}} ${item.name} */`);
  }
  const members = optionMembers(r);
  if (members.length > 0) {
    lines.push('/**');
    lines.push(` * @typedef {Object} ${r.optionsTypeName}`);
    for (const m of members) {
      lines.push(` * @property {${m.type}} ${m.optional ? `[${m.name}]` : m.name} ${m.doc}`);
    }
    lines.push(' */');
  }
  lines.push(`/** @typedef {${printType(r.returnType)}} ${r.returnTypeName} */`);
  return `${lines.join('\n')}\n\n`;
}

// ---------------------------------------------------------------------------
// Shell files

function indexFile(ir: BundleIR, f: F, x: string): BundleFile {
  const lines: string[] = [];
  if (ir.requests.length > 0) lines.push(`export * from './requests/index${f.ext}';`);
  const [main, ...children] = ir.routines;
  if (main) lines.push(`export { ${main.fnName} } from './routine${f.ext}';`);
  if (children.length > 0) lines.push(`export * from './routines/index${f.ext}';`);
  lines.push(`export { apiFetch } from './client${f.ext}';`);
  if (f.ts) {
    lines.push(`export type { CallOptions, CallResult } from './client';`);
    lines.push(`export * from './types';`);
  }
  return { relPath: `src/index.${x}`, contents: `${lines.join('\n')}\n` };
}

function mainFile(ir: BundleIR, f: F, x: string): BundleFile {
  const lines: string[] = [];
  const main = ir.routines[0];
  if (ir.kind === 'routine' && main) {
    lines.push(`import { ${main.fnName} } from './src/routine${f.ext}';`);
    lines.push('');
    const members = optionMembers(main);
    if (members.length === 0) {
      lines.push(`const result = await ${main.fnName}();`);
    } else {
      lines.push(`const result = await ${main.fnName}({`);
      if (main.inputs.length > 0) {
        const fields = main.inputs.map((i) => `${propKey(i.name)}: ${JSON.stringify(i.default)}`);
        lines.push(`  inputs: { ${fields.join(', ')} },`);
      }
      for (const s of main.selects) {
        lines.push(`  // ${s.stepName}: picks the first item; replace with your own choice.`);
        lines.push(`  ${s.paramName}: (items) => items[0],`);
      }
      for (const p of main.prompts.filter((q) => !q.optional)) {
        lines.push(`  ${p.paramName}: 'TODO',`);
      }
      lines.push('});');
    }
  } else {
    const fn = ir.requests[0];
    lines.push(`import { ${fn.fnName} } from './src/requests/${fn.fnName}${f.ext}';`);
    lines.push('');
    const args =
      fn.params.length > 0 ? `{ ${fn.params.map((p) => `${p.name}: 'TODO'`).join(', ')} }` : '';
    lines.push(`const result = await ${fn.fnName}(${args});`);
  }
  lines.push('console.log(JSON.stringify(result, null, 2));');
  return { relPath: `main.${x}`, contents: `${lines.join('\n')}\n` };
}

const TSCONFIG = `${JSON.stringify(
  {
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'Bundler',
      strict: true,
      skipLibCheck: true,
      noEmit: true,
      types: ['node'],
    },
    include: ['main.ts', 'src'],
  },
  null,
  2,
)}\n`;

function packageJson(ir: BundleIR, opts: EmitOptions): string {
  const ts = opts.flavor === 'ts';
  const pkg: Record<string, unknown> = {
    name: `${ir.slug}-client`,
    private: true,
    type: 'module',
    scripts: { start: ts ? 'tsx main.ts' : 'node main.js' },
  };
  if (ir.env.length > 0 && !opts.zeroDeps) pkg.dependencies = { dotenv: '^17.2.0' };
  if (ts) {
    pkg.devDependencies = { '@types/node': '^24.0.0', tsx: '^4.20.0', typescript: '^5.9.0' };
  }
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

function readme(ir: BundleIR, opts: EmitOptions): string {
  const lines: string[] = [];
  lines.push(`# ${ir.displayName}`);
  lines.push('');
  lines.push(
    `Generated by Relay from the ${ir.kind === 'routine' ? 'routine' : 'request'} "${ir.displayName}".`,
  );
  lines.push('');
  if (opts.standalone) {
    lines.push('## Run');
    lines.push('');
    lines.push('```sh');
    lines.push('npm install');
    if (ir.env.length > 0) lines.push('cp .env.example .env   # fill in the values');
    lines.push('npm start');
    lines.push('```');
    lines.push('');
    lines.push('Requires Node 20+.');
  } else {
    lines.push('Copy `src/` into your project and import from `src/index`.');
    lines.push('Requires Node 20+ (or any runtime with fetch).');
  }
  lines.push('');
  if (ir.env.length > 0) {
    lines.push('## Environment');
    lines.push('');
    lines.push('| Variable | Vault key | Secret |');
    lines.push('| --- | --- | --- |');
    for (const e of ir.env) {
      lines.push(`| \`${e.envName}\` | ${e.vaultKey} | ${e.secret ? 'yes' : 'no'} |`);
    }
    lines.push('');
  }
  if (ir.routines.length > 0) {
    lines.push('## Functions');
    lines.push('');
    for (const r of ir.routines) {
      lines.push(`- \`${r.fnName}()\` runs the "${r.routineName}" routine.`);
    }
    for (const fn of ir.requests) {
      lines.push(`- \`${fn.fnName}()\` sends ${fn.method} ${fn.docUrl || '(no URL)'}.`);
    }
    lines.push('');
  } else {
    lines.push('## Functions');
    lines.push('');
    for (const fn of ir.requests) {
      lines.push(`- \`${fn.fnName}()\` sends ${fn.method} ${fn.docUrl || '(no URL)'}.`);
    }
    lines.push('');
  }
  const notes = [
    ...ir.warnings,
    ...ir.routines.flatMap((r) => r.notes),
    ...ir.requests.flatMap((fn) => fn.notes),
  ];
  if (notes.length > 0) {
    lines.push('## Notes');
    lines.push('');
    for (const n of [...new Set(notes)]) lines.push(`- ${n}`);
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}
