import { create } from 'zustand';
import { urlComplete } from '@/features/requests/autoName';
import { tr } from '@/i18n';
import type { Step } from '@/ipc';
import { commands, unwrap } from '@/ipc';
import { useRoutines } from '@/stores/routines';
import { useUI } from '@/stores/ui';
import { condOf, ruleText } from './conditions';
import { flattenSteps, renameStep } from './ops';

// Auto-naming for routine steps, mirroring the request-sidebar behavior:
// while a step still wears its default kind name and its content settles into
// something meaningful, it names itself. Request and condition steps ask the
// on-device model (pulsating verb on the node card meanwhile); extract steps
// derive `Capture <var>` deterministically; wait steps keep their name — the
// card footer already says everything.

const DEFAULT_NAMES: Record<Step['kind'], string> = {
  request: 'Request',
  subroutine: 'Routine',
  extract: 'Extract',
  delay: 'Wait',
  select: 'Select',
  prompt: 'Ask',
  condition: 'If',
  assert: 'Assert',
};

interface NodeNamingState {
  /** Id of the step being named by the model, if a run is in flight. */
  stepId: string | null;
  verb: string;
}

export const useNodeNaming = create<NodeNamingState>(() => ({ stepId: null, verb: '' }));

/** A working verb at random, in the active language. */
function pickNamingVerb(): string {
  const verbs = tr().routines.canvas.namingVerbs;
  return verbs[Math.floor(Math.random() * verbs.length)];
}

/** One shot per (step, content): a failed suggestion stays quiet. */
const attempted = new Set<string>();

/** Non-default step names, passed to the model for stylistic consistency. */
function existingStepNames(steps: Step[]): string[] {
  return flattenSteps(steps)
    .filter((s) => s.name !== DEFAULT_NAMES[s.kind])
    .map((s) => s.name);
}

function captureName(step: Extract<Step, { kind: 'extract' }>): string | null {
  const vars = step.captures.map((c) => c.var.trim()).filter(Boolean);
  if (!vars.length) return null;
  return vars.length === 1 ? `Capture ${vars[0]}` : `Capture ${vars[0]} +${vars.length - 1}`;
}

/** Debounced entry point: called after the open routine's steps settle. */
export function maybeAutoNameSteps() {
  const rs = useRoutines.getState();
  const routine = rs.openRoutine;
  if (!routine || useNodeNaming.getState().stepId !== null) return;
  const aiAvailable = useUI.getState().aiAvailable;

  for (const step of flattenSteps(routine.steps)) {
    // Extract names are derived, so they track the captures while the name
    // still looks derived (default or a previous `Capture …`).
    if (step.kind === 'extract') {
      const derived = step.name === DEFAULT_NAMES.extract || /^Capture( |$)/.test(step.name);
      const name = captureName(step);
      if (derived && name && name !== step.name) {
        rs.setSteps(renameStep(useRoutines.getState().openRoutine?.steps ?? [], step.id, name));
      }
      continue;
    }

    if (!aiAvailable || step.name !== DEFAULT_NAMES[step.kind]) continue;

    // Reference steps mirror their source's name — never rename them.
    if (step.kind === 'request' && !step.sourceId && urlComplete(step.request.url)) {
      const context = `${step.request.method} ${step.request.url}`;
      void nameWithModel(step.id, 'request', context);
      return; // one model run at a time
    }

    if (step.kind === 'condition') {
      const cond = condOf(step);
      const rules = cond.rules.filter((r) => r.left.trim());
      if (!rules.length) continue;
      const context = rules.map(ruleText).join(` ${cond.combinator} `);
      void nameWithModel(step.id, 'condition', context);
      return;
    }
  }
}

async function nameWithModel(stepId: string, kind: 'request' | 'condition', context: string) {
  const key = `${stepId}::${context}`;
  if (attempted.has(key)) return;
  attempted.add(key);

  useNodeNaming.setState({ stepId, verb: pickNamingVerb() });
  try {
    const existing = existingStepNames(useRoutines.getState().openRoutine?.steps ?? []);
    const name = unwrap(await commands.aiSuggestName(kind, context, existing));
    const now = useRoutines.getState();
    const current = flattenSteps(now.openRoutine?.steps ?? []).find((s) => s.id === stepId);
    // Commit only if the step still wears its default name (no edit raced us).
    if (name && current && current.name === DEFAULT_NAMES[current.kind]) {
      now.setSteps(renameStep(now.openRoutine?.steps ?? [], stepId, name));
    }
  } catch {
    // Model unavailable or failed — the name simply stays as it was.
  } finally {
    useNodeNaming.setState({ stepId: null });
    maybeAutoNameSteps(); // other settled steps may be waiting their turn
  }
}
