import type { KeyValue } from '@/ipc';

// Two-way URL ↔ params-table sync. Raw string splitting on ?, & and = — no
// percent-encoding/decoding, so `{{references}}` and hand-encoded values pass
// through untouched. The Rust engine skips appending query rows already
// present in the URL, so the mirrored state never double-sends.

/** The enabled params encoded in a URL's query string. */
export function paramsFromUrl(url: string): KeyValue[] {
  const query = url.split('?')[1] ?? '';
  if (!query) return [];
  return query
    .split('&')
    .filter((seg) => seg !== '')
    .map((seg) => {
      const eq = seg.indexOf('=');
      return {
        name: eq === -1 ? seg : seg.slice(0, eq),
        value: eq === -1 ? '' : seg.slice(eq + 1),
        enabled: true,
      };
    });
}

/** Replace a URL's query string with the enabled rows of a params table. */
export function urlWithParams(url: string, params: KeyValue[]): string {
  const base = url.split('?')[0];
  const query = params
    .filter((p) => (p.enabled ?? true) && p.name !== '')
    .map((p) => (p.value === '' ? p.name : `${p.name}=${p.value}`))
    .join('&');
  return query ? `${base}?${query}` : base;
}

/**
 * Rebuild the params table after a URL edit: enabled rows mirror the URL's
 * query (keeping row identity where names still match), disabled rows are
 * preserved — they live only in the table.
 */
export function mergeParamsFromUrl(existing: KeyValue[], url: string): KeyValue[] {
  const fromUrl = paramsFromUrl(url);
  const disabled = existing.filter((p) => !(p.enabled ?? true));
  return [...fromUrl, ...disabled];
}
