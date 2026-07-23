import type { en } from './en';

/**
 * The dictionary shape, derived from the English source of truth: every
 * literal widens to `string` and every template keeps its parameter list but
 * returns plain `string` (inference would otherwise pin literal return
 * types). The French dictionary is annotated with this type per area module,
 * which makes a missing, extra, or mis-typed key anywhere a compile error —
 * parity is enforced by `tsc`, the same way the reference grammar is
 * mirror-tested.
 */
type Widen<T> = T extends (...args: infer A) => string
  ? (...args: A) => string
  : T extends string
    ? string
    : { [K in keyof T]: Widen<T[K]> };

export type Messages = Widen<typeof en>;

export type Locale = 'en' | 'fr' | 'de';
