import { useState } from 'react';

/**
 * Copy a `{{reference}}` (or a raw value) to the clipboard with a short-lived
 * "copied" flash. `copied` holds the label to surface (the ref text, or
 * `'raw value'`) or null when nothing was copied recently.
 */
export function useCopyRef() {
  const [copied, setCopied] = useState<string | null>(null);
  const flash = (label: string) => {
    setCopied(label);
    setTimeout(() => setCopied(null), 1800);
  };
  const copyRef = (path: string) => {
    const ref = `{{${path}}}`;
    void navigator.clipboard.writeText(ref).catch(() => {});
    flash(ref);
  };
  const copyValue = (text: string) => {
    void navigator.clipboard.writeText(text).catch(() => {});
    flash('raw value');
  };
  return { copied, copyRef, copyValue };
}
