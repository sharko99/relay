import { Channel } from '@tauri-apps/api/core';
import { create } from 'zustand';
import { flattenSteps } from '@/features/routines/ops';
import type { InputReply, RunProgress, RunPrompt, RunReport, StepRunRecord } from '@/ipc';
import { commands, unwrap } from '@/ipc';
import { useRoutines } from './routines';
import { activeEnv } from './vaults';
import { useWorkspace } from './workspace';

// Routine run state: live per-step pings animate the canvas while the run is
// in flight; the full report (resolved requests, responses, extracted vars)
// arrives with the command result and powers the Input/Output panes and
// real-data path suggestions.

type LiveState = 'running' | 'succeeded' | 'failed' | 'skipped';

interface RunStoreState {
  running: boolean;
  report: RunReport | null;
  error: string | null;
  live: Record<string, LiveState>;
  /**
   * Ordered ids of the steps the current (or last) run set out to execute —
   * powers the progress strip. Branch steps a condition ends up skipping stay
   * in the plan; they simply never receive a live state.
   */
  plan: string[];
  /** An interactive step (select/prompt) is paused, waiting for an answer. */
  pendingPrompt: RunPrompt | null;

  /** Run the open routine; `untilStep` runs from the start through that step. */
  run: (untilStep?: string) => Promise<void>;
  /** Run only the listed steps, seeded with the last run's cached data. */
  runSteps: (stepIds: string[]) => Promise<void>;
  /** Restore a routine's last persisted run (or clear, when it has none). */
  loadFor: (routineId: string) => Promise<void>;
  /** Answer the paused prompt; the run resumes with the value. */
  submitInput: (reply: InputReply) => void;
  /** Stop the run in flight (Esc / the Stop button); completed steps keep
   *  their records, the interrupted one is dropped mid-flight. */
  cancel: () => void;
  clear: () => void;
}

/** A cancelled/failed run leaves its in-flight step pinged as `running` —
 *  settle it to `skipped` so the canvas and strip don't pulse forever. */
function settleLive(live: Record<string, LiveState>): Record<string, LiveState> {
  return Object.fromEntries(
    Object.entries(live).map(([id, s]) => [id, s === 'running' ? 'skipped' : s]),
  );
}

export const useRun = create<RunStoreState>((set, get) => ({
  running: false,
  report: null,
  error: null,
  live: {},
  plan: [],
  pendingPrompt: null,

  run: async (untilStep) => {
    if (get().running) return;
    const root = useWorkspace.getState().root;
    const routines = useRoutines.getState();
    const routine = routines.openRoutine;
    if (!root || !routine) return;

    await routines.save(); // the run should match what's on disk
    // Frozen steps serve their last response instead of sending — seed the run
    // with the previous report's records before it's cleared.
    const seed = get().report?.steps ?? [];
    // Until-step runs plan the document-order prefix through that step.
    const flat = flattenSteps(routine.steps).map((s) => s.id);
    const stop = untilStep ? flat.indexOf(untilStep) : -1;
    set({
      running: true,
      live: {},
      report: null,
      error: null,
      pendingPrompt: null,
      plan: stop >= 0 ? flat.slice(0, stop + 1) : flat,
    });

    const progress = new Channel<RunProgress>();
    progress.onmessage = (p) =>
      set((s) => ({ live: { ...s.live, [p.stepId]: p.state as LiveState } }));
    const prompt = new Channel<RunPrompt>();
    prompt.onmessage = (p) => set({ pendingPrompt: p });

    try {
      const report = unwrap(
        await commands.runRoutine(
          root,
          routine,
          untilStep ?? null,
          seed,
          activeEnv(),
          progress,
          prompt,
        ),
      );
      set({ report, error: report.error ?? null });
      // Persist the run so reopening the routine restores its responses/timing.
      void commands.saveRoutineRun(root, routine.id, report);
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      set((s) => ({ running: false, pendingPrompt: null, live: settleLive(s.live) }));
    }
  },

  runSteps: async (stepIds) => {
    if (get().running || stepIds.length === 0) return;
    const root = useWorkspace.getState().root;
    const routines = useRoutines.getState();
    const routine = routines.openRoutine;
    if (!root || !routine) return;

    await routines.save();
    // Keep the report — its records seed the run and survive as cache for
    // every step that isn't re-run.
    const seed = get().report?.steps ?? [];
    const wanted = new Set(stepIds);
    const plan = flattenSteps(routine.steps)
      .map((s) => s.id)
      .filter((id) => wanted.has(id));
    // Planned steps restart from a clean slate; everything else keeps the
    // live state (and cached record) of the previous run.
    set((s) => {
      const live = { ...s.live };
      for (const id of plan) delete live[id];
      return { running: true, error: null, pendingPrompt: null, plan, live };
    });

    const progress = new Channel<RunProgress>();
    progress.onmessage = (p) =>
      set((s) => ({ live: { ...s.live, [p.stepId]: p.state as LiveState } }));
    const prompt = new Channel<RunPrompt>();
    prompt.onmessage = (p) => set({ pendingPrompt: p });

    try {
      const partial = unwrap(
        await commands.runRoutineSteps(root, routine, stepIds, seed, activeEnv(), progress, prompt),
      );
      // Merge: re-run steps get fresh records, everything else keeps its cache.
      const executed = new Set(partial.steps.map((r) => r.stepId));
      const merged: RunReport = {
        ok: partial.ok,
        error: partial.error,
        steps: [
          ...(get().report?.steps ?? []).filter((r) => !executed.has(r.stepId)),
          ...partial.steps,
        ],
      };
      set({ report: merged, error: partial.error ?? null });
      void commands.saveRoutineRun(root, routine.id, merged);
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      set((s) => ({ running: false, pendingPrompt: null, live: settleLive(s.live) }));
    }
  },

  loadFor: async (routineId) => {
    // A run in flight owns the store; don't stomp it with a restore.
    if (get().running) return;
    const root = useWorkspace.getState().root;
    // Clear first so the newly-opened canvas never flashes the prior routine's
    // run while the restore is in flight.
    set({ report: null, live: {}, plan: [], error: null });
    if (!root) return;
    try {
      const report = unwrap(await commands.latestRoutineRun(root, routineId));
      // Bail if the user switched routines (or started a run) mid-fetch.
      if (get().running || useRoutines.getState().openRoutine?.id !== routineId) return;
      set({ report: report ?? null });
    } catch {
      // No persisted run (or unreadable) — leave the canvas cleared.
    }
  },

  submitInput: (reply) => {
    if (!get().pendingPrompt) return;
    // Clear optimistically; the runner resumes and may raise the next prompt.
    set({ pendingPrompt: null });
    void commands.submitRunInput(reply);
  },

  cancel: () => {
    if (!get().running) return;
    // Dropping the prompt here settles the paused step; the run resolves as
    // cancelled and its in-flight step is left mid-flight.
    set({ pendingPrompt: null });
    void commands.cancelRun();
  },

  clear: () => set({ report: null, live: {}, error: null, plan: [], pendingPrompt: null }),
}));

export function recordFor(report: RunReport | null, stepId: string): StepRunRecord | null {
  return report?.steps.find((s) => s.stepId === stepId) ?? null;
}
