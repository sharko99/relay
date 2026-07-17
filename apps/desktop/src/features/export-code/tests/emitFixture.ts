import type { Step } from '@/ipc';
import type { ExportSource } from '../analyze';
import { key, record, report, requestStep, response, routine, routineSource } from './fixtures';

// One rich routine exercising every step kind, used by the emitter tests
// and the end-to-end verification script.

export function orderFlowSource(): ExportSource {
  const steps: Step[] = [
    requestStep('s1', 'Login', {
      method: 'POST',
      url: '{{baseUrl}}/login',
      body: { type: 'json', value: { text: '{"user":"{{inputs.env}}"}' } },
    }),
    {
      kind: 'extract',
      id: 's2',
      name: 'Grab token',
      captures: [{ var: 'token', path: 'login.body.token' }],
    },
    {
      kind: 'assert',
      id: 's12',
      name: 'Login ok',
      condition: {
        combinator: 'and',
        rules: [
          { left: 'login.status', op: 'eq', right: '200' },
          { left: 'token', op: 'exists', right: '' },
        ],
      },
    },
    requestStep('s3', 'List users', { url: '{{baseUrl}}/users?token={{token}}' }),
    {
      kind: 'select',
      id: 's4',
      name: 'Pick user',
      source: 'listUsers.body.users',
      label: '{{item.name}}',
      capture: 'user',
    },
    {
      kind: 'prompt',
      id: 's5',
      name: 'Ask note',
      var: 'note',
      label: 'Note?',
      default: 'hello {{user.id}}',
    },
    {
      kind: 'condition',
      id: 's6',
      name: 'If admin',
      condition: {
        combinator: 'and',
        rules: [{ left: 'user.role', op: 'eq', right: '"admin"' }],
      },
      thenBranch: [
        requestStep('s7', 'Admin ping', { url: '{{baseUrl}}/admin' }),
        {
          kind: 'extract',
          id: 's8',
          name: 'Grab flag',
          captures: [{ var: 'flag', path: 'adminPing.status' }],
        },
      ],
      elseBranch: [{ kind: 'delay', id: 's9', name: 'Cool off', ms: 500 }],
    },
    {
      kind: 'subroutine',
      id: 's10',
      name: 'Audit',
      sourceId: 'routine-2',
      inputs: [{ name: 'source', value: '{{user.name}}' }],
    },
    requestStep('s11', 'Finish', {
      method: 'POST',
      url: '{{baseUrl}}/finish',
      body: { type: 'json', value: { text: '{"stamp":"{{audit.stamp}}","ok":"{{$.ok}}"}' } },
    }),
  ];

  const child = routine({
    id: 'routine-2',
    name: 'Audit Trail',
    config: { inputs: [{ name: 'source', default: '' }] },
    steps: [
      requestStep('c1', 'Stamp', {
        method: 'POST',
        url: '{{baseUrl}}/audit',
        body: { type: 'json', value: { text: '{"src":"{{inputs.source}}"}' } },
      }),
      {
        kind: 'extract',
        id: 'c2',
        name: 'Grab stamp',
        captures: [{ var: 'stamp', path: 'stamp.body.id' }],
      },
    ],
  });

  const mainReport = report(
    record('s1', 'login', {
      response: response({ token: 't1' }, [
        { name: 'Set-Cookie', value: 'sid=1; Path=/', enabled: true },
      ]),
    }),
    record('s2', 'grabToken', { vars: [{ name: 'token', value: 't1', enabled: true }] }),
    record('s3', 'listUsers', {
      response: response({ users: [{ id: 1, name: 'a', role: 'admin' }] }),
    }),
    record('s4', 'pickUser', {
      vars: [{ name: 'user', value: '{"id":1,"name":"a","role":"admin"}', enabled: true }],
    }),
    record('s5', 'askNote', { vars: [{ name: 'note', value: 'hi', enabled: true }] }),
    record('s7', 'adminPing', { response: response({ ok: true }) }),
    record('s8', 'grabFlag', { vars: [{ name: 'flag', value: '200', enabled: true }] }),
    record('s10', 'audit', { outputs: '{"stamp":"st1","status":200}' }),
    // "Finish" (s11) has no record: partial run data, body types unknown.
  );
  const childReport = report(
    record('c1', 'stamp', { response: response({ id: 'st1' }) }),
    record('c2', 'grabStamp', { vars: [{ name: 'stamp', value: 'st1', enabled: true }] }),
  );

  return routineSource(
    routine({
      name: 'Order Flow',
      config: {
        inputs: [{ name: 'env', default: 'prod' }],
        defaultDelayMs: 10,
        retryAttempts: 2,
        retryBackoffMs: 100,
        defaultHeaders: [{ name: 'X-Api-Key', value: '{{apiKey}}', enabled: true }],
      },
      steps,
    }),
    {
      children: [child],
      reports: new Map([
        ['routine-1', mainReport],
        ['routine-2', childReport],
      ]),
      vaultKeys: [key('apiKey', true, false), key('baseUrl')],
    },
  );
}
