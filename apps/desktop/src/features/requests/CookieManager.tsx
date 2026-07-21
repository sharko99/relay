import { useCallback, useEffect, useState } from 'react';
import { XIcon } from '@/design-system/icons';
import { OverlayModal } from '@/design-system/OverlayModal';
import { tr, useI18n } from '@/i18n';
import type { CookieInfo } from '@/ipc';
import { commands } from '@/ipc';
import { useUI } from '@/stores/ui';

// The session cookie jar, inspectable: cookies stored by responses this app
// run, grouped by domain. Memory only; quitting clears everything.

function groupByDomain(cookies: CookieInfo[]): [string, CookieInfo[]][] {
  const groups = new Map<string, CookieInfo[]>();
  for (const cookie of cookies) {
    const list = groups.get(cookie.domain) ?? [];
    list.push(cookie);
    groups.set(cookie.domain, list);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function expiryLabel(expires: number | null): string {
  return expires == null ? tr().requests.cookies.session : new Date(expires).toLocaleString();
}

export function CookieManager() {
  const t = useI18n((s) => s.t);
  const closeCookies = useUI((s) => s.closeCookies);
  const [cookies, setCookies] = useState<CookieInfo[]>([]);

  const reload = useCallback(async () => {
    setCookies(await commands.listCookies());
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const remove = async (cookie: CookieInfo) => {
    await commands.deleteCookie(cookie.domain, cookie.path, cookie.name);
    await reload();
  };

  const clearAll = async () => {
    await commands.clearCookies();
    await reload();
  };

  return (
    <OverlayModal
      onClose={closeCookies}
      backdrop="dim"
      panelClassName="flex h-full max-h-[560px] w-full max-w-2xl flex-col overflow-hidden rounded-card border border-border bg-surface shadow-pop"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-3">
        <span className="text-sm font-semibold text-fg">{t.requests.cookies.title}</span>
        <span className="text-[11px] text-subtle">{t.requests.cookies.sessionOnly}</span>
        <div className="ml-auto flex items-center gap-2">
          {cookies.length > 0 && (
            <button
              type="button"
              onClick={() => void clearAll()}
              className="rounded-control px-2 py-1 text-xs text-muted hover:bg-surface-2 hover:text-status-server-error"
            >
              {t.requests.cookies.clearAll}
            </button>
          )}
          <button
            type="button"
            onClick={closeCookies}
            className="flex size-7 items-center justify-center rounded-control text-muted hover:bg-surface-2 hover:text-fg"
          >
            ✕
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {cookies.length === 0 ? (
          <p className="pt-16 text-center text-xs text-subtle">{t.requests.cookies.empty}</p>
        ) : (
          groupByDomain(cookies).map(([domain, list]) => (
            <section key={domain} className="pb-4">
              <h3 className="mb-1 px-1 text-[10px] font-semibold uppercase tracking-wider text-subtle">
                {domain}
              </h3>
              <div className="flex flex-col gap-0.5">
                {list.map((cookie) => (
                  <div
                    key={`${cookie.path}|${cookie.name}`}
                    className="group flex items-baseline gap-2 rounded-control px-2 py-1.5 font-mono text-[11.5px] hover:bg-surface-2"
                  >
                    <span className="shrink-0 text-fg">{cookie.name}</span>
                    <span className="min-w-0 select-text truncate text-muted">{cookie.value}</span>
                    <span className="ml-auto flex shrink-0 items-baseline gap-2 text-[10px] text-subtle">
                      <span>{cookie.path}</span>
                      {cookie.secure && <span>Secure</span>}
                      {cookie.httpOnly && <span>HttpOnly</span>}
                      <span>{expiryLabel(cookie.expires)}</span>
                    </span>
                    <button
                      type="button"
                      title={t.requests.cookies.deleteCookie}
                      onClick={() => void remove(cookie)}
                      className="shrink-0 self-center text-subtle opacity-0 transition-opacity hover:text-status-server-error group-hover:opacity-100"
                    >
                      <XIcon size={11} aria-hidden />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          ))
        )}
      </div>
    </OverlayModal>
  );
}
