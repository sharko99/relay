import type { HttpRequest, KeyValue, RequestAuth } from '@/ipc';

// Code snippet generators (Copy as fetch / Python), the codegen siblings of
// the Rust curl exporter. `{{references}}` pass through untouched — snippets
// are templates for the outside world, where the reader substitutes values.

/** The header/query rows the request's auth contributes — mirrors the Rust
 *  materializer (src/http/auth.rs). Basic is base64-encoded here for the
 *  snippet; `{{refs}}` inside basic can't be pre-encoded, so they're left as a
 *  best-effort literal encode. */
function authRows(auth: RequestAuth | undefined): { headers: KeyValue[]; query: KeyValue[] } {
  const header = (value: string): KeyValue => ({ name: 'Authorization', value, enabled: true });
  switch (auth?.type) {
    case 'bearer':
      return auth.token
        ? { headers: [header(`Bearer ${auth.token}`)], query: [] }
        : { headers: [], query: [] };
    case 'basic': {
      if (!auth.username && !auth.password) return { headers: [], query: [] };
      let encoded: string;
      try {
        encoded = btoa(`${auth.username}:${auth.password}`);
      } catch {
        encoded = `${auth.username}:${auth.password}`;
      }
      return { headers: [header(`Basic ${encoded}`)], query: [] };
    }
    case 'apiKey': {
      if (!auth.key) return { headers: [], query: [] };
      const row: KeyValue = { name: auth.key, value: auth.value, enabled: true };
      return auth.in === 'query' ? { headers: [], query: [row] } : { headers: [row], query: [] };
    }
    default:
      return { headers: [], query: [] };
  }
}

/** Enabled query rows not already present in the URL's query string, the
 *  same dedupe the engine applies at send time. */
function extraQuery(request: HttpRequest): KeyValue[] {
  const inUrl = new Set(
    (request.url.split('?')[1] ?? '')
      .split('&')
      .filter(Boolean)
      .map((pair) => {
        const [name, value = ''] = pair.split('=');
        return `${name}=${value}`;
      }),
  );
  const rows = [...request.query, ...authRows(request.auth).query];
  return rows.filter((q) => q.enabled && q.name && !inUrl.has(`${q.name}=${q.value}`));
}

function finalUrl(request: HttpRequest): string {
  const extra = extraQuery(request);
  if (extra.length === 0) return request.url;
  const joined = extra.map((q) => `${q.name}=${q.value}`).join('&');
  return `${request.url}${request.url.includes('?') ? '&' : '?'}${joined}`;
}

function enabledHeaders(request: HttpRequest): KeyValue[] {
  // Auth wins a name collision, mirroring the engine's effective headers.
  const auth = authRows(request.auth).headers;
  const taken = new Set(auth.map((h) => h.name.toLowerCase()));
  return [
    ...request.headers.filter((h) => h.enabled && h.name && !taken.has(h.name.toLowerCase())),
    ...auth,
  ];
}

const hasHeader = (headers: KeyValue[], name: string) =>
  headers.some((h) => h.name.toLowerCase() === name);

/** The snippet's body payload, normalized across generators. */
function bodyOf(
  request: HttpRequest,
):
  | { kind: 'none' }
  | { kind: 'text'; text: string; contentType: string | null }
  | { kind: 'form'; fields: KeyValue[] }
  | { kind: 'multipart'; fields: { name: string; value: string; filePath: string | null }[] } {
  const body = request.body;
  switch (body.type) {
    case 'none':
    case 'file':
      return { kind: 'none' };
    case 'json':
      return { kind: 'text', text: body.value.text, contentType: 'application/json' };
    case 'text':
      return { kind: 'text', text: body.value.text, contentType: body.value.contentType };
    case 'form':
      return { kind: 'form', fields: body.value.fields.filter((f) => f.enabled && f.name) };
    case 'multipart':
      return {
        kind: 'multipart',
        fields: body.value.fields
          .filter((f) => f.enabled && f.name)
          .map((f) => ({ name: f.name, value: f.value, filePath: f.filePath ?? null })),
      };
  }
}

export function toFetch(request: HttpRequest): string {
  const headers = enabledHeaders(request);
  const body = bodyOf(request);
  const lines: string[] = [`const response = await fetch(${JSON.stringify(finalUrl(request))}, {`];
  lines.push(`  method: ${JSON.stringify(request.method.toUpperCase())},`);

  const headerRows = [...headers];
  if (body.kind === 'text' && body.contentType && !hasHeader(headers, 'content-type')) {
    headerRows.push({ name: 'Content-Type', value: body.contentType, enabled: true });
  }
  if (headerRows.length > 0) {
    lines.push('  headers: {');
    for (const h of headerRows) {
      lines.push(`    ${JSON.stringify(h.name)}: ${JSON.stringify(h.value)},`);
    }
    lines.push('  },');
  }

  if (body.kind === 'text') {
    lines.push(`  body: ${JSON.stringify(body.text)},`);
  } else if (body.kind === 'form') {
    lines.push('  body: new URLSearchParams({');
    for (const f of body.fields) {
      lines.push(`    ${JSON.stringify(f.name)}: ${JSON.stringify(f.value)},`);
    }
    lines.push('  }),');
  } else if (body.kind === 'multipart') {
    lines.push('  body: form,');
  }
  lines.push('});');

  if (body.kind === 'multipart') {
    const form = ['const form = new FormData();'];
    for (const f of body.fields) {
      form.push(
        f.filePath != null
          ? `form.append(${JSON.stringify(f.name)}, fileInput.files[0]); // ${f.filePath || 'pick a file'}`
          : `form.append(${JSON.stringify(f.name)}, ${JSON.stringify(f.value)});`,
      );
    }
    return [...form, '', ...lines].join('\n');
  }
  return lines.join('\n');
}

const PY_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);

export function toPython(request: HttpRequest): string {
  const headers = enabledHeaders(request);
  const body = bodyOf(request);
  const method = request.method.toLowerCase();
  const call = PY_METHODS.has(method)
    ? `requests.${method}(`
    : `requests.request(${JSON.stringify(request.method.toUpperCase())}, `;

  const lines: string[] = ['import requests', '', `response = ${call}`];
  lines.push(`    ${JSON.stringify(finalUrl(request))},`);

  const headerRows = [...headers];
  if (body.kind === 'text' && body.contentType && !hasHeader(headers, 'content-type')) {
    headerRows.push({ name: 'Content-Type', value: body.contentType, enabled: true });
  }
  if (headerRows.length > 0) {
    lines.push('    headers={');
    for (const h of headerRows) {
      lines.push(`        ${JSON.stringify(h.name)}: ${JSON.stringify(h.value)},`);
    }
    lines.push('    },');
  }

  if (body.kind === 'text') {
    lines.push(`    data=${JSON.stringify(body.text)},`);
  } else if (body.kind === 'form') {
    lines.push('    data={');
    for (const f of body.fields) {
      lines.push(`        ${JSON.stringify(f.name)}: ${JSON.stringify(f.value)},`);
    }
    lines.push('    },');
  } else if (body.kind === 'multipart') {
    lines.push('    files={');
    for (const f of body.fields) {
      lines.push(
        f.filePath != null
          ? `        ${JSON.stringify(f.name)}: open(${JSON.stringify(f.filePath || 'FILE')}, "rb"),`
          : `        ${JSON.stringify(f.name)}: (None, ${JSON.stringify(f.value)}),`,
      );
    }
    lines.push('    },');
  }

  if (request.options.timeoutMs != null) {
    lines.push(`    timeout=${request.options.timeoutMs / 1000},`);
  }
  lines.push(')');
  return lines.join('\n');
}
