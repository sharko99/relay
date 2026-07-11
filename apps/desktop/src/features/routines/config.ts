import type { RoutineConfig } from '@/ipc';

// Serde fills defaults on the Rust side, so every generated field is optional
// in TS; the UI works against this normalized shape.

export type FullRoutineConfig = Required<RoutineConfig>;

export function normalizeConfig(config?: RoutineConfig): FullRoutineConfig {
  return {
    defaultDelayMs: config?.defaultDelayMs ?? 10,
    continueOnError: config?.continueOnError ?? false,
    retryAttempts: config?.retryAttempts ?? 0,
    retryBackoffMs: config?.retryBackoffMs ?? 500,
    inputs: config?.inputs ?? [],
    defaultHeaders: config?.defaultHeaders ?? [],
    maxDurationMs: config?.maxDurationMs ?? 0,
  };
}

/** `inputs.<name>` reference paths declared by a routine's config. */
export function inputSuggestions(config?: RoutineConfig): string[] {
  return (config?.inputs ?? [])
    .filter((i) => i.name.trim() !== '')
    .map((i) => `inputs.${i.name.trim()}`);
}
