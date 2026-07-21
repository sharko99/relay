import { XIcon } from '@/design-system/icons';
import { MethodSelect } from '@/design-system/MethodSelect';
import { OverlayModal } from '@/design-system/OverlayModal';
import { VarInput } from '@/design-system/VarInput';
import { importCurlText, isCurlCommand } from '@/features/requests/importCurl';
import { RequestTabs } from '@/features/requests/RequestTabs';
import { mergeParamsFromUrl } from '@/features/requests/urlParams';
import { offerVaultRefs, stepRequestTarget } from '@/features/requests/vaultify';
import { useI18n } from '@/i18n';
import type { HttpRequest, Step } from '@/ipc';

// Full-width request editor for a routine step — the same Params/Headers/
// Body/Auth surface as a real request, opened by double-clicking the node.

export function StepRequestEditor({
  step,
  suggestions,
  onChange,
  onClose,
}: {
  step: Extract<Step, { kind: 'request' }>;
  /** Step paths / extract vars offered alongside vault keys in `{{…}}`. */
  suggestions: string[];
  onChange: (request: HttpRequest) => void;
  onClose: () => void;
}) {
  const t = useI18n((s) => s.t);
  return (
    <OverlayModal
      onClose={onClose}
      panelClassName="flex h-full max-h-[640px] w-full max-w-[860px] flex-col overflow-hidden rounded-card border border-border bg-surface shadow-pop"
    >
      <header className="flex shrink-0 items-center gap-2.5 border-b border-border px-4 py-2.5">
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-fg">{step.name}</span>
        <span className="font-mono text-[10.5px] text-subtle">{t.routines.editor.refsHint}</span>
        <button
          type="button"
          onClick={onClose}
          title={t.routines.closeEsc}
          className="rounded-control px-2 py-0.5 text-sm text-muted hover:bg-surface-2 hover:text-fg"
        >
          <XIcon size={13} aria-hidden />
        </button>
      </header>

      <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2.5">
        <MethodSelect
          value={step.request.method}
          onChange={(method) => onChange({ ...step.request, method })}
        />
        <VarInput
          value={step.request.url}
          spellCheck={false}
          autoComplete="off"
          placeholder={t.routines.editor.urlPlaceholder}
          extraSuggestions={suggestions}
          onChange={(url) =>
            onChange({
              ...step.request,
              url,
              query: mergeParamsFromUrl(step.request.query, url),
            })
          }
          onPaste={(e) => {
            // Pasting a curl command replaces the whole step request.
            const text = e.clipboardData.getData('text');
            if (!isCurlCommand(text)) return;
            e.preventDefault();
            void importCurlText(text).then((request) => {
              if (!request) return;
              onChange(request);
              offerVaultRefs(request, stepRequestTarget(step.id));
            });
          }}
          className="min-w-0 flex-1"
          inputClassName="w-full rounded-control border border-transparent bg-surface-2 px-3 py-1.5 font-mono text-[13px] text-fg placeholder:text-subtle hover:border-border focus-visible:border-accent"
        />
      </div>

      <div className="min-h-0 flex-1">
        <RequestTabs
          requestId={step.id}
          request={step.request}
          extraVars={suggestions}
          onChange={onChange}
        />
      </div>
    </OverlayModal>
  );
}
