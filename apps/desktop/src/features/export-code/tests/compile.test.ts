import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import { analyze } from '../analyze';
import { typescriptEmitter } from '../emit/typescript';
import { orderFlowSource } from './emitFixture';
import { key, requestSource, response } from './fixtures';

// The strongest emitter guard: every generated TS bundle must typecheck
// clean. Node/dotenv ambients are shimmed — the check validates the
// generated code's own consistency, not the platform's types.

const SHIM = `
declare const process: { env: Record<string, string | undefined>; cwd(): string };
declare module 'node:fs' {
  export function readFileSync(path: string, encoding: string): string;
}
declare module 'node:fs/promises' {
  export function readFile(path: string): Promise<Uint8Array>;
}
declare module 'node:path' {
  export function basename(path: string): string;
  export function resolve(...parts: string[]): string;
}
declare module 'dotenv/config' {}
`;

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function typecheck(files: { relPath: string; contents: string }[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'relay-export-'));
  dirs.push(dir);
  const roots: string[] = [];
  for (const file of files) {
    if (!file.relPath.endsWith('.ts')) continue;
    const abs = join(dir, file.relPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, file.contents);
    roots.push(abs);
  }
  const shim = join(dir, 'shim.d.ts');
  writeFileSync(shim, SHIM);
  roots.push(shim);

  const program = ts.createProgram(roots, {
    strict: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
    skipLibCheck: true,
    noEmit: true,
    types: [],
  });
  return ts.getPreEmitDiagnostics(program).map((d) =>
    ts.formatDiagnostic(d, {
      getCanonicalFileName: (f) => f,
      getCurrentDirectory: () => dir,
      getNewLine: () => '\n',
    }),
  );
}

describe('generated TypeScript compiles clean', () => {
  it('routine bundle (deps and zero-deps)', () => {
    const ir = analyze(orderFlowSource());
    for (const zeroDeps of [false, true]) {
      const files = typescriptEmitter.emit(ir, { flavor: 'ts', zeroDeps, standalone: true });
      expect(typecheck(files)).toEqual([]);
    }
  });

  it('single request bundle', () => {
    const files = typescriptEmitter.emit(
      analyze(
        requestSource(
          'Get User',
          {
            url: 'https://api.test/users?key={{apiKey}}',
            body: { type: 'form', value: { fields: [{ name: 'q', value: 'x', enabled: true }] } },
          },
          { samples: [response({ id: 1 })], vaultKeys: [key('apiKey', true, false)] },
        ),
      ),
      { flavor: 'ts', zeroDeps: true, standalone: true },
    );
    expect(typecheck(files)).toEqual([]);
  });

  it('never-run routine bundle (all unknown types)', () => {
    const source = orderFlowSource();
    if (source.kind === 'routine') source.reportsById.clear();
    const files = typescriptEmitter.emit(analyze(source), {
      flavor: 'ts',
      zeroDeps: true,
      standalone: true,
    });
    expect(typecheck(files)).toEqual([]);
  });

  it('file and multipart bodies', () => {
    for (const body of [
      { type: 'file' as const, value: { path: '~/data/payload.bin', contentType: 'image/png' } },
      {
        type: 'multipart' as const,
        value: {
          fields: [
            { name: 'file', value: '', filePath: '/tmp/a.pdf', contentType: null, enabled: true },
            { name: 'purpose', value: 'test', filePath: null, contentType: null, enabled: true },
          ],
        },
      },
    ]) {
      const files = typescriptEmitter.emit(
        analyze(requestSource('Upload', { method: 'POST', body })),
        {
          flavor: 'ts',
          zeroDeps: true,
          standalone: true,
        },
      );
      expect(typecheck(files)).toEqual([]);
    }
  });

  it('graphql body composes a valid JSON POST', () => {
    const files = typescriptEmitter.emit(
      analyze(
        requestSource(
          'Search',
          {
            method: 'POST',
            url: 'https://api.test/graphql',
            body: {
              type: 'graphql',
              value: {
                query: 'query { user(name: "a\\"b") { id } }',
                variables: '{"limit": 10, "q": "x"}',
              },
            },
          },
          { samples: [response({ data: {} })] },
        ),
      ),
      { flavor: 'ts', zeroDeps: true, standalone: true },
    );
    expect(typecheck(files)).toEqual([]);
  });

  it('empty routine', () => {
    const source = orderFlowSource();
    if (source.kind === 'routine') {
      source.routine.steps = [];
      source.routine.config = {};
    }
    const files = typescriptEmitter.emit(analyze(source), {
      flavor: 'ts',
      zeroDeps: true,
      standalone: true,
    });
    expect(typecheck(files)).toEqual([]);
  });
});
