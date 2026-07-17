import { describe, expect, it } from 'vitest';
import type { HttpRequest, Step } from '@/ipc';
import { missingDependencies } from '../deps';

function request(partial: Partial<HttpRequest> = {}): HttpRequest {
  return {
    method: 'GET',
    url: 'https://api.test',
    headers: [],
    query: [],
    body: { type: 'none' },
    options: { timeoutMs: null, followRedirects: true, maxRedirects: null, verifyTls: true },
    ...partial,
  };
}

function requestStep(id: string, req: Partial<HttpRequest>, name = `Step ${id}`): Step {
  return { kind: 'request', id, name, request: request(req), sourceId: null, frozen: false };
}

const resolve = (step: Extract<Step, { kind: 'request' }>) => step.request;

describe('missingDependencies', () => {
  it('sees references in every body surface, file path included', () => {
    const login = requestStep('login', { url: 'https://api.test/login' }, 'Login');
    const surfaces: Step[] = [
      requestStep('t1', { body: { type: 'json', value: { text: '{"a":"{{login.body.id}}"}' } } }),
      requestStep('t2', {
        body: {
          type: 'form',
          value: { fields: [{ name: 'a', value: '{{login.body.id}}', enabled: true }] },
        },
      }),
      requestStep('t3', {
        body: {
          type: 'file',
          value: { path: '/exports/{{login.body.id}}.json', contentType: null },
        },
      }),
    ];
    for (const target of surfaces) {
      expect(missingDependencies([login, target], target, null, undefined, [], resolve)).toEqual([
        login,
      ]);
    }
  });

  it('ignores vault keys and inputs', () => {
    const login = requestStep('login', {}, 'Login');
    const target = requestStep('t', {
      body: {
        type: 'file',
        value: { path: '{{base_dir}}/{{inputs.name}}.json', contentType: null },
      },
    });
    expect(
      missingDependencies([login, target], target, null, undefined, ['base_dir'], resolve),
    ).toEqual([]);
  });
});
