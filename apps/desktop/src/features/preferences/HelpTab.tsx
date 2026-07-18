import { QuestionCircleIcon } from '@/design-system/icons';

// Placeholder — documentation and guides land here later.
export function HelpTab() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-10 text-center">
      <QuestionCircleIcon className="size-8 text-subtle" />
      <div>
        <p className="text-sm font-medium text-fg">Help & resources</p>
        <p className="mt-1 max-w-xs text-xs text-subtle">
          Documentation and guides are coming. Press ⌘K to browse every command.
        </p>
      </div>
    </div>
  );
}
