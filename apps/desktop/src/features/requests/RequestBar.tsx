import { useEffect, useState } from 'react';
import { cn } from '@/design-system/cn';
import { WarningCircleIcon } from '@/design-system/icons';
import { MethodSelect } from '@/design-system/MethodSelect';
import { VarInput } from '@/design-system/VarInput';
import { useI18n } from '@/i18n';
import type { HttpRequest } from '@/ipc';
import { useWorkspace } from '@/stores/workspace';
import { importCurlText, isCurlCommand } from './importCurl';
import { splitMethodPrefix } from './methodPrefix';
import { mergeParamsFromUrl } from './urlParams';
import { urlHint } from './urlValidation';
import { offerVaultRefs } from './vaultify';

export function RequestBar({
  request,
  sending,
  onChange,
  onSend,
  onStop,
}: {
  request: HttpRequest;
  sending: boolean;
  onChange: (next: HttpRequest) => void;
  onSend: () => void;
  onStop: () => void;
}) {
  const t = useI18n((s) => s.t);
  // Advisory only: a quiet hint when the URL is unambiguously malformed, held
  // back ~350ms so it never fires mid-type. Never blocks Send.
  const [hint, setHint] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: t re-derives the hint (urlHint reads the dictionary) on locale change
  useEffect(() => {
    const timer = setTimeout(() => setHint(urlHint(request.url)), 350);
    return () => clearTimeout(timer);
  }, [request.url, t]);

  return (
    <div className="border-b border-border bg-surface">
      <div className="flex items-center gap-2 px-3 py-2.5">
        <MethodSelect
          value={request.method}
          onChange={(method) => onChange({ ...request, method })}
        />

        <VarInput
          type="text"
          value={request.url}
          spellCheck={false}
          autoComplete="off"
          placeholder={t.requests.bar.urlPlaceholder}
          onChange={(raw) => {
            // "GET https://…" pasted or typed in? Split the method off the URL.
            const split = splitMethodPrefix(raw);
            const url = split ? split.url : raw;
            onChange({
              ...request,
              method: split ? split.method : request.method,
              // The params table mirrors the URL's query string, both ways.
              url,
              query: mergeParamsFromUrl(request.query, url),
            });
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onSend();
          }}
          onPaste={(e) => {
            // Paste a curl command anywhere in the URL bar and Relay imports it.
            const text = e.clipboardData.getData('text');
            if (!isCurlCommand(text)) return;
            e.preventDefault();
            void importCurlText(text).then((request) => {
              if (!request) return;
              onChange(request);
              // Known vault values in the import? Offer references — pinned to
              // this request in case another one opens meanwhile.
              const id = useWorkspace.getState().openRequest?.id;
              offerVaultRefs(request, {
                read: () => {
                  const open = useWorkspace.getState().openRequest;
                  return open && open.id === id ? open.request : null;
                },
                write: (r) => useWorkspace.getState().patchOpenRequest(r),
              });
            });
          }}
          className="min-w-0 flex-1"
          inputClassName="w-full rounded-control border border-transparent bg-surface-2 px-3 py-1.5 font-mono text-[13px] text-fg placeholder:text-subtle hover:border-border focus-visible:border-accent"
        />

        {sending ? (
          <button
            type="button"
            onClick={onStop}
            className={cn(
              'shrink-0 rounded-control border border-border bg-surface-2 px-4 py-1.5 text-xs font-semibold text-fg',
              'transition-colors hover:border-border-strong',
            )}
            title={t.requests.bar.stopTitle}
          >
            {t.requests.bar.stop}
          </button>
        ) : (
          <button
            type="button"
            onClick={onSend}
            className={cn(
              'shrink-0 rounded-control bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg',
              'transition-opacity hover:opacity-90',
            )}
            title={t.requests.bar.sendTitle}
          >
            {t.requests.bar.send}
          </button>
        )}
      </div>

      {hint && (
        <div className="flex items-center gap-1.5 px-3 pb-1.5 text-[11px] text-status-client-error">
          <WarningCircleIcon className="size-3.5 shrink-0" />
          <span>{hint}</span>
        </div>
      )}
    </div>
  );
}
