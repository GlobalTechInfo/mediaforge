/**
 * typedoc@0.28.x calls `Minimatch#matchOne`, removed in minimatch 11.
 *
 * package.json pins minimatch to 11 via an override because minimatch 10
 * carries two open advisories, and the docs build must keep working.
 * typedoc reduces the pattern rows with `.some`, so replacing
 * `mini.set.some((row) => mini.matchOne(childPath, row, true))` with
 * `mini.match(childPath, true)` keeps the exact behaviour.
 *
 * Remove this patch once typedoc supports minimatch 11.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readPkg = (dir) =>
  JSON.parse(readFileSync(path.join(root, dir, 'package.json'), 'utf8'));

const minimatchVersion = readPkg('node_modules/minimatch').version;
if (!minimatchVersion.startsWith('11.')) process.exit(0);

const typedoc = readPkg('node_modules/typedoc');
if (String(typedoc.dependencies?.minimatch ?? '').includes('11')) process.exit(0);

const file = path.join(root, 'node_modules/typedoc/dist/node-utils.js');
const source = readFileSync(file, 'utf8');
const patched = source.replace(
  /return mini\.set\.some\(\(row\) => mini\.matchOne\(\s*childPath,\s*row,\s*\/\* partial \*\/\s*true\s*\)\);/,
  'return mini.match(childPath.join("/"), true);',
);

if (patched === source) {
  if (source.includes('mini.match(childPath.join("/"), true)')) process.exit(0);
  console.error(
    'patch-typedoc: minimatch 11 is installed but the matchOne call was not found in typedoc/dist/node-utils.js. Update this patch.',
  );
  process.exit(1);
}

writeFileSync(file, patched);
console.log('patch-typedoc: replaced the removed matchOne call with Minimatch#match.');
