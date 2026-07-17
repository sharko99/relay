import type { BundleIR } from '../ir';

// The per-language emitter interface. `typescript` ships first (emitting
// both TS and JS flavors); other languages implement the same contract.

export interface BundleFile {
  /** Path inside the bundle folder, always with forward slashes. */
  relPath: string;
  contents: string;
}

export interface EmitOptions {
  flavor: 'ts' | 'js';
  /** Hand-rolled .env loader instead of the dotenv dependency. */
  zeroDeps: boolean;
  /** Emit the runnable project shell (package.json, main, …) around src/. */
  standalone: boolean;
}

export interface Emitter {
  id: string;
  emit(ir: BundleIR, opts: EmitOptions): BundleFile[];
}
