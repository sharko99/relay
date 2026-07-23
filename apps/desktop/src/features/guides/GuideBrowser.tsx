import { CaretRightIcon } from '@/design-system/icons';
import { useI18n } from '@/i18n';
import { useGuides } from '@/stores/guides';
import { CATEGORIES, type Guide } from './content';
import { localizedCategoryLabel, localizedGuidesByCategory } from './localized';

// The browsable catalog shown in Settings > Help: every guide grouped by
// category. Clicking one opens the guide modal on top.

export function GuideBrowser() {
  const open = useGuides((s) => s.open);
  const locale = useI18n((s) => s.locale);

  return (
    <div className="p-5">
      {CATEGORIES.map((category) => {
        const guides = localizedGuidesByCategory(category.id, locale);
        if (guides.length === 0) return null;
        return (
          <section key={category.id} className="mb-6 last:mb-0">
            <div className="mb-2 flex items-center gap-2">
              <category.Icon className="size-3.5 text-subtle" />
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-subtle">
                {localizedCategoryLabel(category.id, locale)}
              </h3>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {guides.map((guide) => (
                <GuideCard key={guide.id} guide={guide} onOpen={() => open(guide.id)} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function GuideCard({ guide, onOpen }: { guide: Guide; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group flex items-center gap-2 rounded-control border border-border bg-surface-2 px-3 py-2.5 text-left hover:border-accent"
    >
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium text-fg">{guide.title}</p>
        <p className="truncate text-[11px] text-subtle">{guide.summary}</p>
      </div>
      <CaretRightIcon className="size-4 shrink-0 text-subtle transition-colors group-hover:text-fg" />
    </button>
  );
}
