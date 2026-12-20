import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { before, describe, it } from 'node:test';

/**
 * `scripts/test-mui-lazy.cjs` replaces the eager `@mui/material` barrel with a
 * lazy Proxy in every test process (see `scripts/run-tests.cjs`). These probes
 * run the preload in a fresh process to pin its contract: public exports keep
 * their real identity, unusual exports still fall back to the full barrel, and
 * a test that installs its own `require.cache` mock stays in charge.
 */
const ROOT = path.resolve(__dirname, '..');
const PRELOAD = path.join(ROOT, 'scripts', 'test-mui-lazy.cjs');

function probe(source: string): unknown {
  const result = spawnSync(process.execPath, ['--require', PRELOAD, '-e', source], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    timeout: 30000,
  });
  assert.equal(
    result.status,
    0,
    `probe failed (exit ${result.status})\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`
  );
  return JSON.parse(result.stdout.trim());
}

describe('test-mui-lazy preload', () => {
  let output: {
    esm: boolean;
    same: boolean[];
    fallback: boolean[];
    mock: { same: boolean; Box: string };
  };

  before(() => {
    // One fresh process covers all cases: a cache-installed mock must win
    // before the real barrel is loaded, then removing that mock lets the lazy
    // proxy resolve named exports and fall back to the real barrel.
    output = probe(`
      const Module = require('node:module');
      const file = require.resolve('@mui/material');
      const mock = { Box: function MockBox() {}, __esModule: true };
      Module._cache[file] = { id: file, filename: file, loaded: true, exports: mock };
      const mocked = require('@mui/material');
      const mockResult = { same: mocked === mock, Box: mocked.Box.name };
      delete Module._cache[file];

      const lazy = require('@mui/material');
      const real = require(file);
      const names = [
        'Box', 'Typography', 'ThemeProvider', 'useTheme', 'useMediaQuery', 'colors',
      ];
      const fallback = ['buttonClasses', 'getButtonUtilityClass', 'unstable_composeClasses'];
      console.log(JSON.stringify({
        esm: lazy.__esModule,
        same: names.map((name) => lazy[name] === real[name]),
        fallback: fallback.map((name) => lazy[name] === real[name]),
        mock: mockResult,
      }));
    `) as typeof output;
  });

  it('resolves named exports lazily with the same identity as the real barrel', () => {
    assert.equal(output.esm, true);
    assert.deepEqual(output.same, [true, true, true, true, true, true]);
  });

  it('falls back to the real barrel for exports without a deep module', () => {
    assert.deepEqual(output.fallback, [true, true, true]);
  });

  it('leaves a require.cache-installed mock in charge', () => {
    assert.deepEqual(output.mock, { same: true, Box: 'MockBox' });
  });
});
