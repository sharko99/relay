import {
  BracketsCurlyIcon,
  ClockIcon,
  FlowArrowIcon,
  GitBranchIcon,
  GlobeIcon,
  KeyboardIcon,
  ListChecksIcon,
  ShieldCheckIcon,
} from '@/design-system/icons';
import type { Step } from '@/ipc';

/** Display metadata per step kind — shared by the canvas and find/replace.
 *  Display names live in the dictionary (`routines.steps`), read via
 *  `useI18n((s) => s.t)` in components. */
export const KIND_META: Record<Step['kind'], { color: string }> = {
  request: { color: 'var(--accent)' },
  subroutine: { color: 'var(--method-patch)' },
  extract: { color: 'var(--method-get)' },
  delay: { color: 'var(--method-post)' },
  select: { color: 'var(--method-put)' },
  prompt: { color: 'var(--method-delete)' },
  condition: { color: 'var(--method-patch)' },
  assert: { color: 'var(--status-success)' },
};

export function KindIcon({ kind }: { kind: Step['kind'] }) {
  const Icon = {
    request: GlobeIcon,
    subroutine: FlowArrowIcon,
    extract: BracketsCurlyIcon,
    delay: ClockIcon,
    select: ListChecksIcon,
    prompt: KeyboardIcon,
    condition: GitBranchIcon,
    assert: ShieldCheckIcon,
  }[kind];
  return <Icon size={13} aria-hidden />;
}

/** Kind color at chip-background strength, theme-aware. */
export function kindTint(color: string): string {
  return `color-mix(in srgb, ${color} 14%, transparent)`;
}
