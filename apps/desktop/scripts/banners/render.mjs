// Renders the docs banners: serves scripts/banners/index.html through the app's
// Vite config (real design tokens, real components), screenshots each
// [data-banner] element at 2x with the installed Chrome, and writes JPEGs to
// apps/docs/src/assets/banners (the dithered gradients make PNGs ~6x heavier).
// Run with `pnpm banners` from apps/desktop after changing an illustration, a
// background, or the catalog in main.tsx.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const outDir = path.resolve(desktopDir, '../docs/src/assets/banners');
const PORT = 4941;
const URL = `http://localhost:${PORT}/scripts/banners/index.html`;

async function waitForServer(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Vite did not serve ${url} within ${timeoutMs}ms`);
}

const vite = spawn('pnpm', ['exec', 'vite', '--port', String(PORT), '--strictPort'], {
  cwd: desktopDir,
  stdio: 'ignore',
});

try {
  await waitForServer(URL);
  mkdirSync(outDir, { recursive: true });

  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 900, height: 900 },
      deviceScaleFactor: 2,
    });
    await page.goto(URL, { waitUntil: 'networkidle' });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(Array.from(document.images, (img) => img.decode()));
    });

    const banners = await page.locator('[data-banner]').all();
    if (banners.length === 0) throw new Error('No [data-banner] elements found');
    for (const banner of banners) {
      const slug = await banner.getAttribute('data-banner');
      await banner.scrollIntoViewIfNeeded();
      await banner.screenshot({
        path: path.join(outDir, `${slug}.jpg`),
        type: 'jpeg',
        quality: 88,
      });
      console.log(`  ${slug}.jpg`);
    }
    console.log(`Wrote ${banners.length} banners to ${outDir}`);
  } finally {
    await browser.close();
  }
} finally {
  vite.kill();
}
