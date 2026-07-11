import { describe, expect, it } from 'vitest';
import type { Step } from '@/ipc';
import { moveStep, seqOfStep } from '../ops';

const delay = (id: string): Step => ({ kind: 'delay', id, name: id, ms: 1 });
const cond = (id: string, thenBranch: Step[] = [], elseBranch: Step[] = []): Step => ({
  kind: 'condition',
  id,
  name: id,
  condition: { combinator: 'and', rules: [] },
  thenBranch,
  elseBranch,
});
const ids = (steps: Step[]) => steps.map((s) => s.id);

describe('moveStep', () => {
  it('reorders within the root sequence (to the end)', () => {
    const steps = [delay('a'), delay('b'), delay('c')];
    expect(ids(moveStep(steps, 'a', { path: [] }, 3))).toEqual(['b', 'c', 'a']);
  });

  it('reorders earlier without an off-by-one', () => {
    const steps = [delay('a'), delay('b'), delay('c')];
    expect(ids(moveStep(steps, 'c', { path: [] }, 0))).toEqual(['c', 'a', 'b']);
  });

  it('a same-position drop yields an equivalent tree', () => {
    const steps = [delay('a'), delay('b'), delay('c')];
    expect(ids(moveStep(steps, 'b', { path: [] }, 2))).toEqual(['a', 'b', 'c']);
  });

  it('moves a step into a condition branch', () => {
    const steps = [delay('a'), cond('c'), delay('b')];
    const seq = { path: [{ conditionId: 'c', branch: 'then' as const }] };
    const moved = moveStep(steps, 'a', seq, 0);
    expect(ids(moved)).toEqual(['c', 'b']); // 'a' left the root
    expect(seqOfStep(moved, 'a')?.seq.path[0]).toMatchObject({
      conditionId: 'c',
      branch: 'then',
    });
  });

  it('refuses to drop a condition into its own branch (unchanged)', () => {
    const steps = [cond('c', [delay('x')])];
    const seq = { path: [{ conditionId: 'c', branch: 'then' as const }] };
    expect(moveStep(steps, 'c', seq, 0)).toBe(steps);
  });

  it('no-ops on an unknown id', () => {
    const steps = [delay('a')];
    expect(moveStep(steps, 'zzz', { path: [] }, 0)).toBe(steps);
  });
});
