import type {
  HttpRequest,
  HttpResponse,
  KeyValue,
  RequestNode,
  Routine,
  RunReport,
  Step,
  StepRunRecord,
} from '@/ipc';
import type { RequestSource, RoutineSource, VaultKeyMeta } from '../analyze';

// Builders shared by the export-code test suites.

export function request(partial: Partial<HttpRequest> = {}): HttpRequest {
  return {
    method: 'GET',
    url: 'https://api.test',
    headers: [],
    query: [],
    body: { type: 'none' },
    options: { timeoutMs: 30000, followRedirects: true, maxRedirects: 10, verifyTls: true },
    ...partial,
  };
}

export function requestStep(
  id: string,
  name: string,
  req: Partial<HttpRequest> = {},
): Extract<Step, { kind: 'request' }> {
  return { kind: 'request', id, name, request: request(req), sourceId: null, frozen: false };
}

export function routine(partial: Partial<Routine> = {}): Routine {
  return {
    schemaVersion: 1,
    id: 'routine-1',
    name: 'Checkout Flow',
    steps: [],
    vaultPath: null,
    variant: null,
    ...partial,
  };
}

export function response(bodyJson: unknown, headers: KeyValue[] = []): HttpResponse {
  return {
    status: 200,
    statusText: 'OK',
    httpVersion: 'HTTP/1.1',
    headers,
    body: { text: { text: JSON.stringify(bodyJson) } },
    sizeBytes: 0,
    truncated: false,
    finalUrl: 'https://api.test',
    redirected: false,
    timing: { dnsMs: null, tcpMs: null, tlsMs: null, ttfbMs: 1, downloadMs: 1, totalMs: 2 },
  };
}

export function record(
  stepId: string,
  slug: string,
  partial: Partial<StepRunRecord> = {},
): StepRunRecord {
  return {
    stepId,
    slug,
    state: 'succeeded',
    detail: null,
    durationMs: 12,
    resolvedRequest: null,
    response: null,
    conditionResult: null,
    vars: null,
    outputs: null,
    finishedAt: 1,
    ...partial,
  };
}

export function report(...steps: StepRunRecord[]): RunReport {
  return { ok: true, error: null, steps };
}

export function routineSource(
  main: Routine,
  extra: {
    children?: Routine[];
    reports?: Map<string, RunReport | null>;
    requests?: RequestNode[];
    vaultKeys?: VaultKeyMeta[];
  } = {},
): RoutineSource {
  return {
    kind: 'routine',
    routine: main,
    childrenById: new Map((extra.children ?? []).map((r) => [r.id, r])),
    reportsById: extra.reports ?? new Map(),
    requestsById: new Map((extra.requests ?? []).map((n) => [n.id, n])),
    vaultKeys: extra.vaultKeys ?? [],
  };
}

export function requestSource(
  name: string,
  req: Partial<HttpRequest> = {},
  extra: { samples?: HttpResponse[]; vaultKeys?: VaultKeyMeta[] } = {},
): RequestSource {
  return {
    kind: 'request',
    node: { schemaVersion: 1, id: 'req-1', name, request: request(req) },
    samples: extra.samples ?? [],
    vaultKeys: extra.vaultKeys ?? [],
  };
}

export const key = (key: string, secret = false, hasDefault = !secret): VaultKeyMeta => ({
  key,
  secret,
  hasDefault,
});
