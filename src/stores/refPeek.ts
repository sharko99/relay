import type { RefPeekResult } from '@/design-system/RefPeek';
import { peekRef } from '@/features/routines/peekRef';
import { useRoutines } from './routines';
import { useRun } from './run';
import { peekVaultKey } from './vaults';

/**
 * Peek a `{{reference}}` against the app's current context: the open
 * routine's last run (report + extracted vars), its input defaults, and the
 * active vault. Outside a routine only vault keys resolve — exactly what the
 * engine would see.
 */
export function peekActiveRef(path: string): RefPeekResult {
  const routine = useRoutines.getState().openRoutine;
  return peekRef(path, {
    report: useRun.getState().report,
    steps: routine?.steps ?? [],
    config: routine?.config,
    vault: (name) => {
      const hit = peekVaultKey(name);
      if (!hit) return null;
      return hit.kind === 'secret' ? 'secret' : { value: hit.value, variant: hit.variant };
    },
  });
}
