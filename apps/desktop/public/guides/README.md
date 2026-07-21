# Guide backgrounds

Gradient backgrounds (`bg-1.png` … `bg-12.png`) layered behind each in-app
guide's illustration (see `src/features/guides/GuideHero.tsx`).

## How it works

Each guide page renders a **gradient background** with a **mock-up of the
feature** floated on top (the illustrations in
`src/features/guides/illustrations.tsx`, built from the app's design tokens).

The background is chosen stably per guide id, so a guide keeps one look while
the set varies across guides. To change the palette, drop in more `bg-<n>.png`
files and bump `BACKGROUND_COUNT` in `GuideHero.tsx`.

Backgrounds are 1440×1024 and rendered `object-cover` in a 16:10 frame.

The docs site reuses this set: `scripts/banners` composes the illustrations
over these gradients and screenshots them into `apps/docs/src/assets/banners`
(regenerate with `pnpm banners` after changing either).
