import type { ComponentType, ReactNode } from 'react';
import { cn } from '@/design-system/cn';
import {
  BracketsCurlyIcon,
  CaretRightIcon,
  FileIcon,
  FlowArrowIcon,
  GitBranchIcon,
  GlobeIcon,
  KeyboardIcon,
  ListChecksIcon,
  LockOpenIcon,
  LockSimpleIcon,
  MagnifyingGlassIcon,
  PlayIcon,
  VaultIcon,
  WebhookIcon,
} from '@/design-system/icons';
import { categoryIcon, guideById } from './content';

// Guide illustrations: small, stylized mock-ups of the real UI, built from the
// app's design tokens, floated over a gradient in GuideHero. They suggest a
// feature at a glance without needing screenshots. One per guide id, with a
// category-icon fallback.

// --- primitives ----------------------------------------------------------
// Exported ones are also composed into docs banners by scripts/banners.

/** A floating mini panel that reads as a slice of the app. */
export function Panel({
  icon: Icon,
  title,
  children,
}: {
  icon?: ComponentType<{ className?: string }>;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="w-[84%] max-w-[380px] overflow-hidden rounded-card border border-border/70 bg-surface/95 shadow-pop backdrop-blur-sm">
      <div className="flex items-center gap-1.5 border-b border-border/60 px-2.5 py-1.5">
        {Icon && <Icon className="size-3 text-accent" />}
        <span className="text-[9.5px] font-semibold text-fg">{title}</span>
      </div>
      <div className="space-y-1.5 p-2.5">{children}</div>
    </div>
  );
}

const METHOD_COLOR: Record<string, string> = {
  GET: 'text-method-get',
  POST: 'text-method-post',
  PUT: 'text-method-put',
  PATCH: 'text-method-patch',
  DELETE: 'text-method-delete',
};

export function Method({ m }: { m: string }) {
  return (
    <span
      className={cn(
        'text-[9px] font-bold uppercase tracking-wide',
        METHOD_COLOR[m] ?? 'text-muted',
      )}
    >
      {m}
    </span>
  );
}

/** An input-like bar. */
export function Bar({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'flex items-center gap-1.5 rounded-control border border-border bg-surface-2 px-2 py-1',
        className,
      )}
    >
      {children}
    </div>
  );
}

/** A `{{reference}}` token. */
export function Token({ text }: { text: string }) {
  return (
    <span className="rounded bg-accent-soft px-1 py-0.5 font-mono text-[8.5px] text-accent">
      {text}
    </span>
  );
}

export function Dots() {
  return <span className="font-mono text-[9px] tracking-widest text-fg">•••••</span>;
}

/** A skeleton line for filler content. */
function Line({ w, className }: { w: string; className?: string }) {
  return <div className={cn('h-1 rounded-full bg-border', className)} style={{ width: w }} />;
}

function Kbd({ children }: { children: ReactNode }) {
  return (
    <span className="rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[9px] text-muted">
      {children}
    </span>
  );
}

export function Tag({ label }: { label: string }) {
  return (
    <span className="rounded bg-surface-3 px-1.5 py-0.5 text-[8.5px] text-muted">{label}</span>
  );
}

/** key = value (or masked secret). */
export function KV({ k, v, secret }: { k: string; v?: string; secret?: boolean }) {
  return (
    <div className="flex items-center gap-2 text-[9.5px]">
      <span className="w-16 shrink-0 truncate font-mono text-muted">{k}</span>
      {secret ? <Dots /> : <span className="truncate font-mono text-fg">{v}</span>}
    </div>
  );
}

const STATE_DOT: Record<string, string> = {
  ok: 'bg-status-success',
  run: 'bg-accent',
  idle: 'bg-border',
};

function StepNode({ method, label, state }: { method: string; label: string; state: string }) {
  return (
    <div className="flex items-center gap-1.5 rounded-control border border-border bg-surface-2 px-1.5 py-1">
      <Method m={method} />
      <span className="truncate text-[9.5px] text-fg">{label}</span>
      <span className={cn('ml-auto size-1.5 rounded-full', STATE_DOT[state] ?? 'bg-border')} />
    </div>
  );
}

function Connector() {
  return <div className="ml-3 h-1.5 w-px bg-border" />;
}

// --- illustrations -------------------------------------------------------

function RequestIllustration() {
  return (
    <Panel icon={GlobeIcon} title="Request">
      <Bar>
        <Method m="GET" />
        <span className="truncate font-mono text-[9.5px] text-fg">api.example.com/users</span>
        <span className="ml-auto rounded bg-accent px-1.5 py-0.5 text-[8.5px] font-semibold text-accent-fg">
          Send
        </span>
      </Bar>
      <div className="flex items-center gap-1.5 text-[9px]">
        <span className="font-semibold text-status-success">200 OK</span>
        <span className="text-subtle">142 ms · 1.2 KB</span>
      </div>
    </Panel>
  );
}

function PaletteIllustration() {
  return (
    <Panel icon={MagnifyingGlassIcon} title="Command Palette">
      <Bar>
        <span className="font-mono text-[9.5px] text-muted">Send request</span>
        <span className="ml-auto text-[8.5px] text-subtle">⌘K</span>
      </Bar>
      <CmdRow label="New Request" hint="⌘N" />
      <CmdRow label="Run Routine" hint="⌘↵" />
      <CmdRow label="Manage Vaults" />
    </Panel>
  );
}

function CmdRow({ label, hint }: { label: string; hint?: string }) {
  return (
    <div className="flex items-center gap-2 rounded-control px-1.5 py-0.5 text-[9.5px]">
      <span className="text-muted">{label}</span>
      {hint && <span className="ml-auto text-subtle">{hint}</span>}
    </div>
  );
}

function TreeRow({
  depth = 0,
  folder,
  method,
  label,
}: {
  depth?: number;
  folder?: boolean;
  method?: string;
  label: string;
}) {
  return (
    <div className="flex items-center gap-1.5 text-[9.5px]" style={{ paddingLeft: depth * 12 }}>
      {folder ? (
        <CaretRightIcon className="size-3 text-subtle" />
      ) : method ? (
        <Method m={method} />
      ) : (
        <FlowArrowIcon className="size-2.5 text-subtle" />
      )}
      <span className={cn('truncate', folder ? 'font-medium text-fg' : 'text-muted')}>{label}</span>
    </div>
  );
}

function TreeIllustration() {
  return (
    <Panel icon={FileIcon} title="Workspace">
      <TreeRow folder label="requests" />
      <TreeRow depth={1} method="GET" label="List users" />
      <TreeRow depth={1} method="POST" label="Create user" />
      <TreeRow folder label="routines" />
      <TreeRow depth={1} label="Checkout flow" />
    </Panel>
  );
}

function ToggleRow({ k, v, on }: { k: string; v: string; on: boolean }) {
  return (
    <div className={cn('flex items-center gap-2 text-[9.5px]', !on && 'opacity-40')}>
      <span
        className={cn(
          'size-2.5 rounded-sm border',
          on ? 'border-accent bg-accent' : 'border-border',
        )}
      />
      <span className="w-20 shrink-0 truncate font-mono text-muted">{k}</span>
      <span className="truncate font-mono text-fg">{v}</span>
    </div>
  );
}

function KeyValueIllustration() {
  return (
    <Panel icon={ListChecksIcon} title="Headers">
      <ToggleRow k="Authorization" v="Bearer •••" on />
      <ToggleRow k="Accept" v="application/json" on />
      <ToggleRow k="X-Trace-Id" v="off" on={false} />
    </Panel>
  );
}

function AuthIllustration() {
  return (
    <Panel icon={LockOpenIcon} title="Auth">
      <div className="flex gap-1.5">
        <Tag label="Bearer" />
      </div>
      <Bar>
        <Token text="{{vault.api_key}}" />
        <LockSimpleIcon className="ml-auto size-2.5 text-subtle" />
      </Bar>
    </Panel>
  );
}

function ReferenceIllustration() {
  return (
    <Panel icon={BracketsCurlyIcon} title="Reference">
      <Bar>
        <span className="font-mono text-[9px] text-muted">Authorization:</span>
        <Token text="{{login.json.token}}" />
      </Bar>
      <div className="rounded-control border border-border bg-surface-2 p-1.5">
        <div className="flex items-center justify-between">
          <Token text="{{login.json.token}}" />
          <span className="rounded-pill bg-surface-3 px-1 py-px text-[7.5px] uppercase text-subtle">
            step
          </span>
        </div>
        <div className="mt-1 font-mono text-[8.5px] text-fg">eyJhbGciOi…</div>
      </div>
    </Panel>
  );
}

function ResponseIllustration() {
  return (
    <Panel icon={GlobeIcon} title="Response">
      <div className="flex items-center gap-1.5 text-[9px]">
        <span className="font-semibold text-status-success">200 OK</span>
        <span className="text-subtle">142 ms · 1.2 KB</span>
      </div>
      <div className="rounded-control bg-surface-2 p-1.5 font-mono text-[8.5px] leading-relaxed">
        <div className="text-subtle">{'{'}</div>
        <div className="pl-2">
          <span className="text-accent">"id"</span>
          <span className="text-muted">: 42,</span>
        </div>
        <div className="pl-2">
          <span className="text-accent">"name"</span>
          <span className="text-muted">: "Ada"</span>
        </div>
        <div className="text-subtle">{'}'}</div>
      </div>
    </Panel>
  );
}

function CookieIllustration() {
  return (
    <Panel icon={GlobeIcon} title="Cookies">
      <span className="text-[8px] font-semibold uppercase tracking-wider text-subtle">
        api.example.com
      </span>
      <KV k="session" v="a1b2c3…" />
      <KV k="csrf" v="d4e5f6…" />
    </Panel>
  );
}

function RoutineIllustration() {
  return (
    <Panel icon={FlowArrowIcon} title="Routine">
      <StepNode method="POST" label="Login" state="ok" />
      <Connector />
      <StepNode method="GET" label="Get profile" state="ok" />
      <Connector />
      <StepNode method="PATCH" label="Update" state="run" />
    </Panel>
  );
}

function StepsIllustration() {
  return (
    <Panel icon={FlowArrowIcon} title="Steps">
      <StepNode method="POST" label="Login" state="ok" />
      <div className="flex items-center gap-1 pl-3 text-[8.5px]">
        <span className="text-subtle">extract</span>
        <Token text="{{token}}" />
      </div>
      <StepNode method="GET" label="Get profile" state="idle" />
    </Panel>
  );
}

function Branch({ label, ok }: { label: string; ok?: boolean }) {
  return (
    <span
      className={cn(
        'rounded-control border px-1.5 py-0.5 text-[8.5px]',
        ok ? 'border-status-success/40 text-status-success' : 'border-border text-muted',
      )}
    >
      {label}
    </span>
  );
}

function ConditionIllustration() {
  return (
    <Panel icon={GitBranchIcon} title="Condition">
      <StepNode method="GET" label="Check status" state="ok" />
      <div className="flex gap-1.5 pl-3 pt-0.5">
        <Branch label="200 → continue" ok />
        <Branch label="else → stop" />
      </div>
    </Panel>
  );
}

function Seg({ state }: { state: string }) {
  return <div className={cn('h-1.5 flex-1 rounded-full', STATE_DOT[state] ?? 'bg-border')} />;
}

function ProgressIllustration() {
  return (
    <Panel icon={PlayIcon} title="Run">
      <div className="flex items-center gap-1">
        <Seg state="ok" />
        <Seg state="ok" />
        <Seg state="run" />
        <Seg state="idle" />
      </div>
      <div className="flex items-center gap-1.5 text-[9px]">
        <span className="text-status-success">2 done</span>
        <span className="text-subtle">· running Update…</span>
      </div>
    </Panel>
  );
}

function VaultIllustration() {
  return (
    <Panel icon={VaultIcon} title="Production">
      <KV k="base_url" v="api.acme.com" />
      <KV k="api_key" secret />
      <KV k="region" v="eu-west-1" />
    </Panel>
  );
}

function SecretIllustration() {
  return (
    <Panel icon={LockSimpleIcon} title="Secret">
      <div className="flex items-center gap-2 text-[9.5px]">
        <LockSimpleIcon className="size-3 text-accent" />
        <span className="font-mono text-muted">stripe_key</span>
        <Dots />
        <span className="ml-auto rounded-pill bg-surface-3 px-1.5 py-0.5 text-[7.5px] text-subtle">
          keychain
        </span>
      </div>
    </Panel>
  );
}

function WebhookIllustration() {
  return (
    <Panel icon={WebhookIcon} title="Webhook Listener">
      <Bar>
        <span className="truncate font-mono text-[9px] text-muted">relay.dev/w/9f2a…</span>
        <span className="ml-auto size-1.5 rounded-full bg-status-success" />
      </Bar>
      <div className="flex items-center gap-1.5 rounded-control bg-surface-2 px-1.5 py-1 text-[9px]">
        <Method m="POST" />
        <span className="font-mono text-fg">/order.created</span>
        <span className="ml-auto font-semibold text-status-success">201</span>
      </div>
    </Panel>
  );
}

export function ToolRow({ name }: { name: string }) {
  return (
    <div className="flex items-center gap-1.5 text-[9.5px]">
      <BracketsCurlyIcon className="size-2.5 text-subtle" />
      <span className="font-mono text-muted">{name}</span>
    </div>
  );
}

function McpIllustration() {
  return (
    <Panel icon={BracketsCurlyIcon} title="MCP Server">
      <ToolRow name="list_requests" />
      <ToolRow name="send_request" />
      <ToolRow name="run_routine" />
    </Panel>
  );
}

function ImportIllustration() {
  return (
    <Panel icon={FileIcon} title="Import">
      <div className="flex items-center gap-1.5">
        <Tag label="Postman" />
        <Tag label="OpenAPI" />
        <CaretRightIcon className="size-3 text-subtle" />
        <span className="text-[9px] text-muted">requests</span>
      </div>
      <TreeRow depth={1} method="GET" label="List users" />
      <TreeRow depth={1} method="POST" label="Create user" />
    </Panel>
  );
}

function ExportIllustration() {
  return (
    <Panel icon={BracketsCurlyIcon} title="Export · cURL">
      <div className="rounded-control bg-surface-2 p-1.5 font-mono text-[8.5px] leading-relaxed">
        <div>
          <span className="text-method-post">curl</span>
          <span className="text-muted"> -X POST \</span>
        </div>
        <div className="pl-2 text-muted">api.example.com/users \</div>
        <div className="pl-2 text-muted">-H "Authorization: •••"</div>
      </div>
    </Panel>
  );
}

function NetworkIllustration() {
  return (
    <Panel icon={GlobeIcon} title="Network">
      <KV k="Proxy" v="127.0.0.1:8080" />
      <div className="flex items-center gap-2 text-[9.5px]">
        <span className="w-16 shrink-0 font-mono text-muted">DNS</span>
        <span className="font-mono text-fg">1.1.1.1</span>
        <span className="ml-auto rounded-pill bg-accent-soft px-1.5 py-0.5 text-[7.5px] text-accent">
          Cloudflare
        </span>
      </div>
    </Panel>
  );
}

function ShortcutsIllustration() {
  return (
    <Panel icon={KeyboardIcon} title="Shortcuts">
      <div className="flex flex-wrap gap-1.5">
        <Kbd>⌘K</Kbd>
        <Kbd>⌘,</Kbd>
        <Kbd>⌘↵</Kbd>
        <Kbd>⌘D</Kbd>
        <Kbd>⌘F</Kbd>
        <Kbd>Esc</Kbd>
      </div>
    </Panel>
  );
}

function DefaultIllustration({ guideId }: { guideId: string }) {
  const guide = guideById(guideId);
  const Icon = categoryIcon(guide?.category ?? 'getting-started');
  return (
    <Panel icon={Icon} title={guide?.title ?? 'Relay'}>
      <Line w="80%" />
      <Line w="62%" />
      <Line w="70%" />
    </Panel>
  );
}

const GUIDE_ILLUSTRATIONS: Record<string, ComponentType> = {
  welcome: RequestIllustration,
  'command-palette': PaletteIllustration,
  workspace: TreeIllustration,
  'sending-requests': RequestIllustration,
  'params-headers-body': KeyValueIllustration,
  authentication: AuthIllustration,
  references: ReferenceIllustration,
  responses: ResponseIllustration,
  cookies: CookieIllustration,
  'routines-intro': RoutineIllustration,
  'routine-steps': StepsIllustration,
  'routine-conditions': ConditionIllustration,
  'running-routines': ProgressIllustration,
  vaults: VaultIllustration,
  secrets: SecretIllustration,
  'webhook-listener': WebhookIllustration,
  mcp: McpIllustration,
  importing: ImportIllustration,
  exporting: ExportIllustration,
  network: NetworkIllustration,
  'shortcuts-theme': ShortcutsIllustration,
};

/** The mock-up for a guide, or a category-icon fallback. */
export function GuideIllustration({ guideId }: { guideId: string }) {
  const Specific = GUIDE_ILLUSTRATIONS[guideId];
  return Specific ? <Specific /> : <DefaultIllustration guideId={guideId} />;
}
