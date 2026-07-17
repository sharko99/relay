// A quiet, advisory pre-send check for the URL field. It never blocks a send and
// never fires while the URL is still being typed (the caller debounces) — it only
// names an unambiguous problem so the user isn't surprised by a "builder error"
// from the engine. It deliberately stays silent when it can't judge: an empty
// field, or a URL still carrying unresolved {{references}} that only become
// concrete at send time ({{base}}/path, {{login.body.id}}).

/**
 * Returns a short hint when `url` is unambiguously malformed, or `null` when it
 * is fine or can't be judged yet.
 */
export function urlHint(url: string): string | null {
  const value = url.trim();
  if (!value) return null;
  // Templated URLs resolve at send time — don't cry wolf before then.
  if (value.includes('{{')) return null;
  try {
    new URL(value);
    return null;
  } catch {
    if (/\s/.test(value)) return "URLs can't contain spaces";
    if (!value.includes('://')) return 'Add a scheme, e.g. https://';
    return 'Not a valid URL';
  }
}
