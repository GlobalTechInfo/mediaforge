/**
 * The typedoc prepare patch must do nothing when the dev dependencies are
 * absent (npm pack from a clean checkout, production installs), patch the one
 * removed call when minimatch 11 is installed, and fail loudly when typedoc's
 * code no longer matches what the patch knows how to rewrite.
 *
 * Each case lays out a throwaway project with the script copied into it, so
 * the real script runs unmodified against a controlled node_modules.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../../../scripts/patch-typedoc.mjs', import.meta.url));

const TYPEDOC_PKG = JSON.stringify({ name: 'typedoc', version: '0.28.20', dependencies: { minimatch: '^10.2.5' } });
const MINIMATCH_10 = JSON.stringify({ name: 'minimatch', version: '10.2.6' });
const MINIMATCH_11 = JSON.stringify({ name: 'minimatch', version: '11.0.19' });
const NODE_UTILS =
  'function glob() {\n  return mini.set.some((row) => mini.matchOne(\n    childPath,\n    row,\n    /* partial */\n    true\n  ));\n}\n';

interface Tree {
  [relativePath: string]: string;
}

function setup(tree: Tree): string {
  const root = mkdtempSync(join(tmpdir(), 'mediaforge-patch-'));
  mkdirSync(join(root, 'scripts'), { recursive: true });
  copyFileSync(SCRIPT, join(root, 'scripts/patch-typedoc.mjs'));
  for (const [rel, content] of Object.entries(tree)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return root;
}

function withProject(tree: Tree, fn: (root: string) => void): void {
  const root = setup(tree);
  try {
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function runScript(root: string): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync('node', [join(root, 'scripts/patch-typedoc.mjs')], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
    return { status: 0, stdout, stderr: '' };
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    return { status: err.status, stdout: err.stdout, stderr: err.stderr };
  }
}

describe('patch-typedoc', () => {
  it('does nothing when node_modules is absent', () => {
    withProject({}, (root) => {
      const r = runScript(root);
      assert.equal(r.status, 0);
      assert.equal(r.stdout, '');
    });
  });

  it('does nothing when minimatch is still v10', () => {
    withProject(
      {
        'node_modules/typedoc/package.json': TYPEDOC_PKG,
        'node_modules/typedoc/dist/node-utils.js': NODE_UTILS,
        'node_modules/minimatch/package.json': MINIMATCH_10,
      },
      (root) => {
        assert.equal(runScript(root).status, 0);
        assert.match(readFileSync(join(root, 'node_modules/typedoc/dist/node-utils.js'), 'utf8'), /matchOne/);
      },
    );
  });

  it('does nothing when typedoc no longer calls matchOne', () => {
    withProject(
      {
        'node_modules/typedoc/package.json': TYPEDOC_PKG,
        'node_modules/typedoc/dist/node-utils.js': 'return mini.match(childPath, true);\n',
        'node_modules/minimatch/package.json': MINIMATCH_11,
      },
      (root) => {
        assert.equal(runScript(root).status, 0);
      },
    );
  });

  it('patches the call once, preferring typedoc\'s own minimatch', () => {
    withProject(
      {
        'node_modules/typedoc/package.json': TYPEDOC_PKG,
        'node_modules/typedoc/dist/node-utils.js': NODE_UTILS,
        'node_modules/typedoc/node_modules/minimatch/package.json': MINIMATCH_11,
        'node_modules/minimatch/package.json': MINIMATCH_10,
      },
      (root) => {
        const first = runScript(root);
        assert.equal(first.status, 0, first.stderr);
        const body = readFileSync(join(root, 'node_modules/typedoc/dist/node-utils.js'), 'utf8');
        assert.match(body, /return mini\.match\(childPath\.join\("\/"\), true\);/);
        assert.doesNotMatch(body, /matchOne/);
        assert.equal(runScript(root).status, 0);
      },
    );
  });

  it('fails when a matchOne call survives in an unrecognised shape', () => {
    withProject(
      {
        'node_modules/typedoc/package.json': TYPEDOC_PKG,
        'node_modules/typedoc/dist/node-utils.js': 'return mini.matchOne (childPath, row, true);\n',
        'node_modules/minimatch/package.json': MINIMATCH_11,
      },
      (root) => {
        const r = runScript(root);
        assert.equal(r.status, 1);
        assert.match(r.stderr, /Update this patch/);
      },
    );
  });
});
