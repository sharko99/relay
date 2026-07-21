import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface Doc {
  title: string;
  description: string;
  section: string;
  slug: string;
  body: string;
}

interface Hit extends Doc {
  score: number;
  snippet: string;
}

function scoreDoc(doc: Doc, terms: string[]): { score: number; snippet: string } {
  const title = doc.title.toLowerCase();
  const desc = doc.description.toLowerCase();
  const body = doc.body.toLowerCase();
  let score = 0;
  let snippet = doc.description;

  for (const term of terms) {
    if (title === term) score += 100;
    else if (title.startsWith(term)) score += 60;
    else if (title.includes(term)) score += 40;

    if (desc.includes(term)) score += 12;

    const at = body.indexOf(term);
    if (at !== -1) {
      score += 6;
      if (!doc.description) {
        const start = Math.max(0, at - 40);
        snippet = `${start > 0 ? '…' : ''}${doc.body.slice(start, at + 80).trim()}…`;
      }
    }
  }
  // Every term must appear somewhere, or it is not a hit.
  const matchesAll = terms.every((t) => title.includes(t) || desc.includes(t) || body.includes(t));
  return { score: matchesAll ? score : 0, snippet };
}

export default function Search() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    if (docs) return;
    try {
      const res = await fetch('/search.json');
      setDocs(await res.json());
    } catch {
      setDocs([]);
    }
  }, [docs]);

  const openSearch = useCallback(() => {
    setOpen(true);
    void load();
  }, [load]);

  // ⌘K / Ctrl-K anywhere; "/" when not typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((o) => !o);
        void load();
      } else if (
        e.key === '/' &&
        !open &&
        !/^(INPUT|TEXTAREA)$/.test((e.target as HTMLElement)?.tagName ?? '')
      ) {
        e.preventDefault();
        openSearch();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, load, openSearch]);

  useEffect(() => {
    if (open) {
      setActive(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    } else {
      setQuery('');
    }
  }, [open]);

  const hits = useMemo<Hit[]>(() => {
    if (!docs || !query.trim()) return [];
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    return docs
      .map((d) => {
        const { score, snippet } = scoreDoc(d, terms);
        return { ...d, score, snippet };
      })
      .filter((h) => h.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8);
  }, [docs, query]);

  useEffect(() => {
    setActive(0);
  }, []);

  const go = (slug: string) => {
    setOpen(false);
    window.location.href = slug;
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, hits.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter' && hits[active]) {
      e.preventDefault();
      go(hits[active].slug);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={openSearch}
        className="group flex h-9 w-full items-center gap-2 rounded-control border border-border bg-surface-2 px-2.5 text-sm text-subtle transition-colors hover:border-border-strong sm:w-56"
      >
        <SearchIcon />
        <span className="flex-1 text-left">Search</span>
        <kbd className="hidden rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted sm:inline">
          ⌘K
        </kbd>
      </button>

      {/*
        Portal to <body>: the header's backdrop-blur makes it the containing
        block for fixed descendants, which would clamp inset-0 to the header.
      */}
      {open &&
        createPortal(
          // biome-ignore lint/a11y/noStaticElementInteractions: backdrop dismissal
          // biome-ignore lint/a11y/useKeyWithClickEvents: Escape handled on the input
          <div
            className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 px-4 pt-[12vh] backdrop-blur-sm"
            onClick={() => setOpen(false)}
          >
            {/* biome-ignore lint/a11y/noStaticElementInteractions: swallow inner clicks */}
            {/* biome-ignore lint/a11y/useKeyWithClickEvents: interactive children handle keys */}
            <div
              className="w-full max-w-xl overflow-hidden rounded-card border border-border bg-surface shadow-pop"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-2.5 border-b border-border px-3.5">
                <SearchIcon />
                <input
                  ref={inputRef}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={onKeyDown}
                  placeholder="Search the docs"
                  className="h-12 flex-1 bg-transparent text-[15px] text-fg outline-none placeholder:text-subtle"
                  // biome-ignore lint/a11y/noAutofocus: expected for a search palette
                  autoFocus
                />
                <kbd className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-subtle">
                  Esc
                </kbd>
              </div>

              <div ref={listRef} className="max-h-[52vh] overflow-y-auto p-1.5">
                {query.trim() === '' ? (
                  <p className="px-3 py-6 text-center text-sm text-subtle">
                    Type to search across the documentation.
                  </p>
                ) : hits.length === 0 ? (
                  <p className="px-3 py-6 text-center text-sm text-subtle">
                    No matches for "{query}".
                  </p>
                ) : (
                  hits.map((hit, i) => (
                    <button
                      type="button"
                      key={hit.slug}
                      onMouseEnter={() => setActive(i)}
                      onClick={() => go(hit.slug)}
                      className={`flex w-full flex-col gap-0.5 rounded-control px-3 py-2 text-left transition-colors ${
                        i === active ? 'bg-accent-soft' : 'hover:bg-surface-2'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <span className="text-[10px] font-medium uppercase tracking-wider text-subtle">
                          {hit.section}
                        </span>
                      </span>
                      <span className="text-sm font-medium text-fg">{hit.title}</span>
                      {hit.snippet && (
                        <span className="line-clamp-1 text-xs text-muted">{hit.snippet}</span>
                      )}
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

function SearchIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="shrink-0 text-subtle"
    >
      <circle cx="11" cy="11" r="7" stroke="currentColor" stroke-width="1.8" />
      <path d="m20 20-3.2-3.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
    </svg>
  );
}
