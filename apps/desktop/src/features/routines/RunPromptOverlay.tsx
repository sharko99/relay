import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/design-system/cn';
import { useI18n } from '@/i18n';
import type { InputReply, RunPrompt } from '@/ipc';
import { useRun } from '@/stores/run';

/**
 * Shown when a `select` / `prompt` step pauses the run for an operator answer.
 * Escape is intentionally NOT trapped — a bare Escape belongs to the run system
 * and cancels the run (see the App keymap), which also dismisses this overlay.
 */
export function RunPromptOverlay() {
  const prompt = useRun((s) => s.pendingPrompt);
  const submit = useRun((s) => s.submitInput);
  if (!prompt) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-sm">
      <PromptCard key={prompt.stepId} prompt={prompt} onSubmit={submit} />
    </div>,
    document.body,
  );
}

function PromptCard({
  prompt,
  onSubmit,
}: {
  prompt: RunPrompt;
  onSubmit: (r: InputReply) => void;
}) {
  return prompt.kind === 'select' ? (
    <SelectCard prompt={prompt} onSubmit={onSubmit} />
  ) : (
    <AskCard prompt={prompt} onSubmit={onSubmit} />
  );
}

function Shell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  const t = useI18n((s) => s.t);
  return (
    <div className="w-[420px] max-w-full overflow-hidden rounded-card border border-border bg-surface shadow-pop">
      <div className="border-b border-border px-4 py-3">
        <p className="text-[13px] font-semibold text-fg">{title}</p>
        <p className="text-[11px] text-subtle">{subtitle}</p>
      </div>
      {children}
      <div className="border-t border-border px-4 py-2 text-[10.5px] text-subtle">
        <Kbd>↵</Kbd> {t.routines.prompts.toConfirm} · <Kbd>Esc</Kbd>{' '}
        {t.routines.prompts.toCancelRun}
      </div>
    </div>
  );
}

function SelectCard({
  prompt,
  onSubmit,
}: {
  prompt: RunPrompt;
  onSubmit: (r: InputReply) => void;
}) {
  const t = useI18n((s) => s.t);
  const firstRef = useRef<HTMLButtonElement>(null);
  // Focus the first option so ↑/↓ (native focus traversal) and ↵ work at once.
  useEffect(() => firstRef.current?.focus(), []);
  return (
    <Shell title={prompt.title} subtitle={t.routines.prompts.pickOne}>
      <div className="max-h-[50vh] overflow-auto p-1.5">
        {prompt.options.map((opt, i) => (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: options are positional; the index is the identity
            key={i}
            ref={i === 0 ? firstRef : undefined}
            type="button"
            onClick={() => onSubmit({ index: i, text: null })}
            className={cn(
              'block w-full truncate rounded-control px-2.5 py-1.5 text-left text-[13px] text-muted',
              'hover:bg-surface-2 focus:bg-accent-soft focus:text-fg focus:outline-none',
            )}
          >
            {opt || <span className="text-subtle">{t.routines.prompts.empty}</span>}
          </button>
        ))}
      </div>
    </Shell>
  );
}

function AskCard({ prompt, onSubmit }: { prompt: RunPrompt; onSubmit: (r: InputReply) => void }) {
  const t = useI18n((s) => s.t);
  const [text, setText] = useState(prompt.default);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <Shell title={prompt.title} subtitle={prompt.label || t.routines.prompts.enterValue}>
      <div className="flex items-center gap-2 p-3">
        <input
          ref={ref}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onSubmit({ index: null, text });
            }
          }}
          className="min-w-0 flex-1 rounded-control border border-border bg-surface-2 px-2.5 py-2 text-[13px] text-fg focus-visible:border-accent"
        />
        <button
          type="button"
          onClick={() => onSubmit({ index: null, text })}
          className="shrink-0 rounded-control bg-accent px-3 py-2 text-[12px] font-semibold text-accent-fg hover:opacity-90"
        >
          {t.common.confirm}
        </button>
      </div>
    </Shell>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="rounded border border-border bg-surface-2 px-1 py-0.5 font-mono text-[10px] text-muted">
      {children}
    </kbd>
  );
}
