import { tr } from '@/i18n';
import type { HttpResponse, RequestNode, Routine, RoutineNode, RunReport, TreeNode } from '@/ipc';
import { commands, unwrap } from '@/ipc';
import { useRoutines } from '@/stores/routines';
import { useRun } from '@/stores/run';
import { useVaults } from '@/stores/vaults';
import { useWorkspace } from '@/stores/workspace';
import type { RequestSource, RoutineSource, VaultKeyMeta } from './analyze';

// Collect everything the analyzer needs from disk and the stores: the
// routine closure, cached run reports, sourceId requests, and vault key
// metadata (names and flags only — never values).

function routinePaths(nodes: RoutineNode[], acc = new Map<string, string>()): Map<string, string> {
  for (const node of nodes) {
    if (node.kind === 'folder') routinePaths(node.children, acc);
    else acc.set(node.id, node.path);
  }
  return acc;
}

function requestPaths(nodes: TreeNode[], acc = new Map<string, string>()): Map<string, string> {
  for (const node of nodes) {
    if (node.kind === 'folder') requestPaths(node.children, acc);
    else acc.set(node.id, node.path);
  }
  return acc;
}

/** Active vault keys with secret/default flags (the export variant's view). */
function vaultKeyMeta(): VaultKeyMeta[] {
  const { vaults, activeVaultPath, activeVariantId } = useVaults.getState();
  const active = vaults.find((v) => v.path === activeVaultPath);
  if (!active || !activeVariantId) return [];
  const keys: VaultKeyMeta[] = active.vault.keys.map((k) => ({
    key: k.key,
    secret: k.secret,
    hasDefault:
      !k.secret && k.cells.some((c) => c.variant === activeVariantId && c.kind.type === 'value'),
  }));
  // The OAuth token key is virtual (no keys row) but a real reference source.
  const tokenKey = active.vault.oauth?.tokenKey;
  if (tokenKey && !keys.some((k) => k.key === tokenKey)) {
    keys.push({ key: tokenKey, secret: true, hasDefault: false });
  }
  return keys;
}

export async function gatherRoutineSource(path: string): Promise<RoutineSource> {
  const root = useWorkspace.getState().root;
  if (!root) throw new Error(tr().exportCode.dialog.noWorkspace);
  const routine = unwrap(await commands.readRoutine(path));

  const byId = routinePaths(useRoutines.getState().tree);
  const childrenById = new Map<string, Routine>();
  const reportsById = new Map<string, RunReport | null>();
  const requestIds = new Set<string>();

  const report = async (id: string): Promise<RunReport | null> => {
    // The open routine's live report may be fresher than the persisted one.
    const run = useRun.getState();
    if (useRoutines.getState().openRoutine?.id === id && run.report) return run.report;
    return unwrap(await commands.latestRoutineRun(root, id));
  };

  const visit = async (r: Routine): Promise<void> => {
    reportsById.set(r.id, await report(r.id));
    const walk = async (steps: Routine['steps']): Promise<void> => {
      for (const step of steps) {
        if (step.kind === 'request' && step.sourceId) requestIds.add(step.sourceId);
        if (step.kind === 'condition') {
          await walk(step.thenBranch);
          await walk(step.elseBranch);
        }
        if (step.kind === 'subroutine' && step.sourceId && !childrenById.has(step.sourceId)) {
          const childPath = byId.get(step.sourceId);
          if (childPath === undefined) continue;
          const child = unwrap(await commands.readRoutine(childPath));
          childrenById.set(child.id, child);
          await visit(child);
        }
      }
    };
    await walk(r.steps);
  };
  await visit(routine);

  const requestsById = new Map<string, RequestNode>();
  const paths = requestPaths(useWorkspace.getState().tree);
  for (const id of requestIds) {
    const requestPath = paths.get(id);
    if (requestPath === undefined) continue;
    requestsById.set(id, unwrap(await commands.readRequest(requestPath)));
  }

  return {
    kind: 'routine',
    routine,
    childrenById,
    reportsById,
    requestsById,
    vaultKeys: vaultKeyMeta(),
  };
}

const HISTORY_SAMPLES = 3;

export async function gatherRequestSource(path: string): Promise<RequestSource> {
  const root = useWorkspace.getState().root;
  if (!root) throw new Error(tr().exportCode.dialog.noWorkspace);
  const node = unwrap(await commands.readRequest(path));

  const summaries = unwrap(await commands.listHistory(root, node.id, 10));
  const responses: HttpResponse[] = [];
  for (const summary of summaries) {
    if (responses.length >= HISTORY_SAMPLES) break;
    const entry = unwrap(await commands.getHistoryEntry(root, summary.id));
    responses.push(entry.response);
  }
  // Prefer success shapes for inference; error payloads only when that's all
  // there is.
  const ok = responses.filter((r) => r.status < 400);
  return {
    kind: 'request',
    node,
    samples: ok.length > 0 ? ok : responses,
    vaultKeys: vaultKeyMeta(),
  };
}
