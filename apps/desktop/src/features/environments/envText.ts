import type { CellKind, Vault } from '@/ipc';

// The vault's .env presentation (VaultEditor developer mode): the text is one
// variant's literal cells, nothing more. Secret keys never appear (their
// values don't exist frontend-side) and inherit cells aren't representable as
// lines, so applying text can't touch either: a line sets a literal, a
// removed line clears one, an unknown key appends a plain key. Same data as
// the table, different presentation.

/** Serialize a variant's literal cells as `KEY=value` lines, in key order. */
export function toEnvText(vault: Vault, variantId: string): string {
  return vault.keys
    .filter((k) => !k.secret)
    .flatMap((k) => {
      const cell = k.cells.find((c) => c.variant === variantId);
      return cell?.kind.type === 'value' ? [`${k.key}=${cell.kind.value}`] : [];
    })
    .join('\n');
}

/** Parse `KEY=value` lines; blank lines, `#` comments and lines without `=`
 *  are skipped, a leading `export ` is tolerated, the last duplicate wins. */
function parseEnvText(text: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    let key = line.slice(0, eq).trim();
    if (key.startsWith('export ')) key = key.slice('export '.length).trim();
    if (!key) continue;
    entries.set(key, line.slice(eq + 1).trim());
  }
  return entries;
}

/** Apply .env text to one variant: each line sets that key's literal cell, a
 *  missing line removes one, unknown keys are appended as plain keys. Secret
 *  keys and inherit cells pass through untouched. */
export function applyEnvText(vault: Vault, variantId: string, text: string): Vault {
  const entries = parseEnvText(text);

  const keys = vault.keys.map((k) => {
    const value = entries.get(k.key);
    // Consume the line either way: one naming a secret key is ignored, never
    // appended as a new plain key.
    entries.delete(k.key);
    if (k.secret) return k;
    const cell = k.cells.find((c) => c.variant === variantId);
    if (value !== undefined) {
      const kind: CellKind = { type: 'value', value };
      // Replace in place so an unchanged text round-trips to an identical vault.
      return {
        ...k,
        cells: cell
          ? k.cells.map((c) => (c.variant === variantId ? { variant: variantId, kind } : c))
          : [...k.cells, { variant: variantId, kind }],
      };
    }
    // No line for this key: a literal cell is cleared, anything else stays.
    return cell?.kind.type === 'value'
      ? { ...k, cells: k.cells.filter((c) => c.variant !== variantId) }
      : k;
  });

  const added = [...entries].map(([key, value]) => ({
    key,
    secret: false,
    cells: [{ variant: variantId, kind: { type: 'value', value } as CellKind }],
  }));

  return { ...vault, keys: [...keys, ...added] };
}
