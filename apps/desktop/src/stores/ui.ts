import { create } from 'zustand';
import { commands } from '@/ipc';

type Theme = 'light' | 'dark';
export type SettingsTab = 'general' | 'network' | 'shortcuts' | 'help';

interface UIState {
  paletteOpen: boolean;
  theme: Theme;
  /** Whether on-device Apple Foundation Models generation is usable. */
  aiAvailable: boolean;
  /** Whether the session-cookie manager overlay is showing. */
  cookiesOpen: boolean;
  /** The app Settings modal: null when closed, else the active tab. */
  settingsTab: SettingsTab | null;

  openPalette: () => void;
  closePalette: () => void;
  togglePalette: () => void;
  openCookies: () => void;
  closeCookies: () => void;
  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;

  applyTheme: () => void;
  toggleTheme: () => void;
  checkAi: () => Promise<void>;
}

function setDocTheme(theme: Theme) {
  document.documentElement.setAttribute('data-theme', theme);
}

export const useUI = create<UIState>((set, get) => ({
  paletteOpen: false,
  theme: 'dark',
  aiAvailable: false,
  cookiesOpen: false,
  settingsTab: null,

  openPalette: () => set({ paletteOpen: true }),
  closePalette: () => set({ paletteOpen: false }),
  togglePalette: () => set((s) => ({ paletteOpen: !s.paletteOpen })),
  openCookies: () => set({ cookiesOpen: true }),
  closeCookies: () => set({ cookiesOpen: false }),
  openSettings: (tab = 'general') => set({ settingsTab: tab }),
  closeSettings: () => set({ settingsTab: null }),

  applyTheme: () => {
    const saved = (localStorage.getItem('relay.theme') as Theme | null) ?? 'dark';
    setDocTheme(saved);
    set({ theme: saved });
  },

  toggleTheme: () => {
    const next: Theme = get().theme === 'dark' ? 'light' : 'dark';
    setDocTheme(next);
    localStorage.setItem('relay.theme', next);
    set({ theme: next });
  },

  checkAi: async () => {
    try {
      set({ aiAvailable: await commands.aiAvailable() });
    } catch {
      set({ aiAvailable: false });
    }
  },
}));
