import {
  autocompletion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language';
import { EditorState, type Extension, Transaction } from '@codemirror/state';
import {
  placeholder as cmPlaceholder,
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  lineNumbers,
  MatchDecorator,
  tooltips,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import {
  completion as gqlCompletion,
  stateExtensions as gqlStateExtensions,
  updateSchema as gqlUpdateSchema,
  graphqlLanguage,
  graphqlLanguageSupport,
} from 'cm6-graphql';
import type { GraphQLSchema } from 'graphql';
import { useEffect, useRef, useState } from 'react';
import { revealActiveSecret } from '@/stores/vaults';
import { RefPeekPopover, type RefPeekResult } from './RefPeek';

/** Syntax colors mapped onto Relay's semantic tokens (theme-reactive via CSS vars). */
const highlight = HighlightStyle.define([
  { tag: [t.propertyName], color: 'var(--fg)' },
  { tag: [t.string], color: 'var(--method-get)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--accent)' },
  { tag: [t.keyword], color: 'var(--method-patch)' },
  { tag: [t.punctuation, t.separator], color: 'var(--fg-subtle)' },
  { tag: [t.invalid], color: 'var(--status-server-error)' },
]);

const theme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '12.5px',
    color: 'var(--fg)',
    backgroundColor: 'transparent',
  },
  '.cm-content': {
    fontFamily: 'var(--font-mono)',
    padding: '8px 0',
  },
  '.cm-gutters': {
    backgroundColor: 'transparent',
    color: 'var(--fg-subtle)',
    border: 'none',
  },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'transparent' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': {
    backgroundColor: 'var(--accent-soft)',
  },
  '.cm-scroller': { overflow: 'auto' },
  // A `{{reference}}` that resolves against the known names.
  '.cm-var-resolved': {
    color: 'var(--accent)',
    backgroundColor: 'var(--accent-soft)',
    borderRadius: '3px',
  },
  // Autocomplete tooltip, themed to the design system (the CodeMirror
  // default is a light panel that clashes with the dark theme).
  '.cm-tooltip': {
    backgroundColor: 'var(--surface)',
    border: '1px solid var(--border)',
    borderRadius: '7px',
    boxShadow: 'var(--shadow-pop)',
    color: 'var(--fg)',
    overflow: 'hidden',
    zIndex: '60', // above the step-editor overlay (z-40)
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': {
    fontFamily: 'var(--font-mono)',
    fontSize: '11.5px',
    maxHeight: '13em',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': {
    padding: '3px 8px',
    color: 'var(--fg-muted)',
    display: 'flex',
    alignItems: 'center',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--accent-soft)',
    color: 'var(--fg)',
  },
  '.cm-completionLabel': { flex: '1', minWidth: '0' },
  '.cm-completionMatchedText': {
    textDecoration: 'none',
    color: 'var(--accent)',
    fontWeight: '600',
  },
  '.cm-completionDetail': {
    fontStyle: 'normal',
    fontSize: '8.5px',
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
    color: 'var(--fg-subtle)',
    backgroundColor: 'var(--surface-3)',
    borderRadius: '999px',
    padding: '1px 5px',
    marginLeft: '12px',
  },
});

/** Colorize `{{name}}` tokens whose name resolves — Postman-style feedback. */
function varHighlighter(source: () => VarCompletion[]) {
  const resolvedMark = Decoration.mark({ class: 'cm-var-resolved' });
  const decorator = new MatchDecorator({
    // `:` appears in real-world JSON keys (`hydra:member`) — keep in sync
    // with the completion matcher below, VarInput, and deps.ts.
    regexp: /\{\{\s*([\w.$:@-]+)\s*\}\}/g,
    decoration: (m) => (source().some((item) => item.label === m[1]) ? resolvedMark : null),
  });
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = decorator.createDeco(view);
      }
      update(update: ViewUpdate) {
        this.decorations = decorator.updateDeco(update, this.decorations);
      }
    },
    { decorations: (v) => v.decorations },
  );
}

/** A `{{…}}` completion entry; `detail` renders as a small badge (vault/step…). */
export interface VarCompletion {
  label: string;
  detail?: string;
}

/** `{{…}}` reference completion, fed by a live source of names. */
function varCompletion(source: () => VarCompletion[]) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const match = ctx.matchBefore(/\{\{[\w.$:@-]*/);
    if (!match) return null;
    return {
      from: match.from + 2,
      options: source().map((item) => ({
        label: item.label,
        detail: item.detail,
        type: 'variable',
        apply: `${item.label}}}`,
      })),
      validFor: /^[\w.$:@-]*$/,
    };
  };
}

export function CodeEditor({
  value,
  onChange,
  language = 'json',
  placeholder,
  readOnly = false,
  completions,
  peek,
  graphqlSchema,
}: {
  value: string;
  onChange?: (value: string) => void;
  language?: 'json' | 'text' | 'graphql';
  placeholder?: string;
  readOnly?: boolean;
  /** Names offered when typing `{{` (vault keys, step paths…). */
  completions?: () => VarCompletion[];
  /** Resolver behind ⌘-click on a `{{reference}}` (the peek tooltip). */
  peek?: (path: string) => RefPeekResult;
  /** GraphQL schema for field/argument completion (language === 'graphql').
   *  Arrives async after introspection; pushed into the live editor. */
  graphqlSchema?: GraphQLSchema | null;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const completionsRef = useRef(completions);
  completionsRef.current = completions;
  const schemaRef = useRef(graphqlSchema);
  schemaRef.current = graphqlSchema;
  const [peeking, setPeeking] = useState<{
    path: string;
    anchor: { left: number; right: number; top: number; bottom: number };
  } | null>(null);

  // Create the editor once; keep it alive across renders — value sync happens
  // in the effect below, live completions/peek callbacks flow through refs.
  // biome-ignore lint/correctness/useExhaustiveDependencies: one-time editor setup
  useEffect(() => {
    if (!host.current) return;

    const extensions: Extension[] = [
      lineNumbers(),
      history(),
      indentOnInput(),
      bracketMatching(),
      syntaxHighlighting(highlight),
      keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
      theme,
      EditorView.lineWrapping,
      EditorState.readOnly.of(readOnly),
      EditorView.updateListener.of((u) => {
        // Only surface edits the user made; programmatic value syncs below are
        // marked remote so they don't echo back as onChange.
        const userEdit = u.transactions.some((tr) => !tr.annotation(Transaction.remote));
        if (u.docChanged && userEdit) onChangeRef.current?.(u.state.doc.toString());
        if (u.docChanged) setPeeking(null); // anchor text may have moved
      }),
    ];
    if (peek) {
      extensions.push(
        EditorView.domEventHandlers({
          mousedown: (e, v) => {
            if (!(e.metaKey || e.ctrlKey) || e.button !== 0) return false;
            const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
            if (pos == null) return false;
            const line = v.state.doc.lineAt(pos);
            for (const m of line.text.matchAll(/\{\{\s*([\w.$:@-]+)\s*\}\}/g)) {
              const from = line.from + (m.index ?? 0);
              const to = from + m[0].length;
              if (pos < from || pos > to) continue;
              const a = v.coordsAtPos(from);
              const b = v.coordsAtPos(to) ?? a;
              if (!a || !b) return false;
              setPeeking({
                path: m[1],
                anchor: { left: a.left, right: b.right, top: a.top, bottom: b.bottom },
              });
              e.preventDefault();
              return true;
            }
            return false;
          },
        }),
      );
    }
    if (language === 'json') extensions.push(json());
    else if (language === 'graphql') {
      // Language + schema state (seeded now, updated async via updateSchema)
      // + cm6-graphql's schema-driven completion (registered as language data).
      extensions.push(
        graphqlLanguageSupport(),
        gqlStateExtensions(schemaRef.current ?? undefined),
        gqlCompletion,
      );
    }
    if (placeholder) extensions.push(cmPlaceholder(placeholder));
    if (completions) {
      const varSource = varCompletion(() => completionsRef.current?.() ?? []);
      if (language === 'graphql') {
        // Both sources register as language data so a default autocompletion
        // merges cm6-graphql's field completion with `{{ref}}` completion —
        // an `override` would suppress one of them.
        extensions.push(
          graphqlLanguage.data.of({ autocomplete: varSource }),
          autocompletion({ icons: false }),
        );
      } else {
        extensions.push(autocompletion({ override: [varSource], icons: false }));
      }
      extensions.push(
        varHighlighter(() => completionsRef.current?.() ?? []),
        // Render the tooltip at the body, fixed — editors live inside
        // overflow/height-capped containers that would clip it.
        tooltips({ position: 'fixed', parent: document.body }),
      );
    }

    const state = EditorState.create({ doc: value, extensions });
    const editor = new EditorView({ state, parent: host.current });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
  }, [language, readOnly]);

  // Reflect external value changes without clobbering the cursor mid-typing.
  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const current = editor.state.doc.toString();
    if (current !== value) {
      editor.dispatch({
        changes: { from: 0, to: current.length, insert: value },
        annotations: Transaction.remote.of(true),
      });
    }
  }, [value]);

  // Push a freshly-introspected GraphQL schema into the live editor.
  useEffect(() => {
    if (language !== 'graphql' || !view.current) return;
    gqlUpdateSchema(view.current, graphqlSchema ?? undefined);
  }, [graphqlSchema, language]);

  return (
    <>
      <div ref={host} className="h-full min-h-0 overflow-hidden" />
      {peeking && peek && (
        <RefPeekPopover
          path={peeking.path}
          result={peek(peeking.path)}
          anchor={peeking.anchor}
          onClose={() => setPeeking(null)}
          onReveal={revealActiveSecret}
        />
      )}
    </>
  );
}
