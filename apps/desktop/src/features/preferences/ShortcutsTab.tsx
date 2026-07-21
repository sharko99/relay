import { useI18n } from '@/i18n';
import { Section, TabBody } from './settingsChrome';

// A reference of the app-level shortcuts (the same ones the command palette
// teaches). Grouped for scanning; not user-editable yet.

export function ShortcutsTab() {
  const t = useI18n((s) => s.t);
  const s = t.preferences.shortcuts;
  const groups: { name: string; items: [string, string][] }[] = [
    {
      name: s.groupGeneral,
      items: [
        [s.commandPalette, '⌘K'],
        [s.settings, '⌘,'],
        [s.newRequest, '⌘N'],
        [s.sendRequest, '⌘↵'],
        [s.stopRequest, '⌘.'],
        [s.reloadFromDisk, '⌘R'],
        [s.undoRedo, '⌘Z / ⇧⌘Z'],
      ],
    },
    {
      name: s.groupSelection,
      items: [
        [t.common.duplicate, '⌘D'],
        [t.common.delete, '⌘⌫'],
        [s.copyPaste, '⌘C / ⌘V'],
        [s.selectResponseBody, '⌘A'],
      ],
    },
    {
      name: s.groupRoutines,
      items: [
        [s.findReplace, '⌘F'],
        [s.cancelRun, 'Esc'],
      ],
    },
  ];

  return (
    <TabBody>
      {groups.map((group) => (
        <Section key={group.name} title={group.name}>
          <div className="divide-y divide-border/60">
            {group.items.map(([label, keys]) => (
              <div key={label} className="flex items-center justify-between py-1.5">
                <span className="text-xs text-fg">{label}</span>
                <span className="flex gap-1">
                  {keys.split(' / ').map((combo) => (
                    <kbd
                      key={combo}
                      className="rounded-[5px] border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-muted"
                    >
                      {combo}
                    </kbd>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </Section>
      ))}
    </TabBody>
  );
}
