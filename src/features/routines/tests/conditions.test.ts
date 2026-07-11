import { describe, expect, it } from 'vitest';
import type { RunReport, StepRunRecord } from '@/ipc';
import { runSuggestions } from '../conditions';

function record(partial: Partial<StepRunRecord>): StepRunRecord {
  return {
    stepId: 's1',
    slug: 'step',
    state: 'succeeded',
    detail: null,
    durationMs: null,
    resolvedRequest: null,
    response: null,
    conditionResult: null,
    vars: null,
    outputs: null,
    finishedAt: null,
    ...partial,
  };
}

function report(steps: StepRunRecord[]): RunReport {
  return { ok: true, error: null, steps };
}

describe('runSuggestions', () => {
  it('mines paths into object-valued extract vars', () => {
    const out = runSuggestions(
      report([
        record({
          vars: [
            {
              name: 'contact',
              value: '{"givenName":"Ada","address":{"city":"London"}}',
              enabled: true,
            },
          ],
        }),
      ]),
    );
    expect(out).toContain('contact');
    expect(out).toContain('contact.givenName');
    expect(out).toContain('contact.address.city');
  });

  it('keeps plain-string vars as bare names', () => {
    const out = runSuggestions(
      report([record({ vars: [{ name: 'token', value: 'tok-42', enabled: true }] })]),
    );
    expect(out).toEqual(['token']);
  });

  it('walks arrays through index 0, including keys with colons', () => {
    const out = runSuggestions(
      report([
        record({
          vars: [{ name: 'page', value: '{"hydra:member":[{"id":7}]}', enabled: true }],
        }),
      ]),
    );
    expect(out).toContain('page.hydra:member.0.id');
  });

  it('ignores non-succeeded records', () => {
    const out = runSuggestions(
      report([
        record({ state: 'failed', vars: [{ name: 'contact', value: '{}', enabled: true }] }),
      ]),
    );
    expect(out).toEqual([]);
  });
});
