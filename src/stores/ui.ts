import { create } from 'zustand';
import { commands } from '@/ipc';

type Theme = 'light' | 'dark';

interface UIState {
  paletteOpen: boolean;
  theme: Theme;
  /** Whether on-device Apple Foundation Models generation is usable. */
  aiAvailable: boolean;
  /** Whether the session-cookie manager overlay is showing. */
  cookiesOpen: boolean;

  openPalette: () => void;
  closePalette: () => void;
  togglePalette: () => void;
  openCookies: () => void;
  closeCookies: () => void;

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

  openPalette: () => set({ paletteOpen: true }),
  closePalette: () => set({ paletteOpen: false }),
  togglePalette: () => set((s) => ({ paletteOpen: !s.paletteOpen })),
  openCookies: () => set({ cookiesOpen: true }),
  closeCookies: () => set({ cookiesOpen: false }),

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
