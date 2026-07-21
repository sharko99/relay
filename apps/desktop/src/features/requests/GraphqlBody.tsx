import { useEffect, useRef } from 'react';
import { CodeEditor } from '@/design-system/CodeEditor';
import { RefreshIcon } from '@/design-system/icons';
import { useI18n } from '@/i18n';
import type { HttpRequest, RequestBody } from '@/ipc';
import { useGraphqlSchema } from '@/stores/graphql';
import { peekActiveRef } from '@/stores/refPeek';

type GraphqlValue = Extract<RequestBody, { type: 'graphql' }>['value'];
type Completions = () => { label: string; detail: string }[];

/**
 * GraphQL body editor: a schema-aware query pane and a variables (JSON) pane,
 * sent as a JSON POST `{"query":…,"variables":…}`. The schema for autocomplete
 * is introspected from the endpoint (cached per URL) and pushed into the query
 * editor; `{{references}}` completion works alongside it.
 */
export function GraphqlBody({
  value,
  request,
  completions,
  onChange,
}: {
  value: GraphqlValue;
  request: HttpRequest;
  completions: Completions;
  onChange: (value: GraphqlValue) => void;
}) {
  const t = useI18n((s) => s.t);
  const url = request.url.trim();
  const entry = useGraphqlSchema((s) => s.byUrl[url]);
  const fetchSchema = useGraphqlSchema((s) => s.fetchSchema);
  const requestRef = useRef(request);
  requestRef.current = request;

  // Introspect once per endpoint when the query pane first opens on a real URL.
  // Keyed on `url` only — editing the query mustn't re-trigger; `fetchSchema`
  // no-ops when the endpoint is already loaded/in-flight.
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional url-only trigger
  useEffect(() => {
    if (url !== '') void fetchSchema(requestRef.current);
  }, [url]);

  // `overflow-hidden` on the root is the hard stop: two stacked editors are the
  // only body kind that nests editors in a flex column, and if a percentage
  // height fails to resolve in WKWebView the editors must clip here, never push
  // the request pane (and the whole app) taller. min-h-0 lets the panes shrink.
  return (
    <div className="flex h-full min-h-0 flex-col gap-2 overflow-hidden">
      <div className="flex shrink-0 items-center justify-between">
        <span className="text-[11px] font-medium uppercase tracking-wide text-subtle">
          {t.requests.graphql.query}
        </span>
        <SchemaStatus url={url} onRefresh={() => void fetchSchema(request, true)} />
      </div>
      <div className="min-h-0 flex-[3] overflow-hidden">
        <CodeEditor
          language="graphql"
          value={value.query}
          placeholder={'query {\n  \n}'}
          completions={completions}
          peek={peekActiveRef}
          graphqlSchema={entry?.schema ?? null}
          onChange={(query) => onChange({ ...value, query })}
        />
      </div>
      <div className="flex min-h-0 flex-[2] flex-col overflow-hidden">
        <div className="shrink-0 pb-1 text-[11px] font-medium uppercase tracking-wide text-subtle">
          {t.requests.graphql.variables}
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          <CodeEditor
            language="json"
            value={value.variables}
            placeholder={'{\n  "id": "value"\n}'}
            completions={completions}
            peek={peekActiveRef}
            onChange={(variables) => onChange({ ...value, variables })}
          />
        </div>
      </div>
    </div>
  );
}

function SchemaStatus({ url, onRefresh }: { url: string; onRefresh: () => void }) {
  const t = useI18n((s) => s.t);
  const entry = useGraphqlSchema((s) => s.byUrl[url]);
  if (url === '')
    return <span className="text-[11px] text-subtle">{t.requests.graphql.setUrl}</span>;

  const label =
    entry?.status === 'loading'
      ? t.requests.graphql.loading
      : entry?.status === 'loaded'
        ? t.requests.graphql.loaded
        : entry?.status === 'error'
          ? t.requests.graphql.unavailable
          : t.requests.graphql.none;
  const tone = entry?.status === 'error' ? 'text-status-client-error' : 'text-subtle';

  return (
    <div className="flex items-center gap-1.5">
      <span className={`text-[11px] ${tone}`} title={entry?.error ?? undefined}>
        {label}
      </span>
      <button
        type="button"
        title={t.requests.graphql.refresh}
        disabled={entry?.status === 'loading'}
        onClick={onRefresh}
        className="flex size-5 items-center justify-center rounded-control text-subtle hover:bg-surface-2 hover:text-fg disabled:opacity-50"
      >
        <RefreshIcon size={12} aria-hidden />
      </button>
    </div>
  );
}
