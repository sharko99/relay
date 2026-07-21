import { getCollection } from 'astro:content';
import type { APIRoute } from 'astro';

// Build-time search index: one record per doc page. Kept small (title,
// description, section, and a trimmed plain-text body) so the client can fetch
// it once and match locally.

function toPlainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ') // code fences
    .replace(/`[^`]*`/g, ' ') // inline code
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ') // images
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // links → text
    .replace(/<[^>]+>/g, ' ') // stray tags/components
    .replace(/[#>*_~|-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1400);
}

export const GET: APIRoute = async () => {
  const docs = await getCollection('docs');
  const index = docs
    .filter((d) => !d.data.hidden)
    .map((d) => ({
      title: d.data.title,
      description: d.data.description ?? '',
      section: d.data.section,
      slug: `/docs/${d.id}`,
      body: toPlainText(d.body ?? ''),
    }));

  return new Response(JSON.stringify(index), {
    headers: { 'content-type': 'application/json' },
  });
};
