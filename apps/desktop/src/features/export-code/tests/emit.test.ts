import { describe, expect, it } from 'vitest';
import { analyze } from '../analyze';
import type { EmitOptions } from '../emit/types';
import { typescriptEmitter } from '../emit/typescript';
import { orderFlowSource } from './emitFixture';
import { key, requestSource, response } from './fixtures';

const emit = (opts: Partial<EmitOptions> = {}) =>
  typescriptEmitter.emit(analyze(orderFlowSource()), {
    flavor: 'ts',
    zeroDeps: false,
    standalone: true,
    ...opts,
  });

const fileMap = (files: { relPath: string; contents: string }[]) =>
  new Map(files.map((f) => [f.relPath, f.contents]));

describe('emit: file sets', () => {
  it('emits the full standalone TS bundle', () => {
    const files = fileMap(emit());
    expect([...files.keys()].sort()).toEqual(
      [
        '.gitignore',
        'README.md',
        'main.ts',
        'package.json',
        'src/client.ts',
        'src/compare.ts',
        'src/cookies.ts',
        'src/env.ts',
        'src/index.ts',
        'src/requests/adminPing.ts',
        'src/requests/finish.ts',
        'src/requests/index.ts',
        'src/requests/listUsers.ts',
        'src/requests/login.ts',
        'src/requests/stamp.ts',
        'src/routine.ts',
        'src/routines/index.ts',
        'src/routines/runAuditTrail.ts',
        'src/types.ts',
        'tsconfig.json',
      ].sort(),
    );
  });

  it('never emits env files (the Rust side owns them)', () => {
    for (const opts of [{}, { flavor: 'js' as const }, { standalone: false }]) {
      for (const f of emit(opts)) {
        expect(f.relPath).not.toMatch(/\.env/);
      }
    }
  });

  it('drop-in mode omits the project shell', () => {
    const paths = emit({ standalone: false }).map((f) => f.relPath);
    expect(paths).not.toContain('package.json');
    expect(paths).not.toContain('tsconfig.json');
    expect(paths).not.toContain('main.ts');
    expect(paths).toContain('README.md');
  });

  it('js flavor drops types.ts/tsconfig and uses .js imports', () => {
    const files = fileMap(emit({ flavor: 'js' }));
    expect([...files.keys()].some((p) => p.endsWith('.ts'))).toBe(false);
    expect(files.has('src/types.ts')).toBe(false);
    expect(files.get('src/routine.js')).toContain("from './requests/index.js'");
    expect(files.get('src/routine.js')).toContain('@typedef');
    expect(files.get('src/requests/login.js')).not.toContain(': Promise<');
  });

  it('cookies and compare are emitted only when needed', () => {
    const plain = typescriptEmitter.emit(
      analyze(requestSource('Ping', {}, { samples: [response({ ok: true })] })),
      { flavor: 'ts', zeroDeps: false, standalone: true },
    );
    const paths = plain.map((f) => f.relPath);
    expect(paths).not.toContain('src/cookies.ts');
    expect(paths).not.toContain('src/compare.ts');
    expect(paths).not.toContain('src/env.ts');
  });
});

describe('emit: routine body', () => {
  const files = fileMap(emit());
  const routineTs = files.get('src/routine.ts') ?? '';

  it('paces requests and retries per routine config', () => {
    expect(routineTs).toContain('const pace = createPacer(10);');
    expect(routineTs).toContain('await pace();');
    expect(routineTs).toContain('{ retryAttempts: 2, retryBackoffMs: 100 }');
  });

  it('threads interpolated params into typed request calls', () => {
    // The routine input named `env` lands on env2 (the env module is
    // reserved inside request functions).
    expect(routineTs).toContain('const login = await api.login({ env2: inputs.env }');
    expect(routineTs).toContain('const token = login.body.token;');
  });

  it('renders assert steps as guarded throws', () => {
    expect(routineTs).toContain(
      "if (!(evalRule(login?.status, 'eq', 200) && evalRule(token, 'exists', undefined))) {",
    );
    expect(routineTs).toContain(
      'throw new Error("Assert \\"Login ok\\" failed: login.status == 200 and token exists");',
    );
  });

  it('renders selects, prompts, and hoisted branch bindings', () => {
    expect(routineTs).toContain('const user = await options.pickUser(listUsers.body.users);');
    // biome-ignore lint/suspicious/noTemplateCurlyInString: asserts a generated template literal
    expect(routineTs).toContain('const note = options.note ?? `hello ${user.id}`;');
    expect(routineTs).toContain('let adminPing: ');
    expect(routineTs).toContain('let flag: ');
    // Typed condition side: safe optional chaining, no dig needed.
    expect(routineTs).toContain('if (evalRule(user?.role, \'eq\', "admin")) {');
    expect(routineTs).toContain('flag = adminPing?.status;');
    expect(routineTs).toContain('await sleep(500);');
  });

  it('calls the subroutine and reads its flat outputs', () => {
    expect(routineTs).toContain(
      'const audit = await routines.runAuditTrail({ inputs: { source: user.name } });',
    );
    // {{audit.stamp}} is a child var on the flat result.
    const finish = files.get('src/requests/finish.ts') ?? '';
    expect(finish).toContain('params.stamp');
  });

  it('returns the flat outputs object', () => {
    expect(routineTs).toContain('return {');
    expect(routineTs).toContain('status: finish.status');
    expect(routineTs).toContain('token,');
    expect(routineTs).toContain('user,');
  });

  it('emits the child routine with its own pacer-free body', () => {
    const child = files.get('src/routines/runAuditTrail.ts') ?? '';
    expect(child).toContain('export async function runAuditTrail(');
    expect(child).toContain("import * as api from '../requests';");
    expect(child).toContain('stamp = await api.stamp({ source: inputs.source });');
    expect(child).not.toContain('createPacer');
    // The child does not inherit the parent's retry config.
    expect(child).not.toContain('retryAttempts');
  });
});

describe('emit: request functions and types', () => {
  const files = fileMap(emit());

  it('builds request functions with env access and inferred types', () => {
    const login = files.get('src/requests/login.ts') ?? '';
    expect(login).toContain("import { env } from '../env';");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: asserts a generated template literal
    expect(login).toContain('`${env.BASE_URL}/login`');
    expect(login).toContain('"X-Api-Key": env.API_KEY');
    expect(login).toContain('"Content-Type": "application/json"');
    expect(login).toContain('Promise<CallResult<LoginBody>>');
    // biome-ignore lint/suspicious/noTemplateCurlyInString: asserts a generated template literal
    expect(login).toContain('`{"user":"${params.env2}"}`');
  });

  it('marks unrun steps as unknown with a doc note', () => {
    const finish = files.get('src/requests/finish.ts') ?? '';
    expect(finish).toContain('Response type unknown: run this step in Relay to infer it.');
    const types = files.get('src/types.ts') ?? '';
    expect(types).toContain('export type FinishBody = unknown;');
    expect(types).toContain('export type LoginBody = { token: string };');
  });

  it('declares options and result types', () => {
    const types = files.get('src/types.ts') ?? '';
    expect(types).toContain('export interface OrderFlowOptions {');
    expect(types).toContain('pickUser: (items: User[]) => User | Promise<User>;');
    expect(types).toContain('note?: string;');
    expect(types).toContain('export type User = { id: number; name: string; role: string };');
    expect(types).toContain('export type OrderFlowResult =');
  });

  it('lists env vars and notes in the README', () => {
    const readme = files.get('README.md') ?? '';
    expect(readme).toContain('| `API_KEY` | apiKey | yes |');
    expect(readme).toContain('| `BASE_URL` | baseUrl | no |');
    expect(readme).toContain('cp .env.example .env');
  });

  it('zero-deps mode drops dotenv', () => {
    const zero = fileMap(emit({ zeroDeps: true }));
    expect(zero.get('src/env.ts')).not.toContain('dotenv');
    expect(zero.get('src/env.ts')).toContain('loadDotenv();');
    expect(zero.get('package.json')).not.toContain('dotenv');
    const deps = fileMap(emit());
    expect(deps.get('src/env.ts')).toContain("import 'dotenv/config';");
    expect(deps.get('package.json')).toContain('"dotenv"');
  });
});

describe('emit: graphql request', () => {
  it('emits a JSON POST of the composed payload with refs as params', () => {
    const files = fileMap(
      typescriptEmitter.emit(
        analyze(
          requestSource(
            'Search',
            {
              method: 'POST',
              url: 'https://api.test/graphql',
              body: {
                type: 'graphql',
                value: { query: 'query { user(id: {{userId}}) { id } }', variables: '{"t":1}' },
              },
            },
            { samples: [response({ data: { user: { id: 1 } } })] },
          ),
        ),
        { flavor: 'ts', zeroDeps: true, standalone: true },
      ),
    );
    const fn = files.get('src/requests/search.ts') ?? '';
    expect(fn).toContain('"Content-Type": "application/json"');
    // The GraphQL body is composed into a single JSON POST payload.
    expect(fn).toContain('"query":"query { user(id: {{userId}}) { id } }"');
    expect(fn).toContain('"variables":{"t":1}');
  });
});

describe('emit: single request bundle', () => {
  it('exports one function with a runnable main', () => {
    const files = fileMap(
      typescriptEmitter.emit(
        analyze(
          requestSource(
            'Get User',
            { url: 'https://api.test/users?key={{apiKey}}' },
            { samples: [response({ id: 1 })], vaultKeys: [key('apiKey', true, false)] },
          ),
        ),
        { flavor: 'ts', zeroDeps: false, standalone: true },
      ),
    );
    expect(files.get('main.ts')).toContain("import { getUser } from './src/requests/getUser';");
    expect(files.get('main.ts')).toContain('const result = await getUser();');
    expect(files.get('src/index.ts')).toContain("export * from './requests/index';");
    expect([...files.keys()]).not.toContain('src/routine.ts');
  });
});
