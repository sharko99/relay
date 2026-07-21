// Renders the promotional screenshots: serves scripts/promo/index.html through
// the app's Vite config (real components, mocked IPC — see mock.ts), stages
// each scene from scenes.ts, and screenshots the 1600×1000 viewport at 2x
// (3200×2000 PNGs) into apps/desktop/promo. Run with `pnpm promo`.
// Pass scene slugs as arguments to re-render a subset: `pnpm promo graphql`.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const outDir = path.resolve(desktopDir, 'promo');
const PORT = 4942;
const URL = `http://localhost:${PORT}/scripts/promo/index.html`;
const only = process.argv.slice(2);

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
      viewport: { width: 1600, height: 1000 },
      deviceScaleFactor: 2,
    });
    page.on('console', (msg) => {
      if (msg.type() === 'warning' && msg.text().includes('[promo-mock]')) console.log(msg.text());
      if (msg.type() === 'error') console.error('  page error:', msg.text());
    });

    await page.goto(URL, { waitUntil: 'networkidle' });
    const order = await page.evaluate(() => window.__promo.order);
    const scenes = only.length ? order.filter((s) => only.includes(s)) : order;
    if (scenes.length === 0) throw new Error(`No scenes match: ${only.join(', ')}`);

    for (const slug of scenes) {
      // Fresh boot per scene — no state bleed between shots.
      await page.goto(URL, { waitUntil: 'networkidle' });
      await page.evaluate(() => window.__promo.boot());
      await page.evaluate((s) => window.__promo.run(s), slug);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(Array.from(document.images, (img) => img.decode().catch(() => {})));
      });
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(outDir, `relay-${slug}.png`), type: 'png' });
      console.log(`  relay-${slug}.png`);
    }
    console.log(`Wrote ${scenes.length} shots to ${outDir}`);
  } finally {
    await browser.close();
  }
} finally {
  vite.kill();
}
