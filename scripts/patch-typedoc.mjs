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
import { fileURLToPath, pathToFileURL } from 'node:url';

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

/**
 * Patch typedoc under `root` so the docs build works with minimatch 11.
 *
 * Returns the process exit code: 0 when there was nothing to do (or the patch
 * was applied), 1 when typedoc's code no longer matches what this knows how to
 * rewrite. Exported so the branches can be tested against throwaway trees.
 */
export function patchTypedoc(root) {
const typedocDir = path.join(root, 'node_modules/typedoc');
if (!existsSync(path.join(typedocDir, 'package.json'))) return 0;

// typedoc may load its own copy of minimatch rather than the hoisted one, so
// decide from the version it actually resolves.
const minimatchPkg = [
  path.join(typedocDir, 'node_modules/minimatch/package.json'),
  path.join(root, 'node_modules/minimatch/package.json'),
].find(existsSync);
if (minimatchPkg === undefined) process.exit(0);

const minimatchMajor = Number.parseInt(readJson(minimatchPkg).version.split('.')[0], 10);
if (!(minimatchMajor >= 11)) return 0;

const file = path.join(typedocDir, 'dist/node-utils.js');
if (!existsSync(file)) return 0;

const source = readFileSync(file, 'utf8');
if (!/mini\.matchOne\s*\(/.test(source)) return 0;

const patched = source.replaceAll(
  /return mini\.set\.some\(\(row\) => mini\.matchOne\(\s*childPath,\s*row,\s*\/\* partial \*\/\s*true\s*\)\);/g,
  'return mini.match(childPath.join("/"), true);',
);

const remaining = patched.match(/mini\.matchOne\s*\(/g)?.length ?? 0;
if (remaining > 0) {
  console.error(
    `patch-typedoc: ${remaining} matchOne call(s) left in typedoc/dist/node-utils.js. Update this patch.`,
  );
  return 1;
}

writeFileSync(file, patched);
console.log('patch-typedoc: replaced matchOne with Minimatch#match in typedoc.');
return 0;
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exit(patchTypedoc(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')));
}
