import { buildClientSchema, type GraphQLSchema, type IntrospectionQuery } from 'graphql';
import { create } from 'zustand';
import { tr } from '@/i18n';
import type { HttpRequest } from '@/ipc';
import { commands, unwrap } from '@/ipc';
import { activeEnv } from './vaults';

// GraphQL schema cache for editor autocomplete, keyed by the request's URL.
// The schema is editor-only — never persisted, never sent at request time.
// Introspection reuses the real Rust send pipeline (auth, vault {{refs}}, TLS).

export type SchemaStatus = 'idle' | 'loading' | 'loaded' | 'error';

interface Entry {
  status: SchemaStatus;
  schema: GraphQLSchema | null;
  error: string | null;
}

interface GraphqlState {
  byUrl: Record<string, Entry>;
  /** Fetch (or re-fetch) the schema for a request's endpoint. */
  fetchSchema: (request: HttpRequest, force?: boolean) => Promise<void>;
}

const EMPTY: Entry = { status: 'idle', schema: null, error: null };

export const useGraphqlSchema = create<GraphqlState>((set, get) => ({
  byUrl: {},

  fetchSchema: async (request, force = false) => {
    const url = request.url.trim();
    if (url === '') return;
    const existing = get().byUrl[url];
    // Don't re-introspect a loaded/in-flight endpoint unless asked.
    if (!force && existing && existing.status !== 'idle' && existing.status !== 'error') return;

    set((s) => ({ byUrl: { ...s.byUrl, [url]: { ...EMPTY, status: 'loading' } } }));
    try {
      const raw = unwrap(await commands.introspectGraphql(request, activeEnv()));
      const parsed = JSON.parse(raw) as { data?: IntrospectionQuery; errors?: unknown };
      if (!parsed.data) throw new Error(tr().requests.graphql.noSchemaReturned);
      const schema = buildClientSchema(parsed.data);
      set((s) => ({ byUrl: { ...s.byUrl, [url]: { status: 'loaded', schema, error: null } } }));
    } catch (e) {
      set((s) => ({
        byUrl: {
          ...s.byUrl,
          [url]: {
            status: 'error',
            schema: null,
            error: e instanceof Error ? e.message : String(e),
          },
        },
      }));
    }
  },
}));
