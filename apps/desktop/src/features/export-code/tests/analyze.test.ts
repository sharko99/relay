import { describe, expect, it } from 'vitest';
import type { Step } from '@/ipc';
import { analyze, runDataStatus } from '../analyze';
import type { StepIR } from '../ir';
import {
  key,
  record,
  report,
  requestSource,
  requestStep,
  response,
  routine,
  routineSource,
} from './fixtures';

function callSteps(steps: StepIR[]): Extract<StepIR, { kind: 'call' }>[] {
  return steps.filter((s): s is Extract<StepIR, { kind: 'call' }> => s.kind === 'call');
}

describe('analyze: single request', () => {
  it('maps vault keys to env refs and keeps unknown refs literal', () => {
    const ir = analyze(
      requestSource(
        'Get User',
        {
          url: 'https://api.test/users?key={{apiKey}}',
          headers: [{ name: 'X-Trace', value: '{{login.body.id}}', enabled: true }],
        },
        { vaultKeys: [key('apiKey', true, false)] },
      ),
    );
    expect(ir.kind).toBe('request');
    expect(ir.env).toEqual([
      { envName: 'API_KEY', vaultKey: 'apiKey', secret: true, hasDefault: false },
    ]);
    const fn = ir.requests[0];
    expect(fn.url).toEqual([
      { kind: 'lit', text: 'https://api.test/users?key=' },
      { kind: 'ref', path: { kind: 'env', envName: 'API_KEY', secret: true } },
    ]);
    // No routine scope: the step ref has no source and stays literal text.
    expect(fn.headers[0].value).toEqual([{ kind: 'lit', text: '{{login.body.id}}' }]);
    expect(fn.params).toEqual([]);
    expect(ir.warnings.some((w) => w.includes('login.body.id'))).toBe(true);
  });

  it('infers the response type from history samples', () => {
    const ir = analyze(
      requestSource(
        'Get User',
        {},
        { samples: [response({ id: 1 }), response({ id: 2, x: 'y' })] },
      ),
    );
    expect(ir.requests[0].hasRunData).toBe(true);
    expect(ir.requests[0].responseBodyType).toEqual({
      kind: 'object',
      fields: [
        { name: 'id', type: { kind: 'primitive', name: 'number' }, optional: false },
        { name: 'x', type: { kind: 'primitive', name: 'string' }, optional: true },
      ],
    });
    expect(ir.runData.state).toBe('complete');
  });
});

describe('analyze: routine references', () => {
  const login = requestStep('s1', 'Login', {
    method: 'POST',
    url: 'https://api.test/login',
  });

  it('wires step refs into typed params and call args', () => {
    const getUser = requestStep('s2', 'Get User', {
      url: 'https://api.test/users/{{login.body.id}}?v={{login.body.id}}',
    });
    const reports = new Map([
      ['routine-1', report(record('s1', 'login', { response: response({ id: 7 }) }))],
    ]);
    const ir = analyze(routineSource(routine({ steps: [login, getUser] }), { reports }));

    const fn = ir.requests[1];
    // The same ref twice → one parameter.
    expect(fn.params).toEqual([{ name: 'id', sourceRef: '{{login.body.id}}' }]);
    const calls = callSteps(ir.routines[0].steps);
    expect(calls[1].args).toEqual([
      {
        param: 'id',
        value: [
          {
            kind: 'ref',
            path: {
              kind: 'step',
              resultVar: 'login',
              path: [
                { kind: 'lit', seg: 'body' },
                { kind: 'lit', seg: 'id' },
              ],
            },
          },
        ],
      },
    ]);
  });

  it('resolves $., headers selectors, inputs, and status', () => {
    const next = requestStep('s2', 'Next', {
      url: 'https://api.test/{{$.id}}/{{login.headers.X-Request-Id}}/{{login.status}}/{{inputs.env}}',
    });
    const ir = analyze(
      routineSource(
        routine({ steps: [login, next], config: { inputs: [{ name: 'env', default: 'prod' }] } }),
      ),
    );
    const paths = callSteps(ir.routines[0].steps)[1].args.map((a) => a.value[0]);
    expect(paths[0]).toEqual({
      kind: 'ref',
      path: {
        kind: 'step',
        resultVar: 'login',
        path: [
          { kind: 'lit', seg: 'body' },
          { kind: 'lit', seg: 'id' },
        ],
      },
    });
    expect(paths[1]).toEqual({
      kind: 'ref',
      path: {
        kind: 'step',
        resultVar: 'login',
        path: [
          { kind: 'lit', seg: 'headers' },
          { kind: 'lit', seg: 'x-request-id' },
        ],
      },
    });
    expect(paths[2]).toEqual({
      kind: 'ref',
      path: { kind: 'step', resultVar: 'login', path: [{ kind: 'lit', seg: 'status' }] },
    });
    expect(paths[3]).toEqual({ kind: 'ref', path: { kind: 'input', name: 'env' } });
  });

  it('lets a captured var shadow a vault key, but a slug beats both', () => {
    const extract: Step = {
      kind: 'extract',
      id: 's2',
      name: 'Grab token',
      captures: [{ var: 'token', path: 'login.body.token' }],
    };
    const use = requestStep('s3', 'Use', { url: 'https://api.test/{{token}}/{{login}}' });
    const ir = analyze(
      routineSource(routine({ steps: [login, extract, use] }), {
        vaultKeys: [key('token', true, false), key('login')],
      }),
    );
    const args = callSteps(ir.routines[0].steps)[1].args;
    // token: var shadows the vault key; login: slug shadows the vault key
    // and a bare request ref defaults to body.
    expect(args[0].value[0]).toEqual({
      kind: 'ref',
      path: { kind: 'var', varName: 'token', path: [] },
    });
    expect(args[1].value[0]).toEqual({
      kind: 'ref',
      path: { kind: 'step', resultVar: 'login', path: [{ kind: 'lit', seg: 'body' }] },
    });
    expect(ir.env).toEqual([]);
  });

  it('does not resolve refs to steps that have not been emitted yet', () => {
    const early = requestStep('s1', 'Early', { url: 'https://api.test/{{later.body.id}}' });
    const later = requestStep('s2', 'Later', {});
    const ir = analyze(routineSource(routine({ steps: [early, later] })));
    expect(callSteps(ir.routines[0].steps)[0].args[0].value).toEqual([
      { kind: 'lit', text: '{{later.body.id}}' },
    ]);
    expect(ir.warnings.some((w) => w.includes('later.body.id'))).toBe(true);
  });

  it('merges routine default headers with step headers winning', () => {
    const withOwn = requestStep('s2', 'Own', {
      headers: [{ name: 'X-Api', value: 'mine', enabled: true }],
    });
    const ir = analyze(
      routineSource(
        routine({
          steps: [login, withOwn],
          config: { defaultHeaders: [{ name: 'X-Api', value: '{{apiKey}}', enabled: true }] },
        }),
        { vaultKeys: [key('apiKey')] },
      ),
    );
    expect(ir.requests[0].headers).toEqual([
      {
        name: 'X-Api',
        value: [{ kind: 'ref', path: { kind: 'env', envName: 'API_KEY', secret: false } }],
      },
    ]);
    expect(ir.requests[1].headers).toEqual([
      { name: 'X-Api', value: [{ kind: 'lit', text: 'mine' }] },
    ]);
  });
});

describe('analyze: bindings and branches', () => {
  const login = requestStep('s1', 'Login', {});

  it('reuses one binding for duplicate slugs: let then assign', () => {
    const again = requestStep('s2', 'Login', {});
    const ir = analyze(routineSource(routine({ steps: [login, again] })));
    const calls = callSteps(ir.routines[0].steps);
    expect(calls[0]).toMatchObject({ resultVar: 'login', bind: 'let' });
    expect(calls[1]).toMatchObject({ resultVar: 'login', bind: 'assign' });
    // Two distinct functions still exist (the requests may differ).
    expect(ir.requests.map((r) => r.fnName)).toEqual(['login', 'login2']);
  });

  it('hoists bindings first assigned inside a branch', () => {
    const cond: Step = {
      kind: 'condition',
      id: 'c1',
      name: 'If ok',
      condition: { combinator: 'and', rules: [{ left: 'login.status', op: 'eq', right: '200' }] },
      thenBranch: [
        {
          kind: 'extract',
          id: 's2',
          name: 'Grab',
          captures: [{ var: 'flag', path: 'login.body.ok' }],
        },
      ],
      elseBranch: [],
    };
    const use = requestStep('s3', 'Use', { url: 'https://api.test/{{flag}}' });
    const ir = analyze(routineSource(routine({ steps: [login, cond, use] })));
    const fn = ir.routines[0];
    expect(fn.hoisted.map((h) => h.name)).toEqual(['flag']);
    const condIr = fn.steps[1];
    if (condIr.kind !== 'condition') throw new Error('expected condition');
    expect(condIr.cond.rules[0]).toEqual({
      left: {
        kind: 'value',
        path: { kind: 'step', resultVar: 'login', path: [{ kind: 'lit', seg: 'status' }] },
      },
      op: 'eq',
      right: { kind: 'lit', value: 200 },
    });
    const extract = condIr.thenBranch[0];
    if (extract.kind !== 'extract') throw new Error('expected extract');
    expect(extract.bindings[0].bind).toBe('hoist');
    // The post-branch ref sees the hoisted var.
    expect(callSteps(fn.steps)[1].args[0].value[0]).toEqual({
      kind: 'ref',
      path: { kind: 'var', varName: 'flag', path: [] },
    });
  });

  it('classifies literal rule sides like the engine reads them', () => {
    const cond: Step = {
      kind: 'condition',
      id: 'c1',
      name: 'Kinds',
      condition: {
        combinator: 'or',
        rules: [
          { left: '"quoted"', op: 'ne', right: 'true' },
          { left: 'null', op: 'eq', right: '-3.5' },
          { left: 'login.body.ok', op: 'exists', right: '' },
        ],
      },
      thenBranch: [],
      elseBranch: [],
    };
    const ir = analyze(routineSource(routine({ steps: [login, cond] })));
    const condIr = ir.routines[0].steps[1];
    if (condIr.kind !== 'condition') throw new Error('expected condition');
    expect(condIr.cond.rules[0].left).toEqual({ kind: 'lit', value: 'quoted' });
    expect(condIr.cond.rules[0].right).toEqual({ kind: 'lit', value: true });
    expect(condIr.cond.rules[1].left).toEqual({ kind: 'lit', value: null });
    expect(condIr.cond.rules[1].right).toEqual({ kind: 'lit', value: -3.5 });
    expect(condIr.cond.rules[2].right).toEqual({ kind: 'empty' });
  });

  it('parses dynamic capture paths into dyn segments', () => {
    const steps: Step[] = [
      login,
      { kind: 'prompt', id: 's2', name: 'Pick index', var: 'idx', label: 'Index?', default: '0' },
      {
        kind: 'extract',
        id: 's3',
        name: 'Item id',
        captures: [{ var: 'itemId', path: 'login.body.items.{{idx}}.id' }],
      },
    ];
    const ir = analyze(routineSource(routine({ steps })));
    const extract = ir.routines[0].steps[2];
    if (extract.kind !== 'extract') throw new Error('expected extract');
    expect(extract.bindings[0].value).toEqual({
      kind: 'step',
      resultVar: 'login',
      path: [
        { kind: 'lit', seg: 'body' },
        { kind: 'lit', seg: 'items' },
        { kind: 'dyn', expr: { kind: 'var', varName: 'idx', path: [] } },
        { kind: 'lit', seg: 'id' },
      ],
    });
  });

  it('types select items from the source array and surfaces the callback', () => {
    const reports = new Map([
      [
        'routine-1',
        report(record('s1', 'login', { response: response({ users: [{ id: 1, name: 'a' }] }) })),
      ],
    ]);
    const steps: Step[] = [
      login,
      {
        kind: 'select',
        id: 's2',
        name: 'Pick user',
        source: 'login.body.users',
        label: '{{item.name}}',
        capture: 'user',
      },
      requestStep('s3', 'Fetch', { url: 'https://api.test/{{user.id}}' }),
    ];
    const ir = analyze(routineSource(routine({ steps }), { reports }));
    const fn = ir.routines[0];
    expect(fn.selects).toEqual([
      { paramName: 'pickUser', stepName: 'Pick user', itemTypeName: 'User' },
    ]);
    const select = fn.steps[1];
    if (select.kind !== 'select') throw new Error('expected select');
    expect(select.itemType).toEqual({
      kind: 'object',
      fields: [
        { name: 'id', type: { kind: 'primitive', name: 'number' }, optional: false },
        { name: 'name', type: { kind: 'primitive', name: 'string' }, optional: false },
      ],
    });
  });
});

describe('analyze: subroutines', () => {
  const child = routine({
    id: 'child-1',
    name: 'Login Flow',
    steps: [
      requestStep('c1', 'Login', {}),
      {
        kind: 'extract',
        id: 'c2',
        name: 'Grab',
        captures: [{ var: 'token', path: 'login.body.token' }],
      },
    ],
  });

  it('analyzes the closure and exposes flat outputs under the step slug', () => {
    const steps: Step[] = [
      { kind: 'subroutine', id: 's1', name: 'Auth', sourceId: 'child-1', inputs: [] },
      requestStep('s2', 'Use', { url: 'https://api.test/{{auth.token}}/{{auth.status}}' }),
    ];
    const ir = analyze(routineSource(routine({ steps }), { children: [child] }));
    expect(ir.routines.map((r) => r.fnName)).toEqual(['runCheckoutFlow', 'runLoginFlow']);
    const args = callSteps(ir.routines[0].steps)[0].args;
    // `auth.token` is a child var → direct field; `auth.status` response field.
    expect(args[0].value[0]).toEqual({
      kind: 'ref',
      path: { kind: 'step', resultVar: 'auth', path: [{ kind: 'lit', seg: 'token' }] },
    });
    expect(args[1].value[0]).toEqual({
      kind: 'ref',
      path: { kind: 'step', resultVar: 'auth', path: [{ kind: 'lit', seg: 'status' }] },
    });
    const childIR = ir.routines[1];
    expect(childIR.returnTypeName).toBe('LoginFlowResult');
    if (childIR.returnType.kind !== 'object') throw new Error('expected object');
    expect(childIR.returnType.fields.map((f) => f.name)).toEqual([
      'status',
      'durationMs',
      'headers',
      'body',
      'token',
    ]);
  });

  it('skips circular references with a warning', () => {
    const a = routine({
      id: 'routine-1',
      name: 'A',
      steps: [{ kind: 'subroutine', id: 's1', name: 'Go B', sourceId: 'child-b', inputs: [] }],
    });
    const b = routine({
      id: 'child-b',
      name: 'B',
      steps: [{ kind: 'subroutine', id: 's2', name: 'Go A', sourceId: 'routine-1', inputs: [] }],
    });
    const ir = analyze(routineSource(a, { children: [a, b] }));
    expect(ir.warnings.some((w) => w.includes('circular'))).toBe(true);
    expect(ir.routines[1].steps).toEqual([]);
  });

  it('binds child inputs from the caller scope', () => {
    const withInputs = routine({
      id: 'child-1',
      name: 'Child',
      config: { inputs: [{ name: 'token', default: '' }] },
      steps: [requestStep('c1', 'Ping', {})],
    });
    const steps: Step[] = [
      requestStep('s1', 'Login', {}),
      {
        kind: 'subroutine',
        id: 's2',
        name: 'Call child',
        sourceId: 'child-1',
        inputs: [
          { name: 'token', value: '{{login.body.token}}' },
          { name: '', value: 'dropped' },
        ],
      },
    ];
    const ir = analyze(routineSource(routine({ steps }), { children: [withInputs] }));
    const sub = ir.routines[0].steps[1];
    if (sub.kind !== 'subroutine') throw new Error('expected subroutine');
    expect(sub.args).toEqual([
      {
        input: 'token',
        value: [
          {
            kind: 'ref',
            path: {
              kind: 'step',
              resultVar: 'login',
              path: [
                { kind: 'lit', seg: 'body' },
                { kind: 'lit', seg: 'token' },
              ],
            },
          },
        ],
      },
    ]);
  });
});

describe('runDataStatus and cookies', () => {
  const login = requestStep('s1', 'Login', {});
  const fetchStep = requestStep('s2', 'Fetch', {});

  it('grades complete / partial / none across the closure', () => {
    const main = routine({ steps: [login, fetchStep] });
    const none = runDataStatus(routineSource(main));
    expect(none).toEqual({
      state: 'none',
      missing: ['Login', 'Fetch'],
      missingIds: ['s1', 's2'],
    });

    const partial = runDataStatus(
      routineSource(main, {
        reports: new Map([
          ['routine-1', report(record('s1', 'login', { response: response({}) }))],
        ]),
      }),
    );
    expect(partial.state).toBe('partial');
    expect(partial.missing).toEqual(['Fetch']);

    const complete = runDataStatus(
      routineSource(main, {
        reports: new Map([
          [
            'routine-1',
            report(
              record('s1', 'login', { response: response({}) }),
              record('s2', 'fetch', { response: response({}) }),
            ),
          ],
        ]),
      }),
    );
    expect(complete.state).toBe('complete');
  });

  it('counts child steps but only offers own steps as runnable', () => {
    const child = routine({ id: 'child-1', name: 'Child', steps: [requestStep('c1', 'Ping', {})] });
    const main = routine({
      steps: [{ kind: 'subroutine', id: 's1', name: 'Auth', sourceId: 'child-1', inputs: [] }],
    });
    const status = runDataStatus(routineSource(main, { children: [child] }));
    expect(status.missing).toEqual(['Auth', 'Ping']);
    expect(status.missingIds).toEqual(['s1']);
  });

  it('requests the cookie jar only when run data shows Set-Cookie', () => {
    const main = routine({ steps: [login, fetchStep] });
    const plain = analyze(
      routineSource(main, {
        reports: new Map([
          ['routine-1', report(record('s1', 'login', { response: response({}) }))],
        ]),
      }),
    );
    expect(plain.needsCookieJar).toBe(false);
    const withCookie = analyze(
      routineSource(main, {
        reports: new Map([
          [
            'routine-1',
            report(
              record('s1', 'login', {
                response: response({}, [{ name: 'Set-Cookie', value: 'sid=1', enabled: true }]),
              }),
            ),
          ],
        ]),
      }),
    );
    expect(withCookie.needsCookieJar).toBe(true);
  });
});
