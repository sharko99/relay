import type { ComponentType } from 'react';
import {
  FileIcon,
  FlowArrowIcon,
  GearIcon,
  GlobeIcon,
  LinkSimpleIcon,
  StarIcon,
  VaultIcon,
  WebhookIcon,
} from '@/design-system/icons';

// The canonical guide catalog. It drives the guide modal, the in-app browser
// (Settings > Help), and the first-open triggers. The native menu mirrors the
// (category, id, title) skeleton in src-tauri/src/menu.rs (GUIDE_MENU) — when
// you add or rename a guide, update that mirror by id.
//
// Copy lives here, not in Rust: terse and product-grade, no em dashes.

export type GuideCategory =
  | 'getting-started'
  | 'requests'
  | 'routines'
  | 'data'
  | 'integrations'
  | 'transfer'
  | 'preferences';

/** Surfaces whose first open auto-shows a guide once. */
export type FeatureKey = 'app' | 'webhook' | 'mcp' | 'vaults' | 'routines';

export interface GuidePage {
  title: string;
  /** Paragraphs, split on blank lines when rendered. */
  body: string;
  /** Optional bullet list under the body. */
  points?: string[];
  /** Image frame shows by default; set false for a text-only page. */
  image?: boolean;
}

export interface Guide {
  id: string;
  category: GuideCategory;
  title: string;
  /** One line, shown on the browser card. */
  summary: string;
  /** If set, this guide auto-opens once when the feature is first used. */
  firstOpen?: FeatureKey;
  pages: GuidePage[];
}

/** Translated copy for one guide: structure (ids, page count, image flags)
 *  stays canonical here; overlays carry only the words. */
export interface GuideCopy {
  title: string;
  summary: string;
  pages: { title: string; body: string; points?: string[] }[];
}

/** A locale's guide copy overlay (content.fr.ts / content.de.ts). Keys are
 *  guide ids; a missing entry falls back to English. The parity test in
 *  tests/localized.test.ts holds overlays to full coverage. */
export interface GuideCatalogCopy {
  categories: Record<GuideCategory, string>;
  guides: Record<string, GuideCopy>;
}

/** Ordered category labels + icons for the menu and the browser. */
export const CATEGORIES: {
  id: GuideCategory;
  label: string;
  Icon: ComponentType<{ className?: string }>;
}[] = [
  { id: 'getting-started', label: 'Getting Started', Icon: StarIcon },
  { id: 'requests', label: 'Requests', Icon: GlobeIcon },
  { id: 'routines', label: 'Routines', Icon: FlowArrowIcon },
  { id: 'data', label: 'Data & Secrets', Icon: VaultIcon },
  { id: 'integrations', label: 'Integrations', Icon: WebhookIcon },
  { id: 'transfer', label: 'Import & Export', Icon: FileIcon },
  { id: 'preferences', label: 'Preferences', Icon: GearIcon },
];

export const CATEGORY_LABELS: Record<GuideCategory, string> = Object.fromEntries(
  CATEGORIES.map((c) => [c.id, c.label]),
) as Record<GuideCategory, string>;

const CATEGORY_ICONS: Record<
  GuideCategory,
  ComponentType<{ className?: string }>
> = Object.fromEntries(CATEGORIES.map((c) => [c.id, c.Icon])) as Record<
  GuideCategory,
  ComponentType<{ className?: string }>
>;

export function categoryIcon(id: GuideCategory): ComponentType<{ className?: string }> {
  return CATEGORY_ICONS[id] ?? LinkSimpleIcon;
}

export const GUIDES: Guide[] = [
  // --- Getting Started ---------------------------------------------------
  {
    id: 'welcome',
    category: 'getting-started',
    title: 'Welcome to Relay',
    summary: 'What Relay is and how it is laid out.',
    firstOpen: 'app',
    pages: [
      {
        title: 'A keyboard-first API client',
        body: 'Relay sends HTTP requests, chains them into routines, and keeps everything as plain files you own.\n\nYour workspace is a folder of YAML on disk. Edit it here, in your editor, or in git. Nothing is locked in a database.',
      },
      {
        title: 'Find your way around',
        body: 'The sidebar on the left holds requests, folders, and routines. The main area edits whatever is selected.',
        points: [
          'Press ⌘K for the command palette',
          'Press ⌘, for settings',
          'Right-click anything for its actions',
        ],
      },
      {
        title: 'Send your first request',
        body: 'Create a request, type a URL, and press ⌘Enter. The response opens beside it with status, timing, headers, and a formatted body.',
      },
    ],
  },
  {
    id: 'command-palette',
    category: 'getting-started',
    title: 'The Command Palette',
    summary: 'Run any command without leaving the keyboard.',
    pages: [
      {
        title: 'One shortcut for everything',
        body: 'Press ⌘K to open the palette, then type to filter every command, request, and routine by name.\n\nThe palette is also how you learn shortcuts: each command shows its key next to it.',
      },
    ],
  },
  {
    id: 'workspace',
    category: 'getting-started',
    title: 'Your Workspace',
    summary: 'Files on disk, portable and git-friendly.',
    pages: [
      {
        title: 'Plain files you own',
        body: 'Each request, folder, and routine is a file under your workspace root. Names follow what you type, so the tree matches the folder.',
      },
      {
        title: 'Edit anywhere',
        body: 'Open the workspace in your editor or commit it to git. Relay watches for outside changes and stays in sync.',
        points: [
          'Reveal any item in Finder from its right-click menu',
          'Reload from disk from the File menu',
          'Deletes go to the system Trash, so they are recoverable',
        ],
      },
    ],
  },
  // --- Requests ----------------------------------------------------------
  {
    id: 'sending-requests',
    category: 'requests',
    title: 'Sending a Request',
    summary: 'Method, URL, and send.',
    pages: [
      {
        title: 'Build the request',
        body: 'Pick a method, type the URL, and send with ⌘Enter. Paste a full curl command into the URL and Relay splits it into method, headers, and body.',
        points: ['Type "GET https://..." and the method sets itself'],
      },
      {
        title: 'Read the response',
        body: 'Status, time, and size sit above the body. The body is formatted and searchable, with headers and cookies on their own tabs.',
      },
    ],
  },
  {
    id: 'params-headers-body',
    category: 'requests',
    title: 'Headers, Query & Body',
    summary: 'Shape the request with key/value editors.',
    pages: [
      {
        title: 'Key/value editors',
        body: 'Query parameters and headers are simple rows you can toggle without deleting. The URL and the query editor stay in sync as you type.',
      },
      {
        title: 'Request body',
        body: 'Choose JSON, form, or raw. The editor highlights the body and flags syntax as you write.',
      },
    ],
  },
  {
    id: 'authentication',
    category: 'requests',
    title: 'Authentication',
    summary: 'Bearer, basic, and API-key auth.',
    pages: [
      {
        title: 'Set auth once',
        body: 'Add a bearer token, basic credentials, or an API key from the Auth section. Reference a vault secret so the value never sits in the request file.',
      },
    ],
  },
  {
    id: 'references',
    category: 'requests',
    title: 'The {{reference}} Grammar',
    summary: 'Reuse values across requests and steps.',
    pages: [
      {
        title: 'One grammar, everywhere',
        body: 'Wrap a path in double braces to pull a value in at send time, for example {{base_url}} or {{login.json.token}}.\n\nReferences work in URLs, headers, bodies, and auth.',
      },
      {
        title: 'Where values come from',
        body: 'A reference resolves against the run so far, extracted variables, request inputs, and your vaults.',
        points: [
          'Step output: {{login.json.token}}',
          'Extracted variable: {{userId}}',
          'Vault secret: {{vault.stripe_key}}',
          '⌘-click any reference to peek at what it resolves to',
        ],
      },
    ],
  },
  {
    id: 'responses',
    category: 'requests',
    title: 'Reading Responses',
    summary: 'Inspect status, body, headers, and cookies.',
    pages: [
      {
        title: 'Everything about the reply',
        body: 'The response pane shows status and timing, a formatted body you can search, and the response headers and cookies.',
        points: ['Click a value to copy it', 'Search the body with the find bar'],
      },
    ],
  },
  {
    id: 'cookies',
    category: 'requests',
    title: 'Cookies',
    summary: 'Inspect the session cookie jar.',
    pages: [
      {
        title: 'The session jar',
        body: 'Responses that set cookies fill a session jar, grouped by domain. It lives in memory and clears when you quit.\n\nOpen it from the Tools menu to inspect or remove a cookie.',
      },
    ],
  },
  // --- Routines ----------------------------------------------------------
  {
    id: 'routines-intro',
    category: 'routines',
    title: 'What Routines Are',
    summary: 'Chain requests into a repeatable flow.',
    firstOpen: 'routines',
    pages: [
      {
        title: 'Requests, in order',
        body: 'A routine runs a sequence of steps on a canvas: send requests, pass values between them, branch on conditions, and stop for input when needed.',
      },
      {
        title: 'Build on the canvas',
        body: 'Add steps, connect them, and press Run. A progress strip streams each step live, and you can stop a run at any time with Escape.',
      },
    ],
  },
  {
    id: 'routine-steps',
    category: 'routines',
    title: 'Steps & Dependencies',
    summary: 'Pass values from one step to the next.',
    pages: [
      {
        title: 'Extract and reuse',
        body: 'A step can extract a value from its response into a variable, then a later step references it with {{name}}. Relay tracks which steps depend on which.',
        points: ['Missing dependencies are flagged before you run'],
      },
    ],
  },
  {
    id: 'routine-conditions',
    category: 'routines',
    title: 'Conditions & Interactive Steps',
    summary: 'Branch on results and pause for input.',
    pages: [
      {
        title: 'Decide as you go',
        body: 'A condition step routes the run on a value from an earlier response. A select or prompt step pauses to capture a single choice or entry before continuing.',
      },
    ],
  },
  {
    id: 'running-routines',
    category: 'routines',
    title: 'Running a Routine',
    summary: 'Run, watch, and re-run single steps.',
    pages: [
      {
        title: 'Run and watch',
        body: 'Press Run to execute the whole routine, or run a single step to test it in isolation. The progress strip shows each result, and Escape stops the run.',
      },
    ],
  },
  // --- Data & Secrets ----------------------------------------------------
  {
    id: 'vaults',
    category: 'data',
    title: 'Environments & Vaults',
    summary: 'Swap values per environment.',
    firstOpen: 'vaults',
    pages: [
      {
        title: 'Named sets of values',
        body: 'A vault is a named set of keys, like base_url or api_key. Reference them anywhere with {{key}} and switch vaults to point the same requests at dev, staging, or production.',
      },
      {
        title: 'Plain values or secrets',
        body: 'A value is plain text by default. Promote it to a secret and it moves to your OS keychain, out of the workspace files.',
      },
    ],
  },
  {
    id: 'secrets',
    category: 'data',
    title: 'Secrets & the Keychain',
    summary: 'How Relay keeps secrets out of files.',
    pages: [
      {
        title: 'Secrets stay in the keychain',
        body: 'A secret never touches the workspace YAML. It resolves at send time, shows as bullets in reports, and appears as "secret" when you peek a reference.',
        points: ['Reveal a single value on demand from its peek card'],
      },
    ],
  },
  // --- Integrations ------------------------------------------------------
  {
    id: 'webhook-listener',
    category: 'integrations',
    title: 'Webhook Listener',
    summary: 'Catch real webhooks to a generated URL.',
    firstOpen: 'webhook',
    pages: [
      {
        title: 'A public URL for your workspace',
        body: 'Relay mints a channel URL you can hand to any service. Arm the listener and every request it receives lands in the inbox.',
      },
      {
        title: 'Inspect and reuse',
        body: 'Select a capture to see its method, headers, and body. Save one as a request to replay or build on it.',
        points: ['Regenerate the URL if it leaks', 'The inbox persists with the workspace'],
      },
    ],
  },
  {
    id: 'mcp',
    category: 'integrations',
    title: 'MCP Servers',
    summary: 'Expose your workspace to AI agents.',
    firstOpen: 'mcp',
    pages: [
      {
        title: 'Your requests as tools',
        body: 'Relay runs a Model Context Protocol server so an AI agent can list and send the requests in your workspace as tools, using your vaults and environment.',
      },
      {
        title: 'Manage servers',
        body: 'Add and configure servers from the MCP manager. Each one is scoped to what you expose, nothing more.',
      },
    ],
  },
  // --- Import & Export ---------------------------------------------------
  {
    id: 'importing',
    category: 'transfer',
    title: 'Importing Collections',
    summary: 'Bring in Postman, OpenAPI, or Bruno.',
    pages: [
      {
        title: 'Start from what you have',
        body: 'Import a Postman collection, an OpenAPI spec, or a Bruno collection from the File menu. Relay converts it into workspace requests and folders on disk.',
      },
    ],
  },
  {
    id: 'exporting',
    category: 'transfer',
    title: 'Exporting',
    summary: 'Hand off as code, Postman, or .env.',
    pages: [
      {
        title: 'Take it elsewhere',
        body: 'Export a request or routine as code in your language, a Postman collection, or a vault as a .env file. Find these under the File menu.',
      },
    ],
  },
  // --- Preferences -------------------------------------------------------
  {
    id: 'network',
    category: 'preferences',
    title: 'Network',
    summary: 'Proxy, DNS, client certs, and trusted CAs.',
    pages: [
      {
        title: 'Reach APIs behind anything',
        body: 'The Network tab configures an HTTP proxy, a custom DNS server, client certificates for mutual TLS, and extra trusted CA certificates. These are machine-local, not part of the shared workspace.',
      },
    ],
  },
  {
    id: 'shortcuts-theme',
    category: 'preferences',
    title: 'Shortcuts & Theme',
    summary: 'Learn the keys and pick a look.',
    pages: [
      {
        title: 'Tune the basics',
        body: 'The Shortcuts tab lists every key. The General tab switches between light and dark. The command palette teaches shortcuts as you use it.',
      },
    ],
  },
];

export function guideById(id: string): Guide | undefined {
  return GUIDES.find((g) => g.id === id);
}

export function guideForFeature(key: FeatureKey): Guide | undefined {
  return GUIDES.find((g) => g.firstOpen === key);
}

export function guidesByCategory(category: GuideCategory): Guide[] {
  return GUIDES.filter((g) => g.category === category);
}
