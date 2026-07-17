// Convenience: typing or pasting "GET https://api.example.com/x" into the URL
// field splits off the leading HTTP method and sets it, leaving just the URL —
// the way you'd copy a request from docs, a log line, or an OpenAPI spec.
//
// It stays conservative so it never fights normal typing or mangles a real URL:
// it only acts when a known method is followed by whitespace and a remainder
// that actually looks like a URL or {{template}}. Method names are also English
// verbs ("POST a comment", "GET the data"), so prose is deliberately left alone.

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

// The remainder must begin like a URL: a scheme, a {{reference}}, localhost, a
// dotted host (or IP), all optionally followed by a port/path/query.
const LOOKS_LIKE_URL =
  /^(https?:\/\/|\{\{|localhost([:/?#]|$)|[a-z0-9-]+(\.[a-z0-9-]+)+([:/?#]|$))/i;

/**
 * When `input` is a "METHOD url" string, returns the split method (upper-cased)
 * and the bare URL; otherwise `null` (leave the input as-is).
 */
export function splitMethodPrefix(input: string): { method: string; url: string } | null {
  const match = input.match(/^([A-Za-z]+)\s+(\S.*)$/);
  if (!match) return null;
  const method = match[1].toUpperCase();
  const url = match[2];
  if (!METHODS.has(method) || !LOOKS_LIKE_URL.test(url)) return null;
  return { method, url };
}
