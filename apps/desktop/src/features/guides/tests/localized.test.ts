import { describe, expect, it } from 'vitest';
import { CATEGORIES, GUIDES, type GuideCatalogCopy } from '../content';
import { GUIDE_COPY_DE } from '../content.de';
import { GUIDE_COPY_FR } from '../content.fr';
import { localizedGuideById, localizedGuides } from '../localized';

// The guide catalog's structure (ids, page counts, bullet counts) is canonical
// in content.tsx; locale overlays carry only words. These tests are the parity
// gate: a guide added or reshaped in English without its fr/de copy fails here,
// the same way a missing dictionary key fails tsc.

const OVERLAYS: [string, GuideCatalogCopy][] = [
  ['fr', GUIDE_COPY_FR],
  ['de', GUIDE_COPY_DE],
];

describe.each(OVERLAYS)('%s guide copy', (_locale, copy) => {
  it('labels every category', () => {
    for (const category of CATEGORIES) {
      expect(copy.categories[category.id], `category ${category.id}`).toBeTruthy();
    }
  });

  it('covers every guide, and only real guides', () => {
    const ids = GUIDES.map((g) => g.id);
    for (const id of ids) {
      expect(copy.guides[id], `guide ${id}`).toBeTruthy();
    }
    for (const id of Object.keys(copy.guides)) {
      expect(ids, `stale overlay entry ${id}`).toContain(id);
    }
  });

  it('matches the canonical page and bullet structure', () => {
    for (const guide of GUIDES) {
      const c = copy.guides[guide.id];
      if (!c) continue; // reported by the coverage test
      expect(c.title).toBeTruthy();
      expect(c.summary).toBeTruthy();
      expect(c.pages.length, `${guide.id} page count`).toBe(guide.pages.length);
      guide.pages.forEach((page, i) => {
        const p = c.pages[i];
        expect(p.title, `${guide.id}[${i}] title`).toBeTruthy();
        expect(p.body, `${guide.id}[${i}] body`).toBeTruthy();
        expect(!!p.points, `${guide.id}[${i}] points presence`).toBe(!!page.points);
        if (page.points && p.points) {
          expect(p.points.length, `${guide.id}[${i}] points count`).toBe(page.points.length);
        }
      });
    }
  });

  it('follows the copy rules (no em dashes)', () => {
    const texts: string[] = [];
    for (const c of Object.values(copy.guides)) {
      texts.push(c.title, c.summary);
      for (const p of c.pages) texts.push(p.title, p.body, ...(p.points ?? []));
    }
    for (const text of texts) {
      expect(text.includes('—'), `em dash in: ${text.slice(0, 60)}`).toBe(false);
    }
  });
});

describe('localized accessors', () => {
  it('serves the canonical catalog for English', () => {
    expect(localizedGuides('en')).toBe(GUIDES);
  });

  it('keeps structural fields under an overlay', () => {
    for (const locale of ['fr', 'de'] as const) {
      for (const guide of localizedGuides(locale)) {
        const canonical = GUIDES.find((g) => g.id === guide.id);
        expect(canonical).toBeTruthy();
        expect(guide.category).toBe(canonical?.category);
        expect(guide.firstOpen).toBe(canonical?.firstOpen);
        guide.pages.forEach((page, i) => {
          expect(page.image, `${guide.id}[${i}] image flag`).toBe(canonical?.pages[i]?.image);
        });
      }
      expect(localizedGuideById('welcome', locale)?.id).toBe('welcome');
    }
  });
});
