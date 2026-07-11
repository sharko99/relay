import { EnvSelector } from '@/features/environments/EnvSelector';
import { WebhookButton } from '@/features/webhook/WebhookButton';

/**
 * The macOS overlay title bar — a `data-tauri-drag-region` strip so the window
 * drags from here (WKWebView ignores `-webkit-app-region`). Interactive controls
 * opt out simply by being their own elements — Tauri drags only when the click
 * target itself carries the attribute. Left padding clears the traffic lights
 * positioned by `tauri.conf.json`; the app name lives in the sidebar, so the bar
 * stays clean. The empty middle is the drag handle.
 */
export function TitleBar() {
  return (
    <header
      data-tauri-drag-region
      className="drag-region flex h-11 shrink-0 items-center justify-end gap-2 border-b border-border bg-surface pl-[78px] pr-3"
    >
      <WebhookButton />
      <EnvSelector />
    </header>
  );
}
