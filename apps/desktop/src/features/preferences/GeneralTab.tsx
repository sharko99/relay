import { useEffect, useState } from 'react';
import { cn } from '@/design-system/cn';
import { LOCALES, useI18n } from '@/i18n';
import type { AppInfo } from '@/ipc';
import { commands } from '@/ipc';
import { useUI } from '@/stores/ui';
import { Field, Section, TabBody } from './settingsChrome';

const THEMES = ['light', 'dark'] as const;

export function GeneralTab() {
  const t = useI18n((s) => s.t);
  const locale = useI18n((s) => s.locale);
  const setLocale = useI18n((s) => s.setLocale);
  const theme = useUI((s) => s.theme);
  const toggleTheme = useUI((s) => s.toggleTheme);
  const [info, setInfo] = useState<AppInfo | null>(null);

  useEffect(() => {
    void commands.appInfo().then(setInfo);
  }, []);

  const themeLabel = {
    light: t.preferences.general.themeLight,
    dark: t.preferences.general.themeDark,
  };

  return (
    <TabBody>
      <Section title={t.preferences.general.appearance}>
        <Field label={t.preferences.general.theme}>
          <div className="flex rounded-control border border-border p-0.5">
            {THEMES.map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => {
                  if (theme !== option) toggleTheme();
                }}
                className={cn(
                  'rounded-[5px] px-3 py-1 text-xs transition-colors',
                  theme === option ? 'bg-surface-2 text-fg' : 'text-muted hover:text-fg',
                )}
              >
                {themeLabel[option]}
              </button>
            ))}
          </div>
        </Field>
        <Field label={t.preferences.general.language}>
          <div className="flex rounded-control border border-border p-0.5">
            {LOCALES.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => setLocale(option.value)}
                className={cn(
                  'rounded-[5px] px-3 py-1 text-xs transition-colors',
                  locale === option.value ? 'bg-surface-2 text-fg' : 'text-muted hover:text-fg',
                )}
              >
                {option.label}
              </button>
            ))}
          </div>
        </Field>
      </Section>

      <Section title={t.preferences.general.about}>
        {info && (
          <dl className="space-y-1.5 text-xs">
            <Row label={t.preferences.general.version} value={info.version} />
            <Row label={t.preferences.general.tauri} value={info.tauriVersion} />
          </dl>
        )}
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
