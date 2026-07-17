import type { RuleOp } from '@/ipc';

// The language-neutral intermediate representation "Export as code" emits
// from. `analyze.ts` builds a BundleIR out of a request or routine plus its
// cached run data; per-language emitters (emit/) print it. Nothing in here
// may hold a secret value — env vars carry names and flags only, the values
// stay Rust-side (CLAUDE.md #8).

/** A minimal type AST, printable as TS annotations or JSDoc typedefs. */
export type TypeDecl =
  | { kind: 'primitive'; name: 'string' | 'number' | 'boolean' | 'null' }
  | { kind: 'unknown' }
  | { kind: 'array'; element: TypeDecl }
  | { kind: 'object'; fields: TypeField[] }
  | { kind: 'union'; members: TypeDecl[] }
  /** String-keyed map, e.g. response headers. */
  | { kind: 'record'; value: TypeDecl }
  /** Reference to a declared type by name (a child routine's result). */
  | { kind: 'named'; name: string };

export interface TypeField {
  name: string;
  type: TypeDecl;
  optional: boolean;
}

/**
 * Where a `{{reference}}` lands in routine scope. Generated shapes mirror
 * the engine's addressing exactly — request results are `CallResult`s
 * (`status`, `headers`, `body`, `durationMs`) and routine functions return
 * the flat outputs object (`status`/`body`/`headers`/`durationMs` plus the
 * captured vars, vars winning collisions) — so engine paths carry over
 * segment for segment.
 */
export type ValuePath =
  | { kind: 'step'; resultVar: string; path: PathSeg[] }
  | { kind: 'var'; varName: string; path: PathSeg[] }
  | { kind: 'input'; name: string }
  | { kind: 'env'; envName: string; secret: boolean }
  | { kind: 'unresolved'; raw: string };

/** One path segment; `dyn` covers computed indices (`items.{{idx}}.id`). */
export type PathSeg = { kind: 'lit'; seg: string } | { kind: 'dyn'; expr: ValuePath };

/** Interpolated text: literal runs and embedded references, stringified the
 *  way the engine's `value_to_string` does (strings as-is, JSON otherwise). */
export type TemplatePart = { kind: 'lit'; text: string } | { kind: 'ref'; path: ValuePath };
export type Template = TemplatePart[];

/** A request-function parameter, fed by the routine (or the caller). All
 *  interpolated values are strings — engine interpolation is text-based. */
export interface ParamIR {
  name: string;
  /** The `{{reference}}` this parameter carries, for the doc comment. */
  sourceRef: string;
}

export type BodyIR =
  | { kind: 'none' }
  | { kind: 'text'; text: Template; contentType: string | null }
  | { kind: 'json'; text: Template }
  | { kind: 'form'; fields: { name: string; value: Template }[] }
  | {
      kind: 'multipart';
      fields: {
        name: string;
        value: Template;
        filePath: Template | null;
        contentType: string | null;
      }[];
    }
  | { kind: 'file'; path: Template; contentType: string | null };

export interface RequestOptionsIR {
  timeoutMs: number | null;
  followRedirects: boolean;
  maxRedirects: number | null;
  verifyTls: boolean;
  useCookies: boolean;
}

/** One exported request function. Templates inside reference only `param`
 *  names (via `var` ValuePaths whose varName is a param) or env keys. */
export interface RequestFnIR {
  fnName: string;
  stepName: string;
  method: string;
  /** The raw URL (refs intact) for doc comments. */
  docUrl: string;
  notes: string[];
  url: Template;
  headers: { name: string; value: Template }[];
  body: BodyIR;
  options: RequestOptionsIR;
  params: ParamIR[];
  responseTypeName: string;
  responseBodyType: TypeDecl;
  /** False → the body type fell back to `unknown` (no cached run data). */
  hasRunData: boolean;
}

/** A condition rule side, read the way `run.rs::rule_side` reads it. */
export type CondSide =
  | { kind: 'lit'; value: string | number | boolean | null }
  | { kind: 'value'; path: ValuePath }
  | { kind: 'empty' };

export interface RuleIR {
  left: CondSide;
  op: RuleOp;
  right: CondSide;
}

export interface CondIR {
  combinator: 'and' | 'or' | 'xor';
  rules: RuleIR[];
}

/** How a binding lands in the generated function body. `hoist` bindings are
 *  declared `let x: T | undefined` at the top (assigned inside a branch but
 *  visible after it, like the engine's flat context). */
export type BindMode = 'const' | 'let' | 'hoist' | 'assign';

export type StepIR =
  | {
      kind: 'call';
      fn: string;
      stepName: string;
      resultVar: string;
      bind: BindMode;
      args: { param: string; value: Template }[];
      notes: string[];
    }
  | {
      kind: 'extract';
      stepName: string;
      bindings: { varName: string; bind: BindMode; value: ValuePath; type: TypeDecl }[];
    }
  | { kind: 'delay'; stepName: string; ms: number }
  | {
      kind: 'select';
      stepName: string;
      /** Options-object callback: `(items) => item`. */
      paramName: string;
      source: ValuePath;
      itemTypeName: string;
      itemType: TypeDecl;
      resultVar: string;
      bind: BindMode;
    }
  | {
      kind: 'prompt';
      stepName: string;
      /** Options-object member carrying the answer. */
      paramName: string;
      /** Interpolated fallback when the option is omitted; null = required. */
      default: Template | null;
      resultVar: string;
      bind: BindMode;
    }
  | {
      kind: 'subroutine';
      stepName: string;
      fnName: string;
      resultVar: string;
      bind: BindMode;
      args: { input: string; value: Template }[];
      /** The child's interactive options, threaded through the caller's. */
      forwards: { child: string; parent: string }[];
    }
  | {
      kind: 'condition';
      stepName: string;
      cond: CondIR;
      thenBranch: StepIR[];
      elseBranch: StepIR[];
    }
  | {
      kind: 'assert';
      stepName: string;
      cond: CondIR;
      /** Human-readable rule summary for the thrown error message. */
      text: string;
    };

export interface RoutineFnIR {
  fnName: string;
  routineName: string;
  notes: string[];
  inputs: { name: string; default: string }[];
  /** Interactive steps surfaced as options members — a subroutine's own
   *  interactive options bubble up here too (forwarded at the call site). */
  selects: { paramName: string; stepName: string; itemTypeName: string }[];
  prompts: { paramName: string; stepName: string; label: string; optional: boolean }[];
  config: {
    defaultDelayMs: number;
    retryAttempts: number;
    retryBackoffMs: number;
  };
  /** Bindings assigned inside branches, declared up front. */
  hoisted: { name: string; type: TypeDecl }[];
  steps: StepIR[];
  /** Captured vars surfaced in the return object: raw engine name (the
   *  object key) and the local identifier it landed on. */
  resultVars: { name: string; varName: string; type: TypeDecl }[];
  /** Result var of the flow-order-last request step, if any. */
  lastRequestVar: string | null;
  returnTypeName: string;
  /** The flat outputs object this function returns. Fields fed by hoisted
   *  bindings are optional (their branch may not have run). */
  returnType: TypeDecl;
  optionsTypeName: string;
}

export interface EnvVarIR {
  envName: string;
  vaultKey: string;
  secret: boolean;
  /** Non-secret literal for `.env.example` defaults — filled Rust-side. */
  hasDefault: boolean;
}

export interface RunDataStatus {
  state: 'complete' | 'partial' | 'none';
  /** Names of steps with no cached run data, in flow order. */
  missing: string[];
  /** Ids of those steps, for the "run missing steps" action. */
  missingIds: string[];
}

export interface BundleIR {
  kind: 'request' | 'routine';
  displayName: string;
  /** Kebab-case folder/file stem, e.g. `checkout-flow`. */
  slug: string;
  env: EnvVarIR[];
  requests: RequestFnIR[];
  /** Main routine first, then the subroutine closure in call order. */
  routines: RoutineFnIR[];
  /** Set when run data shows a Set-Cookie and a later step could send it. */
  needsCookieJar: boolean;
  runData: RunDataStatus;
  warnings: string[];
}
