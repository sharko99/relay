import { describe, expect, it } from 'vitest';
import type { HttpRequest, RoutineConfig, Step } from '@/ipc';
import {
  findStarts,
  type ReplaceSelection,
  replaceInLinkedRequest,
  replaceInRoutine,
  searchRoutine,
} from '../search';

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

const CLUB = { query: '/masada/clubs/1416', caseSensitive: false };

describe('findStarts', () => {
  it('finds non-overlapping occurrences, case-insensitively by default', () => {
    expect(findStarts('aaaa', { query: 'aa', caseSensitive: true })).toEqual([0, 2]);
    expect(findStarts('Club and CLUB', { query: 'club', caseSensitive: false })).toEqual([0, 9]);
    expect(findStarts('Club and CLUB', { query: 'club', caseSensitive: true })).toEqual([]);
    expect(findStarts('anything', { query: '', caseSensitive: false })).toEqual([]);
  });
});

describe('searchRoutine', () => {
  const steps: Step[] = [
    requestStep('s1', {
      url: 'https://api.test/masada/clubs/1416/members',
      headers: [{ name: 'x-user-club-id', value: '/masada/clubs/1416', enabled: true }],
    }),
    requestStep('s2', {
      headers: [{ name: 'x-user-club-id', value: '/masada/clubs/1416', enabled: true }],
      body: { type: 'json', value: { text: '{"club":"/masada/clubs/1416"}' } },
    }),
    {
      kind: 'condition',
      id: 'c1',
      name: 'If member',
      condition: {
        combinator: 'and',
        rules: [{ left: 's1.status', op: 'eq', right: '/masada/clubs/1416' }],
      },
      thenBranch: [requestStep('s3', { url: 'https://x/{{inputs.club}}' })],
      elseBranch: [],
    } as Step,
  ];

  it('finds every field occurrence across steps and branches', () => {
    const matches = searchRoutine(steps, undefined, [], CLUB);
    const labels = matches.map((m) => `${m.stepId}:${m.label}`);
    expect(labels).toEqual([
      's1:URL',
      's1:Header x-user-club-id',
      's2:Header x-user-club-id',
      's2:Body',
      'c1:Rule right',
    ]);
  });

  it('searches routine settings and linked requests', () => {
    const config: RoutineConfig = {
      inputs: [{ name: 'club', default: '/masada/clubs/1416' }],
      defaultHeaders: [{ name: 'x-user-club-id', value: '/masada/clubs/1416', enabled: true }],
    };
    const linked = [
      {
        sourceId: 'req-9',
        request: request({
          headers: [{ name: 'x-user-club-id', value: '/masada/clubs/1416', enabled: true }],
        }),
      },
    ];
    const matches = searchRoutine([], config, linked, CLUB);
    expect(matches.map((m) => m.label)).toEqual([
      'Input club',
      'Default header x-user-club-id',
      'Header x-user-club-id',
    ]);
    expect(matches[2].sourceId).toBe('req-9');
  });

  it('skips linked steps in the document walk — their text lives in the file', () => {
    const linkedStep: Step = {
      kind: 'request',
      id: 's9',
      name: 'Get clubs',
      request: request({ url: 'https://stale/masada/clubs/1416' }),
      sourceId: 'req-9',
      frozen: false,
    };
    expect(searchRoutine([linkedStep], undefined, [], CLUB)).toEqual([]);
  });
});

describe('replaceInRoutine', () => {
  const twoSteps: Step[] = [
    requestStep('s1', {
      headers: [{ name: 'x-user-club-id', value: '/masada/clubs/1416', enabled: true }],
    }),
    requestStep('s2', {
      headers: [{ name: 'x-user-club-id', value: '/masada/clubs/1416', enabled: true }],
    }),
  ];

  it('replaces everything when every field is selected', () => {
    const sel: ReplaceSelection = new Map([
      ['s1.h0.value', null],
      ['s2.h0.value', null],
    ]);
    const { steps, changed, replaced } = replaceInRoutine(
      twoSteps,
      undefined,
      sel,
      CLUB,
      '{{clubId}}',
    );
    expect(changed).toBe(true);
    expect(replaced).toBe(2);
    for (const s of steps) {
      if (s.kind === 'request') expect(s.request.headers[0].value).toBe('{{clubId}}');
    }
  });

  it('honors opt-outs — unselected fields stay untouched', () => {
    const sel: ReplaceSelection = new Map([['s2.h0.value', null]]);
    const { steps, replaced } = replaceInRoutine(twoSteps, undefined, sel, CLUB, '/masada/clubs/9');
    expect(replaced).toBe(1);
    const [a, b] = steps;
    if (a.kind === 'request') expect(a.request.headers[0].value).toBe('/masada/clubs/1416');
    if (b.kind === 'request') expect(b.request.headers[0].value).toBe('/masada/clubs/9');
  });

  it('replaces specific occurrences within one field', () => {
    const steps: Step[] = [
      requestStep('s1', { body: { type: 'json', value: { text: 'id id id' } } }),
    ];
    const sel: ReplaceSelection = new Map([['s1.body', new Set([1])]]);
    const { steps: next, replaced } = replaceInRoutine(
      steps,
      undefined,
      sel,
      { query: 'id', caseSensitive: true },
      'club',
    );
    expect(replaced).toBe(1);
    const s = next[0];
    if (s.kind === 'request' && s.request.body.type === 'json') {
      expect(s.request.body.value.text).toBe('id club id');
    } else {
      throw new Error('unexpected step shape');
    }
  });

  it('walks GraphQL query and variables as separate fields', () => {
    const steps: Step[] = [
      requestStep('s1', {
        body: { type: 'graphql', value: { query: 'query { club(id: 1) }', variables: '{"id":1}' } },
      }),
    ];
    const sel: ReplaceSelection = new Map([
      ['s1.body.query', null],
      ['s1.body.variables', null],
    ]);
    const { steps: next, replaced } = replaceInRoutine(
      steps,
      undefined,
      sel,
      { query: '1', caseSensitive: true },
      '2',
    );
    expect(replaced).toBe(2);
    const s = next[0];
    if (s.kind === 'request' && s.request.body.type === 'graphql') {
      expect(s.request.body.value.query).toBe('query { club(id: 2) }');
      expect(s.request.body.value.variables).toBe('{"id":2}');
    } else {
      throw new Error('unexpected step shape');
    }
  });

  it('is a no-op (changed=false) when nothing is selected', () => {
    const { changed, replaced } = replaceInRoutine(twoSteps, undefined, new Map(), CLUB, 'x');
    expect(changed).toBe(false);
    expect(replaced).toBe(0);
  });

  it('survives replacements that contain the query', () => {
    const steps: Step[] = [requestStep('s1', { url: 'https://x/masada/clubs/1416' })];
    const sel: ReplaceSelection = new Map([['s1.url', null]]);
    const { steps: next } = replaceInRoutine(steps, undefined, sel, CLUB, '/masada/clubs/1416/x');
    const s = next[0];
    if (s.kind === 'request') expect(s.request.url).toBe('https://x/masada/clubs/1416/x');
  });
});

describe('replaceInLinkedRequest', () => {
  it('rewrites the linked request content under its own key space', () => {
    const req = request({
      headers: [{ name: 'x-user-club-id', value: '/masada/clubs/1416', enabled: true }],
    });
    const sel: ReplaceSelection = new Map([['src.req-9.h0.value', null]]);
    const { request: next, replaced } = replaceInLinkedRequest(req, 'req-9', sel, CLUB, '/new');
    expect(replaced).toBe(1);
    expect(next.headers[0].value).toBe('/new');
  });
});
