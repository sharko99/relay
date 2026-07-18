import { useEffect, useState } from 'react';
import { cn } from '@/design-system/cn';
import type { AppInfo } from '@/ipc';
import { commands } from '@/ipc';
import { useUI } from '@/stores/ui';
import { Field, Section, TabBody } from './settingsChrome';

const THEMES = ['light', 'dark'] as const;

export function GeneralTab() {
  const theme = useUI((s) => s.theme);
  const toggleTheme = useUI((s) => s.toggleTheme);
  const [info, setInfo] = useState<AppInfo | null>(null);

  useEffect(() => {
    void commands.appInfo().then(setInfo);
  }, []);

  return (
    <TabBody>
      <Section title="Appearance">
        <Field label="Theme">
          <div className="flex rounded-control border border-border p-0.5">
            {THEMES.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => {
                  if (theme !== t) toggleTheme();
                }}
                className={cn(
                  'rounded-[5px] px-3 py-1 text-xs capitalize transition-colors',
                  theme === t ? 'bg-surface-2 text-fg' : 'text-muted hover:text-fg',
                )}
              >
                {t}
              </button>
            ))}
          </div>
        </Field>
      </Section>

      <Section title="About">
        {info && (
          <dl className="space-y-1.5 text-xs">
            <Row label="Version" value={info.version} />
            <Row label="Tauri" value={info.tauriVersion} />
          </dl>
        )}
        <p className="text-[11px] text-subtle">Your workspace is plain YAML on disk.</p>
      </Section>
    </TabBody>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center gap-3">
      <dt className="w-24 shrink-0 text-muted">{label}</dt>
      <dd className="font-mono text-fg">{value}</dd>
    </div>
  );
}
