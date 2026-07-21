import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import '@/styles/globals.css';
import {
  BracketsCurlyIcon,
  FileIcon,
  LockOpenIcon,
  MagnifyingGlassIcon,
  StarIcon,
} from '@/design-system/icons';
import {
  Bar,
  Dots,
  GuideIllustration,
  KV,
  Panel,
  Tag,
  Token,
  ToolRow,
} from '@/features/guides/illustrations';

// Docs banner harness. Composes the guide illustrations (plus a few docs-only
// ones for pages without an in-app guide) over the gradient set from
// public/guides, at the docs article width. scripts/banners/render.mjs
// screenshots each [data-banner] element into apps/docs/src/assets/banners.
//
// Banner slug = docs page path with '/' replaced by '-'; each page's
// `banner:` frontmatter key must match.

// Docs article width (max-w-3xl) at a 2.4:1 crop.
const WIDTH = 768;
const HEIGHT = 320;

// --- docs-only illustrations ---------------------------------------------

function InstallIllustration() {
  return (
    <Panel icon={StarIcon} title="Install Relay">
      <div className="flex gap-1.5">
        <Tag label="macOS" />
        <Tag label="Windows" />
        <Tag label="Linux" />
      </div>
      <KV k="workspace" v="~/Relay" />
    </Panel>
  );
}

function BodyIllustration() {
  return (
    <Panel icon={BracketsCurlyIcon} title="Body">
      <div className="flex gap-1.5">
        <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[8.5px] text-accent">JSON</span>
        <Tag label="GraphQL" />
        <Tag label="Form" />
        <Tag label="File" />
      </div>
      <div className="rounded-control bg-surface-2 p-1.5 font-mono text-[8.5px] leading-relaxed">
        <div className="text-subtle">{'{'}</div>
        <div className="pl-2">
          <span className="text-accent">"name"</span>
          <span className="text-muted">: "Ada",</span>
        </div>
        <div className="pl-2">
          <span className="text-accent">"team"</span>
          <span className="text-muted">: {'{{team.json.id}}'}</span>
        </div>
        <div className="text-subtle">{'}'}</div>
      </div>
    </Panel>
  );
}

function OauthIllustration() {
  return (
    <Panel icon={LockOpenIcon} title="OAuth 2.0">
      <KV k="grant" v="client_credentials" />
      <KV k="client_secret" secret />
      <Bar>
        <Token text="{{vault.access_token}}" />
        <span className="ml-auto rounded-pill bg-surface-3 px-1.5 py-0.5 text-[7.5px] text-subtle">
          auto-refresh
        </span>
      </Bar>
    </Panel>
  );
}

function RefactorIllustration() {
  return (
    <Panel icon={MagnifyingGlassIcon} title="Find & Replace">
      <Bar>
        <span className="font-mono text-[9px] text-muted">api.staging.example.com</span>
        <span className="ml-auto text-[8.5px] text-subtle">7 matches</span>
      </Bar>
      <div className="flex items-center gap-1.5 pl-1 text-[8.5px]">
        <span className="text-subtle">replace with</span>
        <Token text="{{base_url}}" />
      </div>
    </Panel>
  );
}

function McpClientIllustration() {
  return (
    <Panel icon={BracketsCurlyIcon} title="MCP Servers">
      <div className="flex items-center gap-1.5 text-[9.5px]">
        <span className="size-1.5 rounded-full bg-status-success" />
        <span className="font-mono text-fg">github</span>
        <span className="ml-auto text-[8.5px] text-subtle">12 tools</span>
      </div>
      <ToolRow name="create_issue" />
      <ToolRow name="list_pull_requests" />
    </Panel>
  );
}

function FileFormatsIllustration() {
  return (
    <Panel icon={FileIcon} title="get-user.request.yaml">
      <div className="rounded-control bg-surface-2 p-1.5 font-mono text-[8.5px] leading-relaxed">
        <div>
          <span className="text-accent">method</span>
          <span className="text-muted">: GET</span>
        </div>
        <div>
          <span className="text-accent">url</span>
          <span className="text-muted">: {'{{base_url}}'}/users/1</span>
        </div>
        <div>
          <span className="text-accent">headers</span>
          <span className="text-muted">:</span>
        </div>
        <div className="pl-2">
          <span className="text-accent">Accept</span>
          <span className="text-muted">: application/json</span>
        </div>
      </div>
    </Panel>
  );
}

function ExportFormatsIllustration() {
  return (
    <Panel icon={FileIcon} title="Export">
      <div className="flex gap-1.5">
        <Tag label="Postman" />
        <Tag label=".env" />
        <Tag label="TypeScript" />
      </div>
      <div className="flex items-center gap-2 text-[9.5px]">
        <span className="font-mono text-muted">workspace.postman.json</span>
        <Dots />
      </div>
    </Panel>
  );
}

// --- catalog ---------------------------------------------------------------

function guide(id: string): ReactNode {
  return <GuideIllustration guideId={id} />;
}

/** slug → { background index, illustration }. Slug = docs path, '/' → '-'. */
const BANNERS: { slug: string; bg: number; node: ReactNode }[] = [
  { slug: 'getting-started-introduction', bg: 1, node: guide('welcome') },
  { slug: 'getting-started-installation', bg: 5, node: <InstallIllustration /> },
  { slug: 'getting-started-your-first-request', bg: 7, node: guide('responses') },
  { slug: 'core-concepts-workspace', bg: 2, node: guide('workspace') },
  { slug: 'core-concepts-keyboard-and-command-palette', bg: 4, node: guide('command-palette') },
  { slug: 'requests-sending-requests', bg: 3, node: guide('sending-requests') },
  { slug: 'requests-the-request-editor', bg: 6, node: guide('params-headers-body') },
  { slug: 'requests-request-body', bg: 8, node: <BodyIllustration /> },
  { slug: 'requests-authentication', bg: 9, node: guide('authentication') },
  { slug: 'requests-generate-code', bg: 10, node: guide('exporting') },
  { slug: 'routines-introduction', bg: 11, node: guide('routines-intro') },
  { slug: 'routines-steps', bg: 12, node: guide('routine-steps') },
  { slug: 'routines-conditions-and-assertions', bg: 6, node: guide('routine-conditions') },
  { slug: 'routines-running-routines', bg: 4, node: guide('running-routines') },
  { slug: 'routines-refactoring-routines', bg: 2, node: <RefactorIllustration /> },
  { slug: 'environments-secrets-vaults', bg: 7, node: guide('vaults') },
  { slug: 'environments-secrets-secrets', bg: 9, node: guide('secrets') },
  { slug: 'environments-secrets-oauth', bg: 3, node: <OauthIllustration /> },
  { slug: 'integrations-webhook-listener', bg: 1, node: guide('webhook-listener') },
  { slug: 'integrations-mcp-server', bg: 5, node: guide('mcp') },
  { slug: 'integrations-mcp-client', bg: 8, node: <McpClientIllustration /> },
  { slug: 'import-export-importing', bg: 10, node: guide('importing') },
  { slug: 'import-export-exporting', bg: 11, node: <ExportFormatsIllustration /> },
  { slug: 'settings-network', bg: 12, node: guide('network') },
  { slug: 'reference-reference-grammar', bg: 2, node: guide('references') },
  { slug: 'reference-file-formats', bg: 5, node: <FileFormatsIllustration /> },
  { slug: 'reference-mcp-tools', bg: 9, node: guide('mcp') },
  { slug: 'reference-keyboard-shortcuts', bg: 8, node: guide('shortcuts-theme') },
];

function Banner({ slug, bg, node }: { slug: string; bg: number; node: ReactNode }) {
  return (
    <section
      data-banner={slug}
      className="relative flex items-center justify-center overflow-hidden bg-black"
      style={{ width: WIDTH, height: HEIGHT }}
    >
      <img
        src={`/guides/bg-${bg}.png`}
        alt=""
        // Same trick as GuideHero: scale the centered glow up so it reaches
        // the frame edges instead of fading out mid-panel.
        className="absolute inset-0 size-full scale-[1.35] object-cover"
      />
      <div className="relative flex w-full scale-[1.15] items-center justify-center">{node}</div>
    </section>
  );
}

function App() {
  return (
    <div className="flex flex-col gap-6 bg-bg p-8">
      {BANNERS.map((b) => (
        <div key={b.slug}>
          <p className="mb-1 font-mono text-xs text-muted">{b.slug}</p>
          <Banner {...b} />
        </div>
      ))}
    </div>
  );
}

const root = document.getElementById('root');
if (root) createRoot(root).render(<App />);
