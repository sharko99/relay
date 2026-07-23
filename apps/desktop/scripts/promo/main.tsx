// Promo harness entry: installs the Tauri mock, then mounts the real <App/>
// inside a macOS-style window frame floated over a guide background. The
// driver (render.mjs) picks scenes via window.__promo and screenshots the
// viewport. No StrictMode — one boot, one IPC pass, like the shipped app.
import './mock';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@/styles/globals.css';
import { App } from '@/App';
import { useI18n } from '@/i18n';
import { useUI } from '@/stores/ui';
import { useWorkspace } from '@/stores/workspace';
import { SCENE_ORDER, SCENES } from './scenes';

const WINDOW_W = 1280;
const WINDOW_H = 800;

function TrafficLights() {
  const colors = ['#ff5f57', '#febc2e', '#28c840'];
  return (
    <div
      style={{
        position: 'absolute',
        left: 16,
        top: 15,
        display: 'flex',
        gap: 8,
        zIndex: 90,
        pointerEvents: 'none',
      }}
    >
      {colors.map((c) => (
        <span
          key={c}
          style={{
            width: 12,
            height: 12,
            borderRadius: 12,
            background: c,
            boxShadow: 'inset 0 0 0 0.5px rgba(0,0,0,.2)',
          }}
        />
      ))}
    </div>
  );
}

function PromoShot() {
  const [bg, setBg] = useState(1);
  useEffect(() => {
    window.__promoSetBg = setBg;
  }, []);
  return (
    <div style={{ position: 'fixed', inset: 0, overflow: 'hidden', background: '#05070c' }}>
      <img
        src={`/guides/bg-${bg}.png`}
        alt=""
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          // Same trick as GuideHero: scale the centered glow up so it reaches
          // past the window instead of dying in the covered middle.
          transform: 'scale(1.35)',
          filter: 'brightness(1.15) saturate(1.05)',
        }}
      />
      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: '50%',
          transform: 'translate(-50%, -50%)',
          width: WINDOW_W + 260,
          height: WINDOW_H + 220,
          borderRadius: 48,
          background: 'radial-gradient(closest-side, rgba(96,148,255,.30), rgba(96,148,255,0))',
          filter: 'blur(48px)',
        }}
      />
      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: '50%',
          transform: 'translate(-50%, -50%)',
          width: WINDOW_W,
          height: WINDOW_H,
          borderRadius: 12,
          overflow: 'hidden',
          boxShadow: '0 10px 30px rgba(0,0,0,.4), 0 42px 110px rgba(0,0,0,.6)',
          outline: '1px solid rgba(255,255,255,.14)',
          outlineOffset: -1,
        }}
      >
        <TrafficLights />
        <App />
      </div>
    </div>
  );
}

declare global {
  interface Window {
    __promoSetBg: (bg: number) => void;
    __promo: {
      order: string[];
      /** Resolves once the workspace has hydrated. */
      boot: () => Promise<void>;
      /** Stage a scene: theme, background, then the scene's own setup. */
      run: (slug: string) => Promise<void>;
    };
  }
}

window.__promo = {
  order: SCENE_ORDER,
  boot: async () => {
    const deadline = Date.now() + 10_000;
    while (useWorkspace.getState().root == null) {
      if (Date.now() > deadline) throw new Error('workspace never hydrated');
      await new Promise((r) => setTimeout(r, 50));
    }
  },
  run: async (slug) => {
    const scene = SCENES[slug];
    if (!scene) throw new Error(`Unknown scene ${slug}`);
    // Always pin the theme — localStorage persists across scene reloads.
    localStorage.setItem('relay.theme', scene.theme ?? 'dark');
    useUI.getState().applyTheme();
    window.__promoSetBg(scene.bg);
    await scene.run();
  },
};

const root = document.getElementById('root');
// Resolve the mocked locale (?locale=fr) exactly like src/main.tsx does.
if (root)
  void useI18n
    .getState()
    .init()
    .finally(() => createRoot(root).render(<PromoShot />));
