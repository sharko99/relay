// Demo fixtures for the promo harness: a staged "Nebula" mission-control
// workspace served by scripts/promo/mock.ts. Everything is fictional; secrets
// never appear as values (mirroring invariant #8 — records carry '•••••').
import type {
  AppInfo,
  CookieInfo,
  HistoryEntry,
  HistorySummary,
  HttpRequest,
  HttpResponse,
  KeyValue,
  McpServeConfig,
  McpServerConfig,
  NetworkSettingsView,
  RequestNode,
  RequestOptions,
  ResolvedVar,
  Routine,
  RoutineNode,
  RunReport,
  StepRunRecord,
  TreeNode,
  UndoStatus,
  VaultFile,
  WebhookCapture,
  Workspace,
  WorkspaceInfo,
} from '@/ipc';

export const ROOT = '/Users/nova/Nebula';
const REQ = `${ROOT}/requests`;
const RTS = `${ROOT}/routines`;
export const VAULT_PATH = `${ROOT}/vaults/Nebula.vault.yaml`;

const NOW = Date.now();
const MIN = 60_000;

// --- small builders --------------------------------------------------------

const OPTS: RequestOptions = {
  timeoutMs: null,
  followRedirects: true,
  maxRedirects: null,
  verifyTls: true,
  useCookies: true,
};

const kv = (name: string, value: string): KeyValue => ({ name, value, enabled: true });

function req(method: string, url: string, extra: Partial<HttpRequest> = {}): HttpRequest {
  return { method, url, headers: [], query: [], body: { type: 'none' }, options: OPTS, ...extra };
}

const json = (o: unknown) => JSON.stringify(o, null, 2);
const bytes = (s: string) => new TextEncoder().encode(s).length;

function res(
  status: number,
  statusText: string,
  bodyText: string,
  finalUrl: string,
  totalMs: number,
  extraHeaders: KeyValue[] = [],
): HttpResponse {
  const ttfb = Math.max(24, Math.round(totalMs * 0.72));
  return {
    status,
    statusText,
    httpVersion: 'HTTP/2',
    headers: [
      kv('content-type', 'application/json; charset=utf-8'),
      kv('server', 'nebula-edge'),
      kv('x-request-id', '01J2QG8Z6WQXP4V0'),
      kv('x-ratelimit-remaining', '994'),
      kv('cache-control', 'no-store'),
      ...extraHeaders,
    ],
    body: { text: { text: bodyText } },
    sizeBytes: bytes(bodyText),
    truncated: false,
    finalUrl,
    redirected: false,
    timing: {
      dnsMs: 2,
      tcpMs: 9,
      tlsMs: 18,
      ttfbMs: ttfb,
      downloadMs: Math.max(2, totalMs - ttfb - 29),
      totalMs,
    },
  };
}

// --- canned response bodies ------------------------------------------------

const MISSION_BODY = json({
  mission: {
    id: 'msn_7f3a2c',
    name: 'Callisto Relay',
    status: 'in_flight',
    vehicle: 'Aquila IX',
    launched_at: '2026-07-14T09:32:00Z',
    orbit: { apogee_km: 412.7, perigee_km: 402.1, inclination_deg: 51.6, period_min: 92.8 },
    crew: [
      { name: 'R. Okafor', role: 'commander' },
      { name: 'J. Lindqvist', role: 'pilot' },
      { name: 'M. Tanaka', role: 'flight_engineer' },
      { name: 'A. Deshpande', role: 'mission_specialist' },
    ],
    telemetry: { velocity_kms: 7.66, altitude_km: 408.2, signal_db: -92.4, status: 'nominal' },
  },
});

const MISSION_LIST_BODY = json({
  missions: [
    { id: 'msn_7f3a2c', name: 'Callisto Relay', status: 'in_flight', crew: 4 },
    { id: 'msn_5b90ee', name: 'Ganymede Survey', status: 'prelaunch', crew: 0 },
    { id: 'msn_31c8ad', name: 'Europa Descent', status: 'complete', crew: 2 },
  ],
  total: 3,
});

const TELEMETRY_BODY = json({
  telemetry: {
    mission: 'msn_7f3a2c',
    frame: 88412,
    velocity_kms: 7.66,
    altitude_km: 408.2,
    signal_db: -92.4,
    battery_pct: 87,
    status: 'nominal',
    received_at: new Date(NOW - 2 * MIN).toISOString(),
  },
});

const TOKEN_BODY = json({
  access_token: 'eyJhbGciOiJSUzI1NiIsImtpZCI6ImdyZC0wNCJ9.eyJzY29wZSI6Im1pc3Npb25zIn0',
  token_type: 'Bearer',
  expires_in: 3600,
  scope: 'missions.read missions.write telemetry.read',
});

const CREATE_BODY = json({
  mission: { id: 'msn_9c41e0', name: 'Callisto Relay', status: 'prelaunch', vehicle: 'Aquila IX' },
});

const BURN_BODY = json({
  burn: { stage: 2, duration_s: 184, delta_v_ms: 312, scheduled_at: '2026-07-20T18:04:00Z' },
});

const ROSTER_BODY = json({
  crew: [
    { id: 'cr_02', name: 'R. Okafor', role: 'commander', missions: 3 },
    { id: 'cr_05', name: 'J. Lindqvist', role: 'pilot', missions: 1 },
    { id: 'cr_08', name: 'M. Tanaka', role: 'flight_engineer', missions: 2 },
    { id: 'cr_11', name: 'A. Deshpande', role: 'mission_specialist', missions: 4 },
  ],
});

const GRAPHQL_BODY = json({
  data: {
    mission: {
      name: 'Callisto Relay',
      status: 'IN_FLIGHT',
      vehicle: { name: 'Aquila IX', thrustKn: 7607, reusable: true },
      crew: [
        { name: 'R. Okafor', role: 'COMMANDER' },
        { name: 'J. Lindqvist', role: 'PILOT' },
        { name: 'M. Tanaka', role: 'FLIGHT_ENGINEER' },
      ],
      telemetry: [
        { velocityKms: 7.66, altitudeKm: 408.2, signalDb: -92.4 },
        { velocityKms: 7.65, altitudeKm: 407.9, signalDb: -91.8 },
        { velocityKms: 7.66, altitudeKm: 408.4, signalDb: -92.1 },
      ],
    },
  },
});

const NOTIFY_BODY = json({ delivered: true, channel: 'flight-ops', at: '2026-07-20T17:42:11Z' });

// --- requests --------------------------------------------------------------

interface Fixture {
  path: string;
  node: RequestNode;
}

function fixture(dir: string, id: string, name: string, request: HttpRequest): Fixture {
  return {
    path: `${dir}/${name}.relay.yaml`,
    node: { schemaVersion: 1, id, name, request },
  };
}

const auth = { type: 'bearer', token: '{{access_token}}' } as const;

export const FIXTURES: Fixture[] = [
  fixture(
    `${REQ}/missions`,
    'req-list-missions',
    'List missions',
    req('GET', '{{base_url}}/v1/missions', {
      query: [kv('status', 'active'), kv('limit', '20')],
      headers: [kv('Accept', 'application/json')],
      auth,
    }),
  ),
  fixture(
    `${REQ}/missions`,
    'req-mission-detail',
    'Mission detail',
    req('GET', '{{base_url}}/v1/missions/{{mission_id}}', {
      query: [kv('expand', 'telemetry,crew'), kv('units', 'metric')],
      headers: [kv('Accept', 'application/json'), kv('X-Ground-Station', 'svalbard-04')],
      auth,
    }),
  ),
  fixture(
    `${REQ}/missions`,
    'req-create-mission',
    'Create mission',
    req('POST', '{{base_url}}/v1/missions', {
      headers: [kv('Accept', 'application/json')],
      body: {
        type: 'json',
        value: {
          text: json({
            name: 'Callisto Relay',
            vehicle: 'Aquila IX',
            window: { open: '2026-08-02T04:10:00Z', close: '2026-08-02T06:40:00Z' },
          }),
        },
      },
      auth,
    }),
  ),
  fixture(
    `${REQ}/missions`,
    'req-abort-mission',
    'Abort mission',
    req('DELETE', '{{base_url}}/v1/missions/{{mission_id}}', { auth }),
  ),
  fixture(
    `${REQ}/telemetry`,
    'req-latest-telemetry',
    'Latest telemetry',
    req('GET', '{{base_url}}/v1/telemetry/{{mission_id}}/latest', {
      headers: [kv('Accept', 'application/json')],
      auth,
    }),
  ),
  fixture(
    `${REQ}/telemetry`,
    'req-downlink',
    'Downlink window',
    req('GET', '{{base_url}}/v1/telemetry/{{mission_id}}/window', {
      query: [kv('duration', '90s')],
      auth,
    }),
  ),
  fixture(`${REQ}/crew`, 'req-roster', 'Roster', req('GET', '{{base_url}}/v1/crew', { auth })),
  fixture(
    `${REQ}/crew`,
    'req-assign',
    'Assign specialist',
    req('PUT', '{{base_url}}/v1/crew/cr_08/assignment', {
      body: { type: 'json', value: { text: json({ mission: '{{mission_id}}', seat: 2 }) } },
      auth,
    }),
  ),
  fixture(
    `${REQ}/auth`,
    'req-exchange-token',
    'Exchange token',
    req('POST', '{{base_url}}/oauth/token', {
      body: {
        type: 'form',
        value: {
          fields: [
            kv('grant_type', 'client_credentials'),
            kv('client_id', '{{client_id}}'),
            kv('client_secret', '{{client_secret}}'),
          ],
        },
      },
    }),
  ),
  fixture(
    REQ,
    'req-mission-graph',
    'Mission graph',
    req('POST', '{{base_url}}/graphql', {
      body: {
        type: 'graphql',
        value: {
          query: [
            'query MissionGraph($id: ID!) {',
            '  mission(id: $id) {',
            '    name',
            '    status',
            '    vehicle { name thrustKn reusable }',
            '    crew { name role }',
            '    telemetry(last: 3) {',
            '      velocityKms',
            '      altitudeKm',
            '      signalDb',
            '    }',
            '  }',
            '}',
          ].join('\n'),
          variables: json({ id: '{{mission_id}}' }),
        },
      },
      auth,
    }),
  ),
];

const byPath = new Map(FIXTURES.map((f) => [f.path, f.node]));
export const requestAt = (path: string): RequestNode => {
  const node = byPath.get(path);
  if (!node) throw { kind: 'io', message: `No demo request at ${path}` };
  return node;
};

const leaf = (f: Fixture): TreeNode => ({
  kind: 'request',
  id: f.node.id,
  name: f.node.name,
  path: f.path,
  method: f.node.request.method,
});
const folder = (name: string, children: TreeNode[]): TreeNode => ({
  kind: 'folder',
  id: `${REQ}/${name}`,
  name,
  path: `${REQ}/${name}`,
  children,
});

const inDir = (dir: string) =>
  FIXTURES.filter((f) => f.path.startsWith(`${REQ}/${dir}/`)).map(leaf);

export function workspace(): Workspace {
  return {
    name: 'Nebula',
    root: ROOT,
    tree: [
      folder('missions', inDir('missions')),
      folder('telemetry', inDir('telemetry')),
      folder('crew', inDir('crew')),
      folder('auth', inDir('auth')),
      leaf(FIXTURES[FIXTURES.length - 1]),
    ],
  };
}

export const WORKSPACES: WorkspaceInfo[] = [
  { path: ROOT, name: 'Nebula', exists: true },
  { path: '/Users/nova/Relay', name: 'Relay', exists: true },
  { path: '/Users/nova/Work/Meridian API', name: 'Meridian API', exists: true },
];

// --- history (drives the response pane on open) ----------------------------

const PROD = 'https://api.nebulahq.io';

const RESPONSES: Record<string, HttpResponse> = {
  'req-mission-detail': res(
    200,
    'OK',
    MISSION_BODY,
    `${PROD}/v1/missions/msn_7f3a2c?expand=telemetry%2Ccrew&units=metric`,
    118,
  ),
  'req-list-missions': res(
    200,
    'OK',
    MISSION_LIST_BODY,
    `${PROD}/v1/missions?status=active&limit=20`,
    96,
  ),
  'req-latest-telemetry': res(
    200,
    'OK',
    TELEMETRY_BODY,
    `${PROD}/v1/telemetry/msn_7f3a2c/latest`,
    74,
  ),
  'req-roster': res(200, 'OK', ROSTER_BODY, `${PROD}/v1/crew`, 88),
  'req-exchange-token': res(200, 'OK', TOKEN_BODY, `${PROD}/oauth/token`, 182),
  'req-create-mission': res(201, 'Created', CREATE_BODY, `${PROD}/v1/missions`, 240),
  'req-mission-graph': res(200, 'OK', GRAPHQL_BODY, `${PROD}/graphql`, 131),
};

interface Hist {
  summary: HistorySummary;
  entry: HistoryEntry;
}

const HISTORY: Hist[] = [];
for (const f of FIXTURES) {
  const response = RESPONSES[f.node.id];
  if (!response) continue;
  [8, 63, 190].forEach((minAgo, i) => {
    const id = `${f.node.id}-h${i}`;
    HISTORY.push({
      summary: {
        id,
        requestId: f.node.id,
        ts: NOW - minAgo * MIN,
        method: f.node.request.method,
        url: response.finalUrl,
        status: response.status,
        statusText: response.statusText,
        durationMs: response.timing.totalMs + i * 9,
        sizeBytes: response.sizeBytes,
      },
      entry: {
        id,
        requestId: f.node.id,
        ts: NOW - minAgo * MIN,
        request: f.node.request,
        response,
      },
    });
  });
}

export const historySummaries = (requestId: string, limit: number): HistorySummary[] =>
  HISTORY.filter((h) => h.summary.requestId === requestId)
    .sort((a, b) => b.summary.ts - a.summary.ts)
    .slice(0, limit)
    .map((h) => h.summary);

export const historyEntry = (id: string): HistoryEntry => {
  const hit = HISTORY.find((h) => h.entry.id === id);
  if (!hit) throw { kind: 'io', message: `No demo history ${id}` };
  return hit.entry;
};

// Live sends: resolve a plausible canned response from the URL.
export function responseFor(request: HttpRequest): HttpResponse {
  const url = request.url;
  const pick = (id: string) => RESPONSES[id];
  if (url.includes('/oauth/token')) return pick('req-exchange-token');
  if (url.includes('/graphql')) return pick('req-mission-graph');
  if (url.includes('/telemetry/')) return pick('req-latest-telemetry');
  if (url.includes('/crew')) return pick('req-roster');
  if (url.includes('/missions') && request.method === 'POST') return pick('req-create-mission');
  if (url.includes('{{mission_id}}')) return pick('req-mission-detail');
  if (url.includes('/missions')) return pick('req-list-missions');
  return res(200, 'OK', json({ ok: true }), url.replace('{{base_url}}', PROD), 64);
}

// --- routines --------------------------------------------------------------

export const LAUNCH_PATH = `${RTS}/Launch sequence.routine.yaml`;
export const NOTIFY_PATH = `${RTS}/Notify ground.routine.yaml`;
const SMOKE_PATH = `${RTS}/ops/Morning smoke test.routine.yaml`;

const LAUNCH: Routine = {
  schemaVersion: 1,
  id: 'rt-launch',
  name: 'Launch sequence',
  config: {
    defaultDelayMs: 250,
    retryAttempts: 1,
    inputs: [{ name: 'vehicle', default: 'Aquila IX' }],
  },
  vaultPath: VAULT_PATH,
  variant: 'staging',
  steps: [
    {
      kind: 'request',
      id: 's-auth',
      name: 'Authenticate',
      frozen: false,
      sourceId: null,
      request: req('POST', '{{base_url}}/oauth/token', {
        body: {
          type: 'form',
          value: {
            fields: [
              kv('grant_type', 'client_credentials'),
              kv('client_id', '{{client_id}}'),
              kv('client_secret', '{{client_secret}}'),
            ],
          },
        },
      }),
    },
    {
      kind: 'extract',
      id: 's-token',
      name: 'Capture token',
      captures: [{ var: 'token', path: '$.access_token' }],
    },
    {
      kind: 'request',
      id: 's-create',
      name: 'Create mission',
      frozen: false,
      sourceId: null,
      request: req('POST', '{{base_url}}/v1/missions', {
        headers: [kv('Authorization', 'Bearer {{token}}')],
        body: {
          type: 'json',
          value: { text: json({ name: 'Callisto Relay', vehicle: '{{inputs.vehicle}}' }) },
        },
      }),
    },
    {
      kind: 'assert',
      id: 's-assert',
      name: 'Mission accepted',
      condition: {
        combinator: 'and',
        rules: [
          { left: 'create-mission.status', op: 'eq', right: '201' },
          { left: 'create-mission.body.mission.id', op: 'exists' },
        ],
      },
    },
    {
      kind: 'request',
      id: 's-poll',
      name: 'Poll telemetry',
      frozen: false,
      sourceId: null,
      request: req('GET', '{{base_url}}/v1/telemetry/{{create-mission.body.mission.id}}/latest'),
    },
    {
      kind: 'condition',
      id: 's-branch',
      name: 'Go for burn',
      condition: {
        combinator: 'and',
        rules: [
          { left: 'poll-telemetry.body.telemetry.status', op: 'eq', right: '"nominal"' },
          { left: 'poll-telemetry.body.telemetry.velocity_kms', op: 'gt', right: '7.5' },
        ],
      },
      thenBranch: [
        {
          kind: 'request',
          id: 's-burn',
          name: 'Confirm burn',
          frozen: false,
          sourceId: null,
          request: req('POST', '{{base_url}}/v1/missions/{{create-mission.body.mission.id}}/burn', {
            body: { type: 'json', value: { text: json({ stage: 2, duration_s: 184 }) } },
          }),
        },
      ],
      elseBranch: [
        {
          kind: 'request',
          id: 's-abort',
          name: 'Abort mission',
          frozen: false,
          sourceId: null,
          request: req('DELETE', '{{base_url}}/v1/missions/{{create-mission.body.mission.id}}'),
        },
      ],
    },
    {
      kind: 'subroutine',
      id: 's-notify',
      name: 'Notify ground',
      sourceId: 'rt-notify',
      inputs: [{ name: 'channel', value: 'flight-ops' }],
    },
  ],
};

const NOTIFY: Routine = {
  schemaVersion: 1,
  id: 'rt-notify',
  name: 'Notify ground',
  config: { inputs: [{ name: 'channel', default: 'flight-ops' }] },
  vaultPath: VAULT_PATH,
  variant: 'staging',
  steps: [
    {
      kind: 'request',
      id: 'n-post',
      name: 'Post update',
      frozen: false,
      sourceId: null,
      request: req('POST', '{{base_url}}/v1/ground/notify', {
        body: {
          type: 'json',
          value: { text: json({ channel: '{{inputs.channel}}', message: 'Mission nominal' }) },
        },
      }),
    },
    {
      kind: 'assert',
      id: 'n-ok',
      name: 'Delivered',
      condition: {
        combinator: 'and',
        rules: [{ left: 'post-update.status', op: 'eq', right: '200' }],
      },
    },
  ],
};

const SMOKE: Routine = {
  schemaVersion: 1,
  id: 'rt-smoke',
  name: 'Morning smoke test',
  vaultPath: VAULT_PATH,
  variant: 'dev',
  steps: [
    {
      kind: 'request',
      id: 'k-auth',
      name: 'Authenticate',
      frozen: false,
      sourceId: null,
      request: req('POST', '{{base_url}}/oauth/token'),
    },
    {
      kind: 'request',
      id: 'k-list',
      name: 'List missions',
      frozen: false,
      sourceId: 'req-list-missions',
      request: req('GET', '{{base_url}}/v1/missions'),
    },
    {
      kind: 'assert',
      id: 'k-ok',
      name: 'API healthy',
      condition: {
        combinator: 'and',
        rules: [{ left: 'list-missions.status', op: 'eq', right: '200' }],
      },
    },
    { kind: 'delay', id: 'k-wait', name: 'Cooldown', ms: 500 },
    {
      kind: 'request',
      id: 'k-tele',
      name: 'Latest telemetry',
      frozen: false,
      sourceId: 'req-latest-telemetry',
      request: req('GET', '{{base_url}}/v1/telemetry/{{mission_id}}/latest'),
    },
  ],
};

const ROUTINES = new Map<string, Routine>([
  [LAUNCH_PATH, LAUNCH],
  [NOTIFY_PATH, NOTIFY],
  [SMOKE_PATH, SMOKE],
]);

export const routineAt = (path: string): Routine => {
  const r = ROUTINES.get(path);
  if (!r) throw { kind: 'io', message: `No demo routine at ${path}` };
  return r;
};

export const ROUTINE_TREE: RoutineNode[] = [
  { kind: 'routine', id: LAUNCH.id, name: LAUNCH.name, path: LAUNCH_PATH, stepCount: 9 },
  { kind: 'routine', id: NOTIFY.id, name: NOTIFY.name, path: NOTIFY_PATH, stepCount: 2 },
  {
    kind: 'folder',
    id: `${RTS}/ops`,
    name: 'ops',
    path: `${RTS}/ops`,
    children: [{ kind: 'routine', id: SMOKE.id, name: SMOKE.name, path: SMOKE_PATH, stepCount: 5 }],
  },
];

// --- run report (hydrates the canvas on open) ------------------------------

const STAGING = 'https://api.staging.nebulahq.io';
const runBase = NOW - 12 * MIN;

function record(
  stepId: string,
  slug: string,
  partial: Partial<StepRunRecord>,
  order: number,
): StepRunRecord {
  return {
    stepId,
    slug,
    state: 'succeeded',
    detail: null,
    durationMs: 120,
    resolvedRequest: null,
    response: null,
    conditionResult: null,
    vars: null,
    outputs: null,
    finishedAt: runBase + order * 600,
    ...partial,
  };
}

export const LAUNCH_REPORT: RunReport = {
  ok: true,
  error: null,
  steps: [
    record(
      's-auth',
      'authenticate',
      {
        durationMs: 182,
        resolvedRequest: req('POST', `${STAGING}/oauth/token`, {
          body: {
            type: 'form',
            value: {
              fields: [
                kv('grant_type', 'client_credentials'),
                kv('client_id', 'neb_cli_2043'),
                kv('client_secret', '•••••'),
              ],
            },
          },
        }),
        response: res(200, 'OK', TOKEN_BODY, `${STAGING}/oauth/token`, 182),
      },
      0,
    ),
    record(
      's-token',
      'capture-token',
      { durationMs: 1, vars: [kv('token', 'eyJhbGciOiJSUzI1NiIsImtpZCI6ImdyZC0wNCJ9…')] },
      1,
    ),
    record(
      's-create',
      'create-mission',
      {
        durationMs: 240,
        resolvedRequest: req('POST', `${STAGING}/v1/missions`, {
          headers: [kv('Authorization', 'Bearer eyJhbGciOiJSUzI1NiIsImtpZCI6ImdyZC0wNCJ9…')],
          body: {
            type: 'json',
            value: { text: json({ name: 'Callisto Relay', vehicle: 'Aquila IX' }) },
          },
        }),
        response: res(201, 'Created', CREATE_BODY, `${STAGING}/v1/missions`, 240),
      },
      2,
    ),
    record('s-assert', 'mission-accepted', { durationMs: 0, conditionResult: true }, 3),
    record(
      's-poll',
      'poll-telemetry',
      {
        durationMs: 96,
        resolvedRequest: req('GET', `${STAGING}/v1/telemetry/msn_9c41e0/latest`),
        response: res(200, 'OK', TELEMETRY_BODY, `${STAGING}/v1/telemetry/msn_9c41e0/latest`, 96),
      },
      4,
    ),
    record('s-branch', 'go-for-burn', { durationMs: 0, conditionResult: true }, 5),
    record(
      's-burn',
      'confirm-burn',
      {
        durationMs: 133,
        resolvedRequest: req('POST', `${STAGING}/v1/missions/msn_9c41e0/burn`, {
          body: { type: 'json', value: { text: json({ stage: 2, duration_s: 184 }) } },
        }),
        response: res(202, 'Accepted', BURN_BODY, `${STAGING}/v1/missions/msn_9c41e0/burn`, 133),
      },
      6,
    ),
    record(
      's-abort',
      'abort-mission',
      { state: 'skipped', detail: 'condition was true', durationMs: null },
      7,
    ),
    record(
      's-notify',
      'notify-ground',
      {
        durationMs: 210,
        outputs: JSON.stringify({
          status: 200,
          body: JSON.parse(NOTIFY_BODY),
          durationMs: 118,
          channel: 'flight-ops',
        }),
      },
      8,
    ),
  ],
};

export const latestRun = (routineId: string): RunReport | null =>
  routineId === 'rt-launch' ? LAUNCH_REPORT : null;

// The step order a full launch-sequence run executes (for the live-run scene).
export const LAUNCH_PLAN = [
  's-auth',
  's-token',
  's-create',
  's-assert',
  's-poll',
  's-branch',
  's-burn',
  's-abort',
  's-notify',
];

// --- vault -----------------------------------------------------------------

export const VAULTS: VaultFile[] = [
  {
    path: VAULT_PATH,
    vault: {
      schemaVersion: 1,
      id: 'vault-nebula',
      name: 'Nebula',
      variants: [
        { id: 'dev', name: 'Development', isDefault: true },
        { id: 'staging', name: 'Staging', isDefault: false },
        { id: 'prod', name: 'Production', isDefault: false },
      ],
      keys: [
        {
          key: 'base_url',
          secret: false,
          cells: [
            { variant: 'dev', kind: { type: 'value', value: 'https://api.dev.nebulahq.io' } },
            {
              variant: 'staging',
              kind: { type: 'value', value: 'https://api.staging.nebulahq.io' },
            },
            { variant: 'prod', kind: { type: 'value', value: 'https://api.nebulahq.io' } },
          ],
        },
        {
          key: 'api_key',
          secret: true,
          cells: [
            { variant: 'dev', kind: { type: 'secret' } },
            { variant: 'staging', kind: { type: 'secret' } },
            { variant: 'prod', kind: { type: 'secret' } },
          ],
        },
        {
          key: 'client_id',
          secret: false,
          cells: [
            { variant: 'dev', kind: { type: 'value', value: 'neb_cli_2043' } },
            { variant: 'staging', kind: { type: 'inherit', from: 'dev' } },
            { variant: 'prod', kind: { type: 'value', value: 'neb_cli_9810' } },
          ],
        },
        {
          key: 'client_secret',
          secret: true,
          cells: [
            { variant: 'dev', kind: { type: 'secret' } },
            { variant: 'staging', kind: { type: 'secret' } },
            { variant: 'prod', kind: { type: 'secret' } },
          ],
        },
        {
          key: 'access_token',
          secret: true,
          cells: [
            { variant: 'dev', kind: { type: 'secret' } },
            { variant: 'staging', kind: { type: 'secret' } },
            { variant: 'prod', kind: { type: 'secret' } },
          ],
        },
        {
          key: 'mission_id',
          secret: false,
          cells: [
            { variant: 'dev', kind: { type: 'value', value: 'msn_7f3a2c' } },
            { variant: 'staging', kind: { type: 'inherit', from: 'dev' } },
            { variant: 'prod', kind: { type: 'inherit', from: 'dev' } },
          ],
        },
      ],
      oauth: {
        flow: 'clientCredentials',
        tokenUrl: 'https://auth.nebulahq.io/oauth/token',
        clientId: 'neb_cli_9810',
        scopes: ['missions.read', 'missions.write', 'telemetry.read'],
        tokenKey: 'access_token',
        clientSecretKey: 'client_secret',
        params: { audience: 'https://api.nebulahq.io' },
      },
    },
  },
];

export const vaultAt = (path: string): VaultFile['vault'] => {
  const v = VAULTS.find((x) => x.path === path);
  if (!v) throw { kind: 'io', message: `No demo vault at ${path}` };
  return v.vault;
};

const PREVIEWS: Record<string, ResolvedVar[]> = {
  dev: [
    { key: 'base_url', value: 'https://api.dev.nebulahq.io', secret: false },
    { key: 'api_key', value: null, secret: true },
    { key: 'client_id', value: 'neb_cli_2043', secret: false },
    { key: 'client_secret', value: null, secret: true },
    { key: 'access_token', value: null, secret: true },
    { key: 'mission_id', value: 'msn_7f3a2c', secret: false },
  ],
  staging: [
    { key: 'base_url', value: 'https://api.staging.nebulahq.io', secret: false },
    { key: 'api_key', value: null, secret: true },
    { key: 'client_id', value: 'neb_cli_2043', secret: false },
    { key: 'client_secret', value: null, secret: true },
    { key: 'access_token', value: null, secret: true },
    { key: 'mission_id', value: 'msn_7f3a2c', secret: false },
  ],
  prod: [
    { key: 'base_url', value: 'https://api.nebulahq.io', secret: false },
    { key: 'api_key', value: null, secret: true },
    { key: 'client_id', value: 'neb_cli_9810', secret: false },
    { key: 'client_secret', value: null, secret: true },
    { key: 'access_token', value: null, secret: true },
    { key: 'mission_id', value: 'msn_7f3a2c', secret: false },
  ],
};

export const envPreview = (variant: string): ResolvedVar[] => PREVIEWS[variant] ?? PREVIEWS.dev;

export const OAUTH_STATUS = { state: 'valid', expiresAt: NOW + 52 * MIN };

// --- app-level odds and ends -----------------------------------------------

export const APP_INFO: AppInfo = { name: 'Relay', version: '1.0.0-rc.2', tauriVersion: '2.6.2' };
export const UNDO_STATUS: UndoStatus = { undo: 'Edit Mission detail', redo: null };

export const MCP_SERVERS: McpServerConfig[] = [
  {
    id: 'mcp-github',
    name: 'github',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github'],
    env: [],
  },
  {
    id: 'mcp-linear',
    name: 'linear',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.linear.app/sse'],
    env: [],
  },
];
export const MCP_SERVE: McpServeConfig = { enabled: true, port: 4823 };

export const WEBHOOK_URL = 'https://smee.io/nebula-kX4qTzW9';

export const WEBHOOK_CAPTURES: WebhookCapture[] = [
  {
    id: 'wh-1',
    timestamp: NOW - 2 * MIN,
    headers: [
      kv('content-type', 'application/json'),
      kv('x-nebula-event', 'telemetry.frame'),
      kv('x-nebula-signature', 'sha256=9f2c41d8a06be3…'),
      kv('user-agent', 'nebula-hooks/2.1'),
    ],
    query: [],
    body: json({
      event: 'telemetry.frame',
      mission: 'msn_7f3a2c',
      frame: 88412,
      velocity_kms: 7.66,
      altitude_km: 408.2,
      status: 'nominal',
    }),
    contentType: 'application/json',
  },
  {
    id: 'wh-2',
    timestamp: NOW - 9 * MIN,
    headers: [
      kv('content-type', 'application/json'),
      kv('x-nebula-event', 'mission.stage_separation'),
      kv('x-nebula-signature', 'sha256=41ab90cc17f2e8…'),
    ],
    query: [],
    body: json({
      event: 'mission.stage_separation',
      mission: 'msn_7f3a2c',
      stage: 1,
      nominal: true,
    }),
    contentType: 'application/json',
  },
  {
    id: 'wh-3',
    timestamp: NOW - 31 * MIN,
    headers: [
      kv('content-type', 'application/json'),
      kv('x-nebula-event', 'crew.checkin'),
      kv('x-nebula-signature', 'sha256=77d0e2b95c11aa…'),
    ],
    query: [],
    body: json({ event: 'crew.checkin', crew: 'R. Okafor', status: 'nominal' }),
    contentType: 'application/json',
  },
];

export const NETWORK: NetworkSettingsView = {
  proxy: {
    url: 'http://proxy.ground.nebulahq.io:8080',
    noProxy: ['localhost', '*.internal.nebulahq.io'],
    username: 'nova',
    hasPassword: true,
  },
  clientCerts: [
    {
      id: 'cc-1',
      host: '*.nebulahq.io',
      path: '/Users/nova/certs/ground-station.pem',
      format: 'pem',
    },
  ],
  extraCaCerts: ['/Users/nova/certs/nebula-root-ca.pem'],
  dns: '9.9.9.9',
};

export const COOKIES: CookieInfo[] = [
  {
    domain: 'api.nebulahq.io',
    path: '/',
    name: 'nebula_session',
    value: 's%3A4f1cd0be29a7…',
    expires: null,
    secure: true,
    httpOnly: true,
  },
  {
    domain: '.nebulahq.io',
    path: '/',
    name: 'edge_region',
    value: 'eu-north-1',
    expires: NOW + 60 * 24 * MIN,
    secure: true,
    httpOnly: false,
  },
];
