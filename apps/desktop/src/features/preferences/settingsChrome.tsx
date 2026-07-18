// Shared building blocks so every Settings tab shares one rhythm: a padded body
// that auto-draws a divider between sections, a titled section header with an
// optional right-aligned action, and a labelled field row.

/** Text input styling shared across settings forms. */
export const settingsInput =
  'min-w-0 flex-1 rounded-control border border-border bg-surface-2 px-2.5 py-1.5 text-xs text-fg placeholder:text-subtle transition-colors focus-visible:border-accent focus-visible:outline-none';

/** Padded tab body; sections after the first get a top divider automatically. */
export function TabBody({ children }: { children: React.ReactNode }) {
  return (
    <div className="p-5 [&>section:not(:first-child)]:mt-6 [&>section:not(:first-child)]:border-t [&>section:not(:first-child)]:border-border [&>section:not(:first-child)]:pt-6">
      {children}
    </div>
  );
}

export function Section({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <header className="flex items-start gap-2">
        <div className="min-w-0">
          <h3 className="text-[13px] font-semibold text-fg">{title}</h3>
          {description && <p className="mt-0.5 text-[11px] text-subtle">{description}</p>}
        </div>
        {action && <div className="ml-auto shrink-0">{action}</div>}
      </header>
      {children}
    </section>
  );
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is passed in as children
    <label className="flex items-center gap-3">
      <span className="w-24 shrink-0 text-[11px] text-muted">{label}</span>
      {children}
    </label>
  );
}
