# Export as code

Export a request or routine as a small typed library (TypeScript or
JavaScript) the user drops into an existing project: one function per
request, an orchestration function per routine, inferred response types, a
fetch client mirroring the engine's semantics, and env files. Replaces the
old "Copy as Python" snippet ("Copy as fetch" stays — different altitude).

## Pipeline

```
gather (features/export-code/gather.ts — IPC + stores)
  → analyze (analyze.ts) → BundleIR (ir.ts, language-neutral)
  → Emitter.emit(ir, {flavor, zeroDeps, standalone}) → files (emit/)
  → Rust export_code_bundle (export/code_bundle.rs) writes the folder
```

- **Generation is frontend-side.** The frontend already owns the reference
  grammar twins (`deps.ts` `REF_RE`, `conditions.ts` `slugify`, `peekRef.ts`
  resolution order) and the request materialization helpers (`codegen.ts`
  `authRows`/`finalUrl`/`enabledHeaders`, now exported); string templating
  and JSON→type inference are natural here. New languages implement the
  `Emitter` interface (`emit/types.ts`) — the TypeScript emitter serves both
  flavors (JS drops annotations, adds JSDoc).
- **Rust owns env files.** `export_code_bundle` composes `.env.example`
  (names, non-secret literals as defaults) and, only on the confirm-gated
  opt-in, a real `.env` via `vault_store::resolve_env` — values never cross
  IPC, the command returns a count (CLAUDE.md #8). The generic file list
  rejects `.env*` names, absolute paths, and `..` segments. Writes land
  outside the workspace, so they are not undo-journaled (same as the
  Postman/env exporters).

## Types come from run data

Response/output types are inferred from cached run reports
(`latestRoutineRun`; `runSteps` merges partial runs into the persisted
report, so per-step data accumulates across runs) and, for single requests,
recent history entries. The gate is **soft**: steps without run data type as
`unknown` with a doc note, the dialog warns and offers "Run missing steps"
(`useRun.runSteps` on the missing ids, dialog reopens after).

## Engine parity decisions

- Reference classification mirrors `resolve_path` precedence (`$.`, slug
  case-insensitive, var exact, `inputs.*`, bare vault key) with one extra
  static rule: only already-emitted steps are in scope, so generated code
  never reads a variable before its declaration (forward refs stay literal,
  with a warning).
- Request functions take one typed string-params object (engine
  interpolation is text-based); vault keys read from the generated `env`
  module. Routine locals use namespace imports (`api.*`, `routines.*`) so
  step-named variables can't shadow functions.
- Routine functions return the engine's flat outputs object
  (`status`/`durationMs`/`headers`/`body` of the last request + captured
  vars + subroutine results, vars winning collisions) — `{{slug.…}}` paths
  carry over segment for segment.
- Bindings first assigned inside a condition branch are hoisted (`let x`)
  because the engine's context is flat where JS blocks are not; their return
  fields go optional. Duplicate slugs share one `let` (latest wins, like the
  context).
- Typed paths emit direct property access; anything the type can't
  guarantee (dyn segments like `items.{{idx}}.id`, unknown/union types)
  falls back to the emitted `dig()` (undefined when missing). Condition
  sides always evaluate through `evalRule` in `compare.ts`, which mirrors
  `eval_rule` (missing never satisfies, loose numeric equality, xor =
  exactly one).
- The generated `client.ts` mirrors send semantics: per-attempt timeout,
  manual redirect loop honoring `followRedirects`/`maxRedirects`, retries on
  network errors only, `defaultDelayMs` pacing via a runtime pacer (the
  `sent_any_request` gate), and a minimal cookie jar emitted only when run
  data shows a `Set-Cookie`.
- Interactive steps become options members: selects are required callbacks
  `(items: T[]) => T | Promise<T>`, prompts are string params (optional when
  the step has a default). A subroutine's interactive options bubble up
  through the caller's options and are forwarded at the call site.
- Documented divergences: `continueOnError` and `maxDurationMs` are noted,
  not enforced; frozen steps export as live calls; `verifyTls: false` is a
  README note.

## Verification

Beyond unit suites (inference, analysis, emission, Rust path validation),
two structural guards run in vitest: `compile.test.ts` typechecks every
emitted TS bundle with `ts.createProgram` (zero diagnostics), and
`e2e.test.ts` runs the emitted JS bundle with plain `node` against a local
HTTP server, asserting the request sequence, cookie carry-over, branch
choice, and interpolated bodies.
