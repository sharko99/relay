import { Section, TabBody } from './settingsChrome';

// A reference of the app-level shortcuts (the same ones the command palette
// teaches). Grouped for scanning; not user-editable yet.
const GROUPS: { name: string; items: [string, string][] }[] = [
  {
    name: 'General',
    items: [
      ['Command palette', '⌘K'],
      ['Settings', '⌘,'],
      ['New request', '⌘N'],
      ['Send request', '⌘↵'],
      ['Stop request', '⌘.'],
      ['Reload from disk', '⌘R'],
      ['Undo / Redo', '⌘Z / ⇧⌘Z'],
    ],
  },
  {
    name: 'Selection',
    items: [
      ['Duplicate', '⌘D'],
      ['Delete', '⌘⌫'],
      ['Copy / Paste', '⌘C / ⌘V'],
      ['Select response body', '⌘A'],
    ],
  },
  {
    name: 'Routines',
    items: [
      ['Find & replace', '⌘F'],
      ['Cancel run', 'Esc'],
    ],
  },
];

export function ShortcutsTab() {
  return (
    <TabBody>
      {GROUPS.map((group) => (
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
