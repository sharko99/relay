// Doc-comment printing for generated code.

/** A JSDoc block from the given lines; null/empty lines are dropped. */
export function docBlock(lines: (string | null)[], indent = ''): string {
  const kept = lines.filter((l): l is string => l != null && l !== '');
  if (kept.length === 0) return '';
  if (kept.length === 1) return `${indent}/** ${kept[0]} */\n`;
  return `${indent}/**\n${kept.map((l) => `${indent} * ${l}`).join('\n')}\n${indent} */\n`;
}
