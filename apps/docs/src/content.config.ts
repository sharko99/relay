import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

// The docs collection is discovered from the filesystem: any .md/.mdx file under
// src/content/docs is picked up automatically. Adding or editing a file needs no
// registration anywhere else. The sidebar and search read from this collection.
const docs = defineCollection({
  loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/docs' }),
  schema: z.object({
    /** Page title (H1 and browser tab). */
    title: z.string(),
    /** One-line summary for the page header, search, and social cards. */
    description: z.string().optional(),
    /** Sidebar group this page belongs to. */
    section: z.string(),
    /**
     * Banner image slug in src/assets/banners, generated from the app's guide
     * illustrations by apps/desktop/scripts/banners (`pnpm banners`).
     */
    banner: z.string().optional(),
    /** Sort order within the section (lower first). */
    order: z.number().default(100),
    /** Hide from the sidebar (still routable and searchable). */
    hidden: z.boolean().default(false),
  }),
});

export const collections = { docs };
