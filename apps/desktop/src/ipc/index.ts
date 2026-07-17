/**
 * Frontend-facing IPC surface. Re-exports the generated, type-safe `commands`
 * and domain types, plus a small `unwrap` helper that turns the tagged
 * `Result` into a value-or-throw for use inside try/catch and async handlers.
 */

import type { AppError, Result } from './bindings';
import { commands, events } from './bindings';

export type * from './bindings';
export { commands, events };

export class RelayError extends Error {
  /** The Rust `AppError` discriminant — branch on this, not the message. */
  readonly kind: AppError['kind'];

  constructor(error: AppError) {
    super(error.message);
    this.name = 'RelayError';
    this.kind = error.kind;
  }
}

/** Narrow a command `Result` to its data, throwing a typed `RelayError`. */
export function unwrap<T>(result: Result<T, AppError>): T {
  if (result.status === 'ok') return result.data;
  throw new RelayError(result.error);
}
