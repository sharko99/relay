import { flattenSteps, updateStep } from '@/features/routines/ops';
import { walkRequestText } from '@/features/routines/search';
import type { HttpRequest } from '@/ipc';
import { useRoutines } from '@/stores/routines';
import { useToast } from '@/stores/toast';
import { activeVaultLiterals } from '@/stores/vaults';

// After a curl import, values that already live in the vault can be swapped
// for their `{{reference}}`. Offered as a quiet toast — never applied
// automatically. Only non-secret literals can match: secret values never
// reach the frontend (hard rule), so a secret can't be recognized here.

/** Ignore very short literals — "1" or "eu" would riddle a URL with refs. */
const MIN_LITERAL_LENGTH = 4;

/** Swap every occurrence of the given vault values for their reference.
 *  Matches are found against the original text in one non-overlapping pass,
 *  longest value first — a shorter literal can never match inside a longer
 *  one, nor inside an already-inserted `{{reference}}`. */
export function vaultifyRequest(
  request: HttpRequest,
  literals: { key: string; value: string }[],
): { request: HttpRequest; replaced: number } {
  const pool = literals
    .filter((l) => l.value.length >= MIN_LITERAL_LENGTH)
    .sort((a, b) => b.value.length - a.value.length);
  let replaced = 0;
  const { request: next } = walkRequestText(request, (field) => {
    const r = vaultifyText(field.text, pool);
    replaced += r.count;
    return r.count ? r.text : null;
  });
  return { request: next, replaced };
}

function vaultifyText(
  text: string,
  pool: { key: string; value: string }[],
): { text: string; count: number } {
  const taken: { start: number; end: number; key: string }[] = [];
  const overlaps = (start: number, end: number) =>
    taken.some((t) => start < t.end && end > t.start);
  for (const { key, value } of pool) {
    let i = text.indexOf(value);
    while (i !== -1) {
      if (!overlaps(i, i + value.length)) taken.push({ start: i, end: i + value.length, key });
      i = text.indexOf(value, i + value.length);
    }
  }
  if (!taken.length) return { text, count: 0 };
  taken.sort((a, b) => a.start - b.start);
  let out = '';
  let cursor = 0;
  for (const t of taken) {
    out += `${text.slice(cursor, t.start)}{{${t.key}}}`;
    cursor = t.end;
  }
  return { text: out + text.slice(cursor), count: taken.length };
}

interface VaultifyTarget {
  /** Current content of the pasted-into request, or null if it's gone. */
  read: () => HttpRequest | null;
  write: (request: HttpRequest) => void;
}

/**
 * Offer to vaultify a just-imported request via toast. The target's
 * read/write run at click time against current state, so edits made while
 * the toast sits (or a request switch) can't be clobbered.
 */
export function offerVaultRefs(imported: HttpRequest, target: VaultifyTarget) {
  const probe = vaultifyRequest(imported, activeVaultLiterals());
  if (probe.replaced === 0) return;
  const n = probe.replaced;
  useToast.getState().show({
    message: `${n} value${n === 1 ? '' : 's'} match the vault`,
    actionLabel: n === 1 ? 'Use reference' : 'Use references',
    action: () => {
      const current = target.read();
      if (!current) return;
      const r = vaultifyRequest(current, activeVaultLiterals());
      if (r.replaced) target.write(r.request);
    },
  });
}

/** Target for a routine step's request (snapshot steps only — a linked
 *  step's content belongs to its sidebar file). */
export function stepRequestTarget(stepId: string): VaultifyTarget {
  return {
    read: () => {
      const steps = useRoutines.getState().openRoutine?.steps ?? [];
      const step = flattenSteps(steps).find((s) => s.id === stepId);
      return step?.kind === 'request' && !step.sourceId ? step.request : null;
    },
    write: (request) => {
      const rs = useRoutines.getState();
      if (!rs.openRoutine) return;
      rs.setSteps(updateStep(rs.openRoutine.steps, stepId, { request }));
    },
  };
}
