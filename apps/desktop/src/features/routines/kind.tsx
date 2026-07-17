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

/** Display metadata per step kind — shared by the canvas and find/replace. */
export const KIND_META: Record<Step['kind'], { label: string; color: string }> = {
  request: { label: 'Request', color: 'var(--accent)' },
  subroutine: { label: 'Routine', color: 'var(--method-patch)' },
  extract: { label: 'Extract', color: 'var(--method-get)' },
  delay: { label: 'Wait', color: 'var(--method-post)' },
  select: { label: 'Select', color: 'var(--method-put)' },
  prompt: { label: 'Ask', color: 'var(--method-delete)' },
  condition: { label: 'If', color: 'var(--method-patch)' },
  assert: { label: 'Assert', color: 'var(--status-success)' },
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
