import { useEffect, useRef } from 'react';

/**
 * The inline-rename field. Mounts focused with its text selected so the user
 * can type a name immediately — the Things-3 "new item is already editable"
 * feel. Enter / blur commit; Escape cancels.
 */
export function InlineNameInput({
  initialValue,
  onCommit,
  onCancel,
}: {
  initialValue: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const committed = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.select();
  }, []);

  const commit = () => {
    if (committed.current) return;
    committed.current = true;
    onCommit(ref.current?.value ?? initialValue);
  };

  return (
    <input
      ref={ref}
      defaultValue={initialValue}
      spellCheck={false}
      autoComplete="off"
      className="min-w-0 flex-1 select-text rounded-[5px] border border-accent bg-surface px-1 py-0.5 text-[13px] text-fg outline-none"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          committed.current = true;
          onCancel();
        }
      }}
      onBlur={commit}
    />
  );
}
