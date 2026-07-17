import { create } from 'zustand';
import type { HttpRequest, TreeNode } from '@/ipc';
import { commands, unwrap } from '@/ipc';
import { useUI } from '@/stores/ui';
import { useWorkspace } from '@/stores/workspace';

// Auto-naming: when a request is still "Untitled" and its URL settles into
// something complete, ask the on-device model for a name. The sidebar shows a
// pulsating verb while the model thinks, then reveals the result.

/** Shown in place of the name while generating — one at random per run. */
const VERBS = [
  'Naming',
  'Thinking',
  'Pondering',
  'Musing',
  'Brewing',
  'Conjuring',
  'Divining',
  'Christening',
  'Percolating',
  'Riffing',
];

interface AutoNameState {
  /** Tree path of the request being named, if a run is in flight. */
  path: string | null;
  verb: string;
}

export const useAutoName = create<AutoNameState>(() => ({ path: null, verb: VERBS[0] }));

/** A working verb at random — shared by every auto-naming surface. */
export function pickVerb(): string {
  return VERBS[Math.floor(Math.random() * VERBS.length)];
}

/** One shot per (request, url): a failed or rejected suggestion stays quiet. */
const attempted = new Set<string>();

const UNTITLED = /^untitled([ -]\d+)?$/i;

export function urlComplete(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return u.hostname === 'localhost' || u.hostname.includes('.');
  } catch {
    return false;
  }
}

function requestContext(request: HttpRequest): string {
  const body =
    request.body.type === 'json' || request.body.type === 'text'
      ? `\nbody: ${request.body.value.text.slice(0, 300)}`
      : request.body.type === 'graphql'
        ? `\ngraphql: ${request.body.value.query.slice(0, 300)}`
        : request.body.type === 'form'
          ? `\nform fields: ${request.body.value.fields.map((f) => f.name).join(', ')}`
          : '';
  return `${request.method} ${request.url}${body}`;
}

/** Real (non-untitled) request names across the workspace, current one excluded. */
function existingNames(tree: TreeNode[], excludePath: string): string[] {
  const names: string[] = [];
  const walk = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      if (node.kind === 'folder') walk(node.children);
      else if (node.path !== excludePath && !UNTITLED.test(node.name)) names.push(node.name);
    }
  };
  walk(tree);
  return names;
}

/**
 * Generate and apply a name for the open request. `force` (the palette's
 * explicit action) renames regardless of the current name; the automatic
 * trigger only ever touches "Untitled" requests.
 */
export async function autoNameRequest(path: string, opts: { force?: boolean } = {}) {
  const ws = useWorkspace.getState();
  const open = ws.openRequest;
  if (!open || ws.openPath !== path) return;
  if (useAutoName.getState().path !== null) return;

  const key = `${path}::${open.request.url}`;
  if (!opts.force && attempted.has(key)) return;
  attempted.add(key);

  useAutoName.setState({ path, verb: pickVerb() });
  try {
    const name = unwrap(
      await commands.aiSuggestName(
        'request',
        requestContext(open.request),
        existingNames(ws.tree, path),
      ),
    );
    const now = useWorkspace.getState();
    const fresh = now.openPath === path && now.renamingPath !== path;
    const eligible = opts.force || UNTITLED.test(now.openRequest?.name ?? '');
    if (name && fresh && eligible) {
      await now.commitRename(path, name);
    }
  } catch {
    // Model unavailable or failed — the name simply stays as it was.
  } finally {
    useAutoName.setState({ path: null });
  }
}

/** Debounced entry point: called after the open request's URL settles. */
export function maybeAutoNameOpen() {
  if (!useUI.getState().aiAvailable) return;
  const ws = useWorkspace.getState();
  const open = ws.openRequest;
  if (!open || !ws.openPath) return;
  if (!UNTITLED.test(open.name)) return;
  if (ws.renamingPath === ws.openPath) return;
  if (!urlComplete(open.request.url)) return;
  void autoNameRequest(ws.openPath);
}
