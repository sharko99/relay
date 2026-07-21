import { GuideIllustration } from './illustrations';

// The hero at the top of a guide page: a gradient background (from the set in
// public/guides) with a mock-up of the feature floated on top. The gradient is
// picked stably per guide, so each guide keeps a consistent look while the set
// varies across guides.

const BACKGROUND_COUNT = 12;

/** Stable hash of a guide id to a background index (1..BACKGROUND_COUNT). */
function backgroundFor(guideId: string): string {
  let h = 0;
  for (let i = 0; i < guideId.length; i++) h = (h * 31 + guideId.charCodeAt(i)) >>> 0;
  return `/guides/bg-${(h % BACKGROUND_COUNT) + 1}.png`;
}

export function GuideHero({ guideId }: { guideId: string }) {
  return (
    <div className="pointer-events-none relative flex aspect-[16/10] w-full select-none items-center justify-center overflow-hidden border-b border-border">
      <img
        src={backgroundFor(guideId)}
        alt=""
        draggable={false}
        // Gradients are a centered glow on black; scale up so the light reaches
        // the left/right edges instead of fading out mid-panel.
        className="absolute inset-0 size-full scale-[1.6] object-cover"
      />
      <div className="relative flex w-full items-center justify-center p-5">
        <GuideIllustration guideId={guideId} />
      </div>
    </div>
  );
}
