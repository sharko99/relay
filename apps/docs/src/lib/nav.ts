import { getCollection } from 'astro:content';

// Sidebar navigation, derived entirely from the docs collection. Sections group
// pages; their order comes from SECTION_ORDER when listed, otherwise they fall
// in alphabetically after the known ones. Within a section, pages sort by their
// `order` frontmatter then title. No file is listed by hand.

const SECTION_ORDER = [
  'Getting Started',
  'Core Concepts',
  'Requests',
  'Routines',
  'Environments & Secrets',
  'Integrations',
  'Import & Export',
  'Settings',
  'Reference',
];

export interface NavItem {
  title: string;
  slug: string;
  description?: string;
}

export interface NavSection {
  title: string;
  items: NavItem[];
}

function sectionRank(name: string): number {
  const i = SECTION_ORDER.indexOf(name);
  return i === -1 ? SECTION_ORDER.length : i;
}

export async function getNav(): Promise<NavSection[]> {
  const entries = (await getCollection('docs')).filter((e) => !e.data.hidden);

  const groups = new Map<string, NavItem[]>();
  for (const entry of entries) {
    const list = groups.get(entry.data.section) ?? [];
    list.push({
      title: entry.data.title,
      slug: `/docs/${entry.id}`,
      description: entry.data.description,
    });
    groups.set(entry.data.section, list);
  }

  const orderOf = new Map(entries.map((e) => [`${e.data.section}/${e.data.title}`, e.data.order]));

  return [...groups.entries()]
    .sort(([a], [b]) => sectionRank(a) - sectionRank(b) || a.localeCompare(b))
    .map(([title, items]) => ({
      title,
      items: items.sort(
        (a, b) =>
          (orderOf.get(`${title}/${a.title}`) ?? 100) -
            (orderOf.get(`${title}/${b.title}`) ?? 100) || a.title.localeCompare(b.title),
      ),
    }));
}

/** Flattened, in-reading-order page list for prev/next navigation. */
export async function getFlatNav(): Promise<NavItem[]> {
  const sections = await getNav();
  return sections.flatMap((s) => s.items);
}
