import { cn } from '@/design-system/cn';
import { MethodSelect } from '@/design-system/MethodSelect';
import { VarInput } from '@/design-system/VarInput';
import type { HttpRequest } from '@/ipc';
import { useWorkspace } from '@/stores/workspace';
import { importCurlText, isCurlCommand } from './importCurl';
import { mergeParamsFromUrl } from './urlParams';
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
  return (
    <div className="flex items-center gap-2 border-b border-border bg-surface px-3 py-2.5">
      <MethodSelect
        value={request.method}
        onChange={(method) => onChange({ ...request, method })}
      />

      <VarInput
        type="text"
        value={request.url}
        spellCheck={false}
        autoComplete="off"
        placeholder="https://api.example.com/v1/…  — or paste a curl command"
        onChange={(url) =>
          // The params table mirrors the URL's query string, both ways.
          onChange({ ...request, url, query: mergeParamsFromUrl(request.query, url) })
        }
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
          title="Stop  ⌘."
        >
          Stop
        </button>
      ) : (
        <button
          type="button"
          onClick={onSend}
          className={cn(
            'shrink-0 rounded-control bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg',
            'transition-opacity hover:opacity-90',
          )}
          title="Send  ⌘↵"
        >
          Send
        </button>
      )}
    </div>
  );
}
