import type { Locale } from '@/i18n';
import type { Guide, GuideCatalogCopy, GuideCategory } from './content';
import { CATEGORY_LABELS, GUIDES } from './content';
import { GUIDE_COPY_DE } from './content.de';
import { GUIDE_COPY_FR } from './content.fr';

// Locale-aware views over the canonical catalog. English is the catalog
// itself; other locales overlay copy by guide id and fall back to English
// per guide (and per page) when an entry is missing, so a half-translated
// build degrades to readable English instead of holes.

const COPY: Partial<Record<Locale, GuideCatalogCopy>> = {
  fr: GUIDE_COPY_FR,
  de: GUIDE_COPY_DE,
};

const cache = new Map<Locale, Guide[]>();

export function localizedGuides(locale: Locale): Guide[] {
  const copy = COPY[locale];
  if (!copy) return GUIDES;
  let list = cache.get(locale);
  if (!list) {
    list = GUIDES.map((guide) => {
      const c = copy.guides[guide.id];
      if (!c) return guide;
      return {
        ...guide,
        title: c.title,
        summary: c.summary,
        pages: guide.pages.map((page, i) => ({ ...page, ...c.pages[i] })),
      };
    });
    cache.set(locale, list);
  }
  return list;
}

export function localizedGuideById(id: string, locale: Locale): Guide | undefined {
  return localizedGuides(locale).find((g) => g.id === id);
}

export function localizedGuidesByCategory(category: GuideCategory, locale: Locale): Guide[] {
  return localizedGuides(locale).filter((g) => g.category === category);
}

export function localizedCategoryLabel(id: GuideCategory, locale: Locale): string {
  return COPY[locale]?.categories[id] ?? CATEGORY_LABELS[id];
}
