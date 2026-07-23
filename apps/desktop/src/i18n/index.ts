import { create } from 'zustand';
import { commands } from '@/ipc';
import { de } from './de';
import { en } from './en';
import { fr } from './fr';
import type { Locale, Messages } from './messages';

export type { Locale, Messages } from './messages';

const DICTS: Record<Locale, Messages> = { en, fr, de };

/** Selectable languages. Each is named in itself, so the list never localizes. */
export const LOCALES: ReadonlyArray<{ value: Locale; label: string }> = [
  { value: 'en', label: 'English' },
  { value: 'fr', label: 'Français' },
  { value: 'de', label: 'Deutsch' },
];

function systemLocale(): Locale {
  const tag = navigator.language.toLowerCase();
  const match = LOCALES.find((l) => l.value !== 'en' && tag.startsWith(l.value));
  return match?.value ?? 'en';
}

interface I18nState {
  locale: Locale;
  /** The active dictionary. Subscribe with `useI18n((s) => s.t)`. */
  t: Messages;
  /** Resolve the persisted locale (config.json via IPC), falling back to the
   *  system language on first run — and persisting that detection so the
   *  native menu matches from the next launch. Never throws. */
  init: () => Promise<void>;
  /** Switch language: swaps the dictionary and rebuilds the native menu. */
  setLocale: (locale: Locale) => void;
}

export const useI18n = create<I18nState>((set, get) => ({
  locale: 'en',
  t: en,

  init: async () => {
    const saved = await commands.appLanguage().catch(() => null);
    const known = LOCALES.find((l) => l.value === saved);
    const locale: Locale = known ? known.value : systemLocale();
    if (saved !== locale) void commands.setAppLanguage(locale).catch(() => {});
    set({ locale, t: DICTS[locale] });
  },

  setLocale: (locale) => {
    if (get().locale === locale) return;
    set({ locale, t: DICTS[locale] });
    void commands.setAppLanguage(locale).catch(() => {});
  },
}));

/** The active dictionary, for code outside React (stores, flows, helpers).
 *  Read it at call time — never capture it at module scope. */
export function tr(): Messages {
  return useI18n.getState().t;
}
