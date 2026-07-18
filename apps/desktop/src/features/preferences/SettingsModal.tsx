import type { ComponentType } from 'react';
import { useEffect, useState } from 'react';
import { cn } from '@/design-system/cn';
import {
  GearIcon,
  GlobeIcon,
  KeyboardIcon,
  QuestionCircleIcon,
  XIcon,
} from '@/design-system/icons';
import { OverlayModal } from '@/design-system/OverlayModal';
import { commands } from '@/ipc';
import { type SettingsTab, useUI } from '@/stores/ui';
import { GeneralTab } from './GeneralTab';
import { HelpTab } from './HelpTab';
import { NetworkTab } from './NetworkTab';
import { ShortcutsTab } from './ShortcutsTab';

const TABS: { id: SettingsTab; label: string; Icon: ComponentType<{ className?: string }> }[] = [
  { id: 'general', label: 'General', Icon: GearIcon },
  { id: 'network', label: 'Network', Icon: GlobeIcon },
  { id: 'shortcuts', label: 'Shortcuts', Icon: KeyboardIcon },
  { id: 'help', label: 'Help', Icon: QuestionCircleIcon },
];

export function SettingsModal() {
  const tab = useUI((s) => s.settingsTab);
  const openSettings = useUI((s) => s.openSettings);
  const closeSettings = useUI((s) => s.closeSettings);
  const [version, setVersion] = useState('');

  useEffect(() => {
    void commands.appInfo().then((info) => setVersion(info.version));
  }, []);

  if (!tab) return null;
  const active = TABS.find((t) => t.id === tab) ?? TABS[0];

  return (
    <OverlayModal
      onClose={closeSettings}
      backdrop="dim"
      panelClassName="flex h-full max-h-[600px] w-full max-w-3xl overflow-hidden rounded-card border border-border bg-surface shadow-pop"
    >
      {/* Tab rail */}
      <div className="flex w-48 shrink-0 flex-col border-r border-border bg-surface-2">
        <div className="px-3 pb-2 pt-3">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-subtle">
            Settings
          </span>
        </div>
        <nav className="flex-1 space-y-0.5 px-1.5">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => openSettings(t.id)}
              className={cn(
                'flex w-full items-center gap-2.5 rounded-control px-2 py-1.5 text-left text-[13px]',
                t.id === tab ? 'bg-surface text-fg shadow-pane' : 'text-muted hover:text-fg',
              )}
            >
              <t.Icon className="size-4 shrink-0" />
              {t.label}
            </button>
          ))}
        </nav>
        <div className="px-3 py-2.5 text-[11px] text-subtle">Relay{version && ` ${version}`}</div>
      </div>

      {/* Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center border-b border-border px-5 py-3">
          <span className="text-sm font-semibold text-fg">{active.label}</span>
          <button
            type="button"
            onClick={closeSettings}
            className="ml-auto flex size-7 items-center justify-center rounded-control text-muted hover:bg-surface-2 hover:text-fg"
          >
            <XIcon className="size-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {tab === 'general' && <GeneralTab />}
          {tab === 'network' && <NetworkTab />}
          {tab === 'shortcuts' && <ShortcutsTab />}
          {tab === 'help' && <HelpTab />}
        </div>
      </div>
    </OverlayModal>
  );
}
