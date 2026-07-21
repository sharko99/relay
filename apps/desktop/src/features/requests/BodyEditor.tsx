import { CodeEditor } from '@/design-system/CodeEditor';
import { cn } from '@/design-system/cn';
import { type Messages, tr, useI18n } from '@/i18n';
import type { HttpRequest, KeyValue, RequestBody } from '@/ipc';
import { peekActiveRef } from '@/stores/refPeek';
import { activeVaultKeys } from '@/stores/vaults';
import { FileBody } from './FileBody';
import { GraphqlBody } from './GraphqlBody';
import { KeyValueEditor } from './KeyValueEditor';

type BodyType = RequestBody['type'];

const TYPES: { id: BodyType; contentType?: string }[] = [
  { id: 'none' },
  { id: 'json', contentType: 'application/json' },
  { id: 'graphql', contentType: 'application/json' },
  { id: 'text' },
  { id: 'form', contentType: 'application/x-www-form-urlencoded' },
  { id: 'multipart', contentType: 'multipart/form-data' },
  { id: 'file' },
];

function typeLabel(type: BodyType, t: Messages): string {
  const labels: Record<BodyType, string> = {
    none: t.requests.body.typeNone,
    json: t.requests.body.typeJson,
    graphql: t.requests.body.typeGraphql,
    text: t.requests.body.typeText,
    form: t.requests.body.typeForm,
    multipart: t.requests.body.typeMultipart,
    file: t.requests.body.typeFile,
  };
  return labels[type];
}

function emptyBody(type: BodyType): RequestBody {
  switch (type) {
    case 'none':
      return { type: 'none' };
    case 'json':
      return { type: 'json', value: { text: '' } };
    case 'graphql':
      return { type: 'graphql', value: { query: '', variables: '' } };
    case 'text':
      return { type: 'text', value: { text: '', contentType: null } };
    case 'form':
      return { type: 'form', value: { fields: [] } };
    case 'multipart':
      return { type: 'multipart', value: { fields: [] } };
    case 'file':
      return { type: 'file', value: { path: '', contentType: null } };
  }
}

/** Whether a body holds anything worth preserving across a mode switch. */
function hasContent(body: RequestBody): boolean {
  switch (body.type) {
    case 'none':
      return false;
    case 'json':
    case 'text':
      return body.value.text.trim() !== '';
    case 'graphql':
      return body.value.query.trim() !== '' || body.value.variables.trim() !== '';
    case 'form':
      return body.value.fields.some((f) => f.name !== '' || f.value !== '');
    case 'multipart':
      return body.value.fields.some((f) => f.name !== '' || f.value !== '' || f.filePath != null);
    case 'file':
      return body.value.path !== '';
  }
}

function parsesAsJson(text: string): boolean {
  const t = text.trim();
  if (t === '') return false;
  try {
    JSON.parse(t);
    return true;
  } catch {
    return false;
  }
}

/** `a=1&b=hello%20world` → fields, or null when the text isn't form-shaped. */
function parseFormText(text: string): KeyValue[] | null {
  const t = text.trim();
  if (t === '' || /[\n\r]/.test(t) || t.startsWith('{') || t.startsWith('[')) return null;
  const fields: KeyValue[] = [];
  for (const seg of t.split('&')) {
    const eq = seg.indexOf('=');
    if (eq <= 0) return null;
    try {
      fields.push({
        name: decodeURIComponent(seg.slice(0, eq).replace(/\+/g, ' ')),
        value: decodeURIComponent(seg.slice(eq + 1).replace(/\+/g, ' ')),
        enabled: true,
      });
    } catch {
      return null;
    }
  }
  return fields;
}

function encodeFormText(fields: KeyValue[]): string {
  return fields
    .filter((f) => f.name !== '' || f.value !== '')
    .map((f) => `${encodeURIComponent(f.name)}=${encodeURIComponent(f.value)}`)
    .join('&');
}

/** Re-express a body in another type when the data allows it, else null. */
function convert(source: RequestBody, target: BodyType): RequestBody | null {
  if (source.type === target) return source;
  switch (target) {
    case 'json':
      if (source.type === 'text' && parsesAsJson(source.value.text)) {
        return { type: 'json', value: { text: source.value.text } };
      }
      return null;

    case 'text':
      if (source.type === 'json') {
        return {
          type: 'text',
          value: { text: source.value.text, contentType: 'application/json' },
        };
      }
      if (source.type === 'form') {
        return {
          type: 'text',
          value: {
            text: encodeFormText(source.value.fields),
            contentType: 'application/x-www-form-urlencoded',
          },
        };
      }
      return null;

    case 'form': {
      if (source.type === 'text') {
        const fields = parseFormText(source.value.text);
        return fields ? { type: 'form', value: { fields } } : null;
      }
      if (source.type === 'multipart' && source.value.fields.every((f) => f.filePath == null)) {
        return {
          type: 'form',
          value: {
            fields: source.value.fields.map((f) => ({
              name: f.name,
              value: f.value,
              enabled: f.enabled ?? true,
            })),
          },
        };
      }
      return null;
    }

    case 'multipart':
      if (source.type === 'form') {
        return {
          type: 'multipart',
          value: {
            fields: source.value.fields.map((f) => ({
              name: f.name,
              value: f.value,
              filePath: null,
              contentType: null,
              enabled: f.enabled ?? true,
            })),
          },
        };
      }
      return null;

    default:
      // none, file: nothing sensible to carry over.
      return null;
  }
}

// The body that could not be re-expressed in the current type, per request.
// Restored (or converted) as soon as a compatible type is selected; dropped
// once the user writes something manually. Memory-only by design — disk
// always reflects the visible body.
const heldStore = new Map<string, RequestBody>();

export function BodyEditor({
  requestId,
  request,
  body,
  extraVars,
  onChange,
}: {
  requestId: string;
  /** The whole request — GraphQL introspection needs URL/headers/auth. */
  request: HttpRequest;
  body: RequestBody;
  /** Extra `{{…}}` names beyond vault keys (routine step paths). */
  extraVars?: string[];
  onChange: (body: RequestBody) => void;
}) {
  const t = useI18n((s) => s.t);
  const held = heldStore.get(requestId) ?? null;

  const switchTo = (type: BodyType) => {
    if (type === body.type) return;
    const source = hasContent(body) ? body : held;
    const converted = source ? convert(source, type) : null;
    if (converted) {
      heldStore.delete(requestId);
      onChange(converted);
    } else {
      if (source) heldStore.set(requestId, source);
      onChange(emptyBody(type));
    }
  };

  const edit = (next: RequestBody) => {
    heldStore.delete(requestId);
    onChange(next);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-1 px-3 py-2">
        {TYPES.map((type) => (
          <button
            key={type.id}
            type="button"
            title={type.contentType}
            onClick={() => switchTo(type.id)}
            className={cn(
              'rounded-pill px-2.5 py-1 text-[11px] font-medium transition-colors',
              body.type === type.id
                ? 'bg-accent-soft text-accent'
                : 'text-muted hover:bg-surface-2 hover:text-fg',
            )}
          >
            {typeLabel(type.id, t)}
          </button>
        ))}
        {held && (
          <span
            title={t.requests.body.keptInMemory}
            className="ml-auto flex min-w-0 items-center gap-1.5 pl-2 text-[11px] text-muted"
          >
            <span className="size-1.5 shrink-0 rounded-full bg-status-client-error" />
            <span className="truncate">
              {t.requests.body.incompatible(typeLabel(held.type, t))}
            </span>
          </span>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-3 pb-3">
        <BodyContent body={body} request={request} extraVars={extraVars} onChange={edit} />
      </div>
    </div>
  );
}

function BodyContent({
  body,
  request,
  extraVars,
  onChange,
}: {
  body: RequestBody;
  request: HttpRequest;
  extraVars?: string[];
  onChange: (body: RequestBody) => void;
}) {
  const t = useI18n((s) => s.t);
  // Vault keys first (they win the dedupe), then routine paths — each with
  // its badge in the completion popup.
  const completions = () => {
    const { badgeVault, badgeInput, badgeStep } = tr().requests.refs;
    const seen = new Set<string>();
    const out: { label: string; detail: string }[] = [];
    for (const key of activeVaultKeys()) {
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ label: key, detail: badgeVault });
    }
    for (const name of extraVars ?? []) {
      if (seen.has(name)) continue;
      seen.add(name);
      out.push({ label: name, detail: name.startsWith('inputs.') ? badgeInput : badgeStep });
    }
    return out;
  };
  switch (body.type) {
    case 'none':
      return <p className="pt-6 text-center text-xs text-subtle">{t.requests.body.empty}</p>;

    case 'json':
      return (
        <CodeEditor
          language="json"
          value={body.value.text}
          placeholder={'{\n  "key": "value"\n}'}
          completions={completions}
          peek={peekActiveRef}
          onChange={(text) => onChange({ type: 'json', value: { text } })}
        />
      );

    case 'text':
      return (
        <CodeEditor
          language="text"
          value={body.value.text}
          placeholder={t.requests.body.rawPlaceholder}
          completions={completions}
          peek={peekActiveRef}
          onChange={(text) =>
            onChange({ type: 'text', value: { text, contentType: body.value.contentType } })
          }
        />
      );

    case 'form':
      return (
        <KeyValueEditor
          items={body.value.fields}
          extraVars={extraVars}
          onChange={(fields) => onChange({ type: 'form', value: { fields } })}
        />
      );

    case 'multipart': {
      // Map the file-capable MultipartField onto the KeyValue editor for text
      // parts; file-part picking arrives with the native dialog later.
      const asKv: KeyValue[] = body.value.fields.map((f) => ({
        name: f.name,
        value: f.value,
        enabled: f.enabled ?? true,
      }));
      return (
        <KeyValueEditor
          items={asKv}
          namePlaceholder={t.requests.body.fieldPlaceholder}
          extraVars={extraVars}
          onChange={(items) =>
            onChange({
              type: 'multipart',
              value: {
                fields: items.map((it) => ({
                  name: it.name,
                  value: it.value,
                  filePath: null,
                  contentType: null,
                  enabled: it.enabled ?? true,
                })),
              },
            })
          }
        />
      );
    }

    case 'graphql':
      return (
        <GraphqlBody
          value={body.value}
          request={request}
          completions={completions}
          onChange={(value) => onChange({ type: 'graphql', value })}
        />
      );

    case 'file':
      return (
        <FileBody
          value={body.value}
          extraVars={extraVars}
          onChange={(value) => onChange({ type: 'file', value })}
        />
      );
  }
}
