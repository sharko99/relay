import { CaretDownIcon } from '@/design-system/icons';
import { cn } from './cn';
import { methodColor } from './MethodBadge';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

/** The HTTP-method dropdown, method-colored — shared by the request bar and the
 *  routine step editor. */
export function MethodSelect({
  value,
  onChange,
}: {
  value: string;
  onChange: (method: string) => void;
}) {
  return (
    <div className="relative">
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          'cursor-pointer appearance-none rounded-control bg-surface-2 py-1.5 pl-2.5 pr-7 font-mono text-xs font-semibold',
          'border border-transparent hover:border-border focus-visible:border-accent',
          methodColor(value),
        )}
      >
        {METHODS.map((m) => (
          <option key={m} value={m} className="text-fg">
            {m}
          </option>
        ))}
      </select>
      <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-subtle">
        <CaretDownIcon size={9} aria-hidden />
      </span>
    </div>
  );
}
