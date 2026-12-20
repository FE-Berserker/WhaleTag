import assert from 'node:assert/strict';
import Module from 'node:module';
import { after, before, beforeEach, describe, it } from 'node:test';

/**
 * The keep-awake switch of folder sharing (docs/22 §3.7): one power save
 * blocker of the right kind, held while the switch is on and released when it
 * is off. Electron is stubbed with a recording powerSaveBlocker and the config
 * module with an in-memory switch, so no file is read. The switch's own
 * persistence and its ride through an apply are in share.test.ts.
 */

const calls: string[] = [];
const active = new Set<number>();
let seq = 0;
const electronStub: any = {
  powerSaveBlocker: {
    start: (type: string) => {
      calls.push(`start:${type}`);
      const id = ++seq;
      active.add(id);
      return id;
    },
    isStarted: (id: number) => active.has(id),
    stop: (id: number) => {
      calls.push(`stop:${id}`);
      return active.delete(id);
    },
  },
};

/** What `getWinShareConfig` answers: the saved switch, or a failure. */
let saved: { keepAwake?: boolean } = {};
let configError: Error | null = null;
const configStub = {
  getWinShareConfig: () => {
    if (configError) throw configError;
    return { users: [], shares: [], ...(saved.keepAwake ? { keepAwake: true } : {}) };
  },
};

const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, ...rest: unknown[]) {
  if (request === 'electron') return electronStub;
  if (request === './config') return configStub;
  return originalLoad.apply(Module, [request, ...rest]);
};

type KeepAwakeModule = typeof import('./keep-awake');
let mod: KeepAwakeModule;
before(async () => {
  mod = await import('./keep-awake');
});
after(() => {
  (Module as any)._load = originalLoad;
});
beforeEach(() => {
  mod.__resetKeepAwakeForTest();
  calls.length = 0;
  active.clear();
  seq = 0;
  saved = {};
  configError = null;
});

describe('keep-awake', () => {
  it('holds one blocker that lets the screen turn off, and none while off', () => {
    assert.equal(mod.isKeepAwakeActive(), false);
    assert.equal(mod.setKeepAwake(true), true);
    assert.equal(mod.isKeepAwakeActive(), true);
    assert.deepEqual(calls, ['start:prevent-app-suspension']);
    // On again: the one blocker stays, a second is not taken.
    assert.equal(mod.setKeepAwake(true), true);
    assert.deepEqual(calls, ['start:prevent-app-suspension']);

    assert.equal(mod.setKeepAwake(false), false);
    assert.equal(mod.isKeepAwakeActive(), false);
    assert.deepEqual(calls, ['start:prevent-app-suspension', 'stop:1']);
    // Off again: nothing to release.
    assert.equal(mod.setKeepAwake(false), false);
    assert.equal(calls.length, 2);

    // On once more: a fresh blocker.
    mod.setKeepAwake(true);
    assert.deepEqual(calls.slice(2), ['start:prevent-app-suspension']);
  });

  it('at startup holds the blocker only when the saved switch is on', () => {
    assert.equal(mod.restoreKeepAwake(), false);
    assert.deepEqual(calls, []);
    saved = { keepAwake: false };
    assert.equal(mod.restoreKeepAwake(), false);
    assert.deepEqual(calls, []);
    saved = { keepAwake: true };
    assert.equal(mod.restoreKeepAwake(), true);
    assert.equal(mod.isKeepAwakeActive(), true);
    assert.deepEqual(calls, ['start:prevent-app-suspension']);
  });

  it('a config that cannot be read is logged, and nothing is held', () => {
    saved = { keepAwake: true };
    configError = new Error('win-share.json: EACCES');
    const warnings: unknown[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args);
    try {
      assert.equal(mod.restoreKeepAwake(), false);
    } finally {
      console.warn = originalWarn;
    }
    assert.equal(mod.isKeepAwakeActive(), false);
    assert.deepEqual(calls, []);
    assert.equal(warnings.length, 1);
    assert.match(String((warnings[0] as unknown[])[0]), /keep-awake could not be restored/);
  });

  it('releases the blocker when the app stops', () => {
    mod.setKeepAwake(true);
    assert.equal(mod.isKeepAwakeActive(), true);
    mod.stopKeepAwake();
    assert.equal(mod.isKeepAwakeActive(), false);
    assert.deepEqual(calls, ['start:prevent-app-suspension', 'stop:1']);
  });
});
