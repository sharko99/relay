import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GlobeIcon } from '@/design-system/icons';
import { useConsumeEscape } from '@/design-system/useConsumeEscape';
import { DNS_PRESETS, presetForIp } from './dnsPresets';

// A DNS server field: type an IP directly, or focus to pick a public preset
// (each shown with its brand mark). The value is always a bare server IP; the
// presets are quick-fills.

export function DnsCombobox({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);

  const measure = useCallback(() => {
    if (inputRef.current) setRect(inputRef.current.getBoundingClientRect());
  }, []);

  // Track the input's position while the dropdown is open (the modal scrolls).
  useEffect(() => {
    if (!open) return;
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, measure]);

  const pick = (ip: string) => {
    onChange(ip);
    setOpen(false);
    inputRef.current?.blur();
  };

  const match = presetForIp(value);
  const Logo = match?.Logo;

  return (
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-2 rounded-control border border-border bg-surface-2 px-2 py-1 focus-within:border-accent">
        {Logo ? (
          <Logo className="size-3.5 shrink-0" />
        ) : (
          <GlobeIcon className="size-3.5 shrink-0 text-subtle" />
        )}
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => setOpen(true)}
          // Delay so a preset click lands before the dropdown unmounts.
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          placeholder="1.1.1.1"
          spellCheck={false}
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent text-xs text-fg placeholder:text-subtle focus-visible:outline-none"
        />
      </div>

      {open && rect && <PresetDropdown rect={rect} onClose={() => setOpen(false)} onPick={pick} />}
    </div>
  );
}

// Rendered only while open, so its Escape handler sits topmost on the shared
// stack: Escape closes the dropdown first, leaving the settings modal open.
function PresetDropdown({
  rect,
  onClose,
  onPick,
}: {
  rect: DOMRect;
  onClose: () => void;
  onPick: (ip: string) => void;
}) {
  useConsumeEscape(onClose);
  return createPortal(
    <div
      className="fixed z-50 overflow-hidden rounded-control border border-border bg-surface shadow-pop"
      style={{ top: rect.bottom + 4, left: rect.left, width: rect.width }}
    >
      {DNS_PRESETS.map((preset) => (
        <button
          key={preset.ip}
          type="button"
          // Keep focus on the input so the click fires before blur closes us.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(preset.ip)}
          className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs text-fg hover:bg-surface-2"
        >
          <preset.Logo className="size-4 shrink-0" />
          <span className="font-medium">{preset.name}</span>
          <span className="ml-auto font-mono text-[11px] text-muted">{preset.ip}</span>
        </button>
      ))}
    </div>,
    document.body,
  );
}
