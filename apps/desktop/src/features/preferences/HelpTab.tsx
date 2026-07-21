import { GuideBrowser } from '@/features/guides/GuideBrowser';

// The Help tab: the browsable guide catalog. Guides also auto-open on first use
// and live in the native Help menu.
export function HelpTab() {
  return <GuideBrowser />;
}
