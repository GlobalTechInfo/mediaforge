/**
 * typedoc@0.28.x calls `Minimatch#matchOne`, removed in minimatch 11.
 *
 * package.json pins minimatch to 11 via an override because minimatch 10
 * carries two open advisories, and the docs build must keep working. typedoc
 * reduces the pattern rows with `.some`, so replacing
 * `mini.set.some((row) => mini.matchOne(childPath, row, true))` with
 * `mini.match(childPath.join("/"), true)` keeps the same directory-recursion
 * decision (v11's match takes a string; v10's matchOne also accepted a path
 * array).
 *
 * Runs from `prepare`, so it is skipped when the published tarball is
 * installed by a consumer, and it no-ops when the dev dependencies are absent.
 * Remove this patch once typedoc supports minimatch 11.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

const typedocDir = path.join(root, 'node_modules/typedoc');
const typedocPkg = path.join(typedocDir, 'package.json');
if (!existsSync(typedocPkg)) process.exit(0);

if (String(readJson(typedocPkg).dependencies?.minimatch ?? '').includes('11')) {
  process.exit(0);
}

// typedoc may load its own copy of minimatch rather than the hoisted one.
const minimatchPkg = [
  path.join(typedocDir, 'node_modules/minimatch/package.json'),
  path.join(root, 'node_modules/minimatch/package.json'),
].find(existsSync);
if (minimatchPkg === undefined || !readJson(minimatchPkg).version.startsWith('11.')) {
  process.exit(0);
}

const file = path.join(typedocDir, 'dist/node-utils.js');
if (!existsSync(file)) process.exit(0);

const source = readFileSync(file, 'utf8');
const patched = source.replaceAll(
  /return mini\.set\.some\(\(row\) => mini\.matchOne\(\s*childPath,\s*row,\s*\/\* partial \*\/\s*true\s*\)\);/g,
  'return mini.match(childPath.join("/"), true);',
);

const remaining = patched.match(/mini\.matchOne\(/g)?.length ?? 0;
if (remaining > 0) {
  console.error(
    `patch-typedoc: ${remaining} matchOne call(s) left in typedoc/dist/node-utils.js. Update this patch.`,
  );
  process.exit(1);
}

if (patched === source) {
  if (source.includes('mini.match(childPath.join("/"), true)')) process.exit(0);
  console.error(
    'patch-typedoc: minimatch 11 is installed but no matchOne call was found in typedoc/dist/node-utils.js. Update this patch.',
  );
  process.exit(1);
}

writeFileSync(file, patched);
console.log('patch-typedoc: replaced matchOne with Minimatch#match in typedoc.');
