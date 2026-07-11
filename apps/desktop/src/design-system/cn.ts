/**
 * Tiny className joiner. Filters falsy values so conditional classes read
 * cleanly: cn('base', active && 'is-active'). No dependency, no runtime cost
 * worth measuring — deliberately not pulling in clsx/tailwind-merge.
 */
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}
