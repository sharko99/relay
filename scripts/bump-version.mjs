#!/usr/bin/env node
// Sets the app version everywhere it lives, then syncs Cargo.lock.
// Usage: pnpm bump 1.0.0-rc.3 [--dry-run]
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const [version, flag] = process.argv.slice(2);
if (!version || !SEMVER.test(version) || (flag && flag !== '--dry-run')) {
  console.error('Usage: pnpm bump <version> [--dry-run]   e.g. pnpm bump 1.0.0-rc.3');
  process.exit(1);
}
const dryRun = flag === '--dry-run';

// One pattern per file; each must match exactly once or the run aborts.
const targets = [
  ['package.json', /("version":\s*")[^"]+(")/],
  ['apps/desktop/package.json', /("version":\s*")[^"]+(")/],
  ['apps/docs/package.json', /("version":\s*")[^"]+(")/],
  ['apps/desktop/src-tauri/tauri.conf.json', /("version":\s*")[^"]+(")/],
  ['apps/desktop/src-tauri/Cargo.toml', /(^version = ")[^"]+(")/m],
  ['apps/docs/src/lib/site.ts', /(\bversion: ')[^']+(')/],
  ['apps/desktop/scripts/promo/demo.ts', /(\bversion: ')[^']+(')/],
];

for (const [file, pattern] of targets) {
  const path = resolve(root, file);
  const source = readFileSync(path, 'utf8');
  const global = new RegExp(pattern.source, `${pattern.flags}g`);
  const matches = [...source.matchAll(global)];
  if (matches.length !== 1) {
    console.error(`${file}: expected exactly one version field, found ${matches.length}`);
    process.exit(1);
  }
  const current = matches[0][0];
  if (dryRun) {
    console.log(`${file}: ${current} -> ${version}`);
    continue;
  }
  writeFileSync(path, source.replace(pattern, `$1${version}$2`));
  console.log(`${file}: ${version}`);
}

if (!dryRun) {
  execSync('cargo update --workspace', { cwd: root, stdio: 'inherit' });
  console.log(
    `\nDone. Next:\n  git commit -am "chore: release v${version}"\n  git tag v${version}\n  git push --follow-tags`,
  );
}
