/**
 * The typedoc prepare patch must do nothing when the dev dependencies are
 * absent (npm pack from a clean checkout, production installs), patch the one
 * removed call when minimatch 11 is installed, and fail loudly when typedoc's
 * code no longer matches what the patch knows how to rewrite.
 *
 * Each case lays out a throwaway tree, so the real function runs unmodified
 * against a controlled node_modules.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { patchTypedoc } from '../../../scripts/patch-typedoc.mjs';

const TYPEDOC_PKG = JSON.stringify({ name: 'typedoc', version: '0.28.20', dependencies: { minimatch: '^10.2.5' } });
const MINIMATCH_10 = JSON.stringify({ name: 'minimatch', version: '10.2.6' });
const MINIMATCH_11 = JSON.stringify({ name: 'minimatch', version: '11.0.19' });
const NODE_UTILS =
  'function glob() {\n  return mini.set.some((row) => mini.matchOne(\n    childPath,\n    row,\n    /* partial */\n    true\n  ));\n}\n';

function withProject(tree: Record<string, string>, fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'mediaforge-patch-'));
  try {
    for (const [rel, content] of Object.entries(tree)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), content);
    }
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('patch-typedoc', () => {
  it('does nothing when node_modules is absent', () => {
    withProject({}, (root) => {
      assert.equal(patchTypedoc(root), 0);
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
        assert.equal(patchTypedoc(root), 0);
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
        assert.equal(patchTypedoc(root), 0);
      },
    );
  });

  it("patches the call once, preferring typedoc's own minimatch", () => {
    withProject(
      {
        'node_modules/typedoc/package.json': TYPEDOC_PKG,
        'node_modules/typedoc/dist/node-utils.js': NODE_UTILS,
        'node_modules/typedoc/node_modules/minimatch/package.json': MINIMATCH_11,
        'node_modules/minimatch/package.json': MINIMATCH_10,
      },
      (root) => {
        assert.equal(patchTypedoc(root), 0);
        const body = readFileSync(join(root, 'node_modules/typedoc/dist/node-utils.js'), 'utf8');
        assert.match(body, /return mini\.match\(childPath\.join\("\/"\), true\);/);
        assert.doesNotMatch(body, /matchOne/);
        // Idempotent: a second run has nothing left to patch.
        assert.equal(patchTypedoc(root), 0);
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
        assert.equal(patchTypedoc(root), 1);
      },
    );
  });
});
