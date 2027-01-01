import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import Module from 'module';
import { promises as fsp, existsSync, realpathSync } from 'fs';
import * as cleanup from './collection-receipt-cleanup';

/**
 * `persist-storage` resolves `<userData>/persist` lazily through Electron's
 * `app`. Stub `electron` before the dynamic import (same pattern as
 * mcp-config.test.ts) so the module writes into a scratch directory.
 */
const originalLoad = (Module as any)._load;
let held = true;
type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const handlers = new Map<string, Handler>();

(Module as any)._load = function (request: string, ...rest: unknown[]) {
  if (request === 'electron') {
    return {
      app: { getPath: () => userData, hasSingleInstanceLock: () => held },
      ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) },
    };
  }
  return originalLoad.apply(Module, [request, ...rest]);
};

type PersistModule = typeof import('./persist-storage');
let mod: PersistModule;
let reviewer: typeof import('./collection-receipt-review');

// One scratch userData for the whole file: `persistDir()` caches its path on
// first use, so every test has to write into the directory the first test
// used. It is removed once, at the end. Removing it after the first test (as
// this file used to) let the later tests re-create it through their own
// mkdir calls, so every test run left an empty whale-persist-* directory in
// the temp folder.
let userData = '';

before(async () => {
  mod = await import('./persist-storage');
  reviewer = await import('./collection-receipt-review');
  userData = await tmpDir();
});

after(async () => {
  (Module as any)._load = originalLoad;
  await fsp.rm(userData, { recursive: true, force: true });
});

async function tmpDir(): Promise<string> {
  return fsp.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-persist-'));
}

function gate() {
  let release!: () => void;
  const done = new Promise<void>((resolve) => { release = resolve; });
  return { release, done };
}

describe('startup receipt maintenance', () => {
  const key = 'persist:whale-root';
  const snapshot = JSON.stringify({ savedsearches: JSON.stringify({ collectionRecovery: [] }) });
  const list = () => handlers.get('persist:listReceiptTemps')!(null);
  const manage = () => handlers.get('persist:manageReceiptTemp')!(null, 'ticket', 'keepOriginal');

  beforeEach(async () => {
    // A fresh startup barrier per simulated app session. Use real handler
    // registration, including the case where the renderer sends IPC first.
    held = true;
    handlers.clear();
    delete require.cache[require.resolve('./persist-storage')];
    delete require.cache[require.resolve('./ipc/persist')];
    mod = await import('./persist-storage');
    await mod.persistDelete(key);
    (await import('./ipc/persist')).registerPersistHandlers();
  });

  it('restricts renderer storage to the profile and read/acknowledge of genuine receipt keys', async () => {
    const receipt = 'collection-' + 'a'.repeat(32);
    const read = handlers.get('persist:read')!;
    const write = handlers.get('persist:write')!;
    const remove = handlers.get('persist:delete')!;
    await write(null, key, snapshot);
    await mod.writeCollectionReceipt(receipt, 'confirmed');
    await assert.rejects(async () => write(null, receipt, 'fake'), /Invalid/);
    await assert.rejects(async () => write(null, key, new Uint8Array()), /Invalid/);
    for (const alias of ['persist_whale-root', 'persist/whale-root', receipt.toUpperCase(), 42]) {
      await assert.rejects(async () => read(null, alias), /Invalid/);
      await assert.rejects(async () => remove(null, alias), /Invalid/);
    }
    assert.equal(await read(null, receipt), 'confirmed');
    assert.equal(await read(null, key), snapshot);
    await remove(null, receipt);
    assert.equal(await read(null, receipt), null);
    await mod.waitForReceiptCleanup();
  });

  it('publishes the barrier before the first read resolves and serializes moves, cleanup and review', async (t) => {
    const entered = gate();
    const moves = gate();
    const cleaning = gate();
    const cleanupStarted = gate();
    const reserved = new Set(['restored.tmp']);
    const recover = t.mock.method(reviewer, 'recoverCollectionReceiptMoves', async () => {
      entered.release();
      await moves.done;
      return reserved;
    });
    const clean = t.mock.method(cleanup, 'cleanupCollectionReceiptTemps', () => {
      cleanupStarted.release();
      return cleaning.done;
    });
    const scan = t.mock.method(reviewer, 'listCollectionReceiptTemps', async () => []);
    const act = t.mock.method(reviewer, 'manageCollectionReceiptTemp', async () => {});
    await mod.persistWrite(key, snapshot);
    const read = mod.persistRead(key);
    const waiting = mod.waitForReceiptCleanup();
    const requests = [list(), manage()];
    assert.equal(await read, snapshot);
    await entered.done;
    await mod.persistWrite(key, '{}');
    assert.equal(await mod.persistRead(key), '{}');
    assert.equal(recover.mock.calls.length, 1);
    assert.equal(clean.mock.calls.length, 0);
    assert.equal(scan.mock.calls.length + act.mock.calls.length, 0);
    moves.release();
    await cleanupStarted.done;
    assert.equal(clean.mock.calls.length, 1);
    assert.equal(clean.mock.calls[0].arguments[1], snapshot);
    assert.equal(clean.mock.calls[0].arguments[3], reserved);
    const base = await fsp.lstat(path.join(userData, 'persist'), { bigint: true });
    assert.equal(clean.mock.calls[0].arguments[4]?.ino, base.ino);
    assert.equal(scan.mock.calls.length + act.mock.calls.length, 0);
    cleaning.release();
    await Promise.all(requests);
    assert.equal(waiting, mod.waitForReceiptCleanup());
    assert.equal(scan.mock.calls.length, 1);
    assert.deepEqual(act.mock.calls[0].arguments, ['ticket', 'keepOriginal']);
  });

  it('starts recovery on an early review even when the profile does not exist', async (t) => {
    const order: string[] = [];
    const clean = t.mock.method(cleanup, 'cleanupCollectionReceiptTemps', async () => {});
    t.mock.method(reviewer, 'recoverCollectionReceiptMoves', async () => {
      order.push('recover');
      return new Set<string>();
    });
    t.mock.method(reviewer, 'listCollectionReceiptTemps', async () => { order.push('list'); return []; });
    t.mock.method(reviewer, 'manageCollectionReceiptTemp', async () => { order.push('manage'); });
    await Promise.all([list(), manage()]);
    assert.equal(await mod.persistRead(key), null);
    await mod.waitForReceiptCleanup();
    assert.deepEqual(order, ['recover', 'list', 'manage']);
    assert.equal(clean.mock.calls.length, 0);
  });

  it('recovers moves without a pending collection checkpoint', async (t) => {
    const recover = t.mock.method(reviewer, 'recoverCollectionReceiptMoves', async () => new Set<string>());
    const clean = t.mock.method(cleanup, 'cleanupCollectionReceiptTemps', async () => {});
    await mod.persistWrite(key, '{}');
    assert.equal(await mod.persistRead(key), '{}');
    await mod.waitForReceiptCleanup();
    assert.equal(recover.mock.calls.length, 1);
    assert.equal(clean.mock.calls.length, 0);
  });

  for (const reason of ['no lock', 'lost lock', 'incomplete', 'failed']) {
    it('skips automatic cleanup when move recovery is unsafe: ' + reason, async (t) => {
      held = reason !== 'no lock';
      t.mock.method(console, 'warn', () => undefined);
      const recover = t.mock.method(reviewer, 'recoverCollectionReceiptMoves', async () => {
        if (reason === 'failed') throw new Error('unavailable');
        if (reason === 'incomplete') return null;
        held = false;
        return new Set<string>();
      });
      const clean = t.mock.method(cleanup, 'cleanupCollectionReceiptTemps', async () => {});
      await mod.persistWrite(key, snapshot);
      assert.equal(await mod.persistRead(key), snapshot);
      await mod.waitForReceiptCleanup();
      assert.equal(await mod.persistRead(key), snapshot);
      await mod.waitForReceiptCleanup();
      assert.equal(clean.mock.calls.length, 0);
      assert.equal(recover.mock.calls.length, reason === 'no lock' ? 0 : 1);
    });
  }

  it('propagates a failed startup read and never cleans an unreadable profile', async (t) => {
    t.mock.method(console, 'error', () => undefined);
    t.mock.method(console, 'warn', () => undefined);
    const recover = t.mock.method(reviewer, 'recoverCollectionReceiptMoves', async () => new Set<string>());
    const clean = t.mock.method(cleanup, 'cleanupCollectionReceiptTemps', async () => {});
    const folder = path.join(userData, 'persist', 'persist_whale-root.json');
    await fsp.mkdir(folder, { recursive: true });
    try {
      await assert.rejects(mod.persistRead(key));
      await mod.waitForReceiptCleanup();
      assert.equal(recover.mock.calls.length + clean.mock.calls.length, 0);
    } finally {
      await fsp.rmdir(folder);
    }
  });

  it('runs cleanup once with no move intents and does not block profile reads on failure', async (t) => {
    t.mock.method(reviewer, 'recoverCollectionReceiptMoves', async () => new Set<string>());
    const warn = t.mock.method(console, 'warn', () => undefined);
    let reject!: (error: Error) => void;
    const pending = new Promise<void>((_resolve, fail) => { reject = fail; });
    const entered = gate();
    const inspect = t.mock.method(cleanup, 'cleanupCollectionReceiptTemps', () => {
      entered.release();
      return pending;
    });
    await mod.persistWrite(key, snapshot);
    assert.equal(await mod.persistRead(key), snapshot);
    await entered.done;
    assert.equal(await mod.persistRead(key), snapshot);
    assert.equal(inspect.mock.calls.length, 1);
    assert.equal(inspect.mock.calls[0].arguments[1], snapshot);
    reject(new Error('volume not available'));
    await mod.waitForReceiptCleanup();
    assert.equal(warn.mock.calls.length, 1);
    assert.equal(await mod.persistRead(key), snapshot);
    assert.equal(inspect.mock.calls.length, 1);
  });

});

describe('redux-persist file storage', () => {
  it('never overwrites an unrelated file hard-linked at the backup name', async () => {
    const file = path.join(userData, 'persist', 'linked-backup.json');
    const draft = path.join(userData, 'draft.txt');
    await fsp.writeFile(draft, 'keep');
    await fsp.link(draft, file + '.bak');
    await fsp.writeFile(file, 'initial');
    await mod.persistWrite('linked-backup', 'new');
    assert.equal(await fsp.readFile(draft, 'utf8'), 'keep');
    assert.equal(await mod.persistRead('linked-backup'), 'new');
  });

  it('rejects profile reads, saves, receipts and purges through a redirected persist folder', async (t) => {
    t.mock.method(console, 'error', () => undefined);
    const dir = path.join(userData, 'persist');
    const moved = path.join(userData, 'original');
    const elsewhere = path.join(userData, 'elsewhere');
    await fsp.mkdir(elsewhere);
    await fsp.writeFile(path.join(elsewhere, 'profile.json'), 'private');
    await fsp.rename(dir, moved);
    try {
      await fsp.symlink(elsewhere, dir, 'junction');
      await assert.rejects(mod.persistRead('profile'), /link|junction/);
      await assert.rejects(mod.persistWrite('profile', 'overwrite'), /link|junction/);
      await assert.rejects(mod.writeCollectionReceipt('collection-' + 'b'.repeat(32), '{}'), /link|junction/);
      await assert.rejects(mod.persistDelete('profile'), /link|junction/);
      assert.deepEqual(await fsp.readdir(elsewhere), ['profile.json']);
      assert.equal(await fsp.readFile(path.join(elsewhere, 'profile.json'), 'utf8'), 'private');
    } finally {
      if ((await fsp.lstat(dir).catch(() => undefined))?.isSymbolicLink()) await fsp.unlink(dir);
      await fsp.rename(moved, dir);
    }
  });

  it('propagates a disappearance between profile inspection and open', async (t) => {
    const file = path.join(userData, 'persist', 'lost.json');
    await fsp.writeFile(file, 'prior state');
    t.mock.method(console, 'error', () => undefined);
    const open = fsp.open;
    t.mock.method(fsp, 'open', async (...args: Parameters<typeof open>) => {
      if (args[0] === file) await fsp.rename(file, file + '.offline');
      return open(...args);
    });
    await assert.rejects(mod.persistRead('lost'), { code: 'ENOENT' });
    assert.equal(await fsp.readFile(file + '.offline', 'utf8'), 'prior state');
  });

  it('aborts when a different profile arrives while backing up', async (t) => {
    const file = path.join(userData, 'persist', 'replaced.json');
    await fsp.writeFile(file, 'initial');
    const rename = fsp.rename;
    t.mock.method(console, 'error', () => undefined);
    t.mock.method(fsp, 'rename', async (...args: Parameters<typeof rename>) => {
      await rename(...args);
      if (args[1] === file + '.bak') {
        await rename(file, file + '.old');
        await fsp.writeFile(file, 'external change');
      }
    });
    await assert.rejects(mod.persistWrite('replaced', 'stale'), /changed/);
    assert.equal(await mod.persistRead('replaced'), 'external change');
    assert.equal(await fsp.readFile(file + '.bak', 'utf8'), 'initial');
  });

  it('preserves the old backup after a failed publish and later saves', async (t) => {
    const file = path.join(userData, 'persist', 'backup-failure.json');
    await fsp.writeFile(file, 'initial');
    await fsp.writeFile(file + '.bak', 'last good');
    const rename = fsp.rename;
    const warn = t.mock.method(console, 'warn', () => undefined);
    const failing = t.mock.method(fsp, 'rename', async (...args: Parameters<typeof rename>) => {
      if (args[1] === file + '.bak') throw new Error('disk full');
      await rename(...args);
    });
    await mod.persistWrite('backup-failure', 'first');
    failing.mock.restore();
    await mod.persistWrite('backup-failure', 'second');
    assert.equal(warn.mock.calls.length, 1);
    assert.equal(await fsp.readFile(file + '.bak', 'utf8'), 'last good');
    assert.equal(await mod.persistRead('backup-failure'), 'second');
  });

  it('orders writes before the first backup and keeps the original backup', async (t) => {
    const file = path.join(userData, 'persist', 'first-save.json');
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, 'initial');
    const entered = gate();
    const resume = gate();
    const rename = fsp.rename;
    let count = 0;
    t.mock.method(fsp, 'rename', async (...args: Parameters<typeof rename>) => {
      if (args[1] === file + '.bak' && ++count === 1) {
        entered.release();
        await resume.done;
      }
      await rename(...args);
    });
    const a = mod.persistWrite('first-save', 'A');
    await entered.done;
    const b = mod.persistWrite('first-save', 'B');
    await new Promise((resolve) => setImmediate(resolve));
    resume.release();
    await Promise.all([a, b]);
    assert.equal(count, 1);
    assert.equal(await mod.persistRead('first-save'), 'B');
    assert.equal(await fsp.readFile(file + '.bak', 'utf8'), 'initial');
  });

  it('round-trips a blob and deletes it (ENOENT on the second delete is fine)', async () => {
    await mod.persistWrite('whale-root', '{"a":1}');
    assert.equal(await mod.persistRead('whale-root'), '{"a":1}');
    await mod.persistDelete('whale-root');
    assert.equal(await mod.persistRead('whale-root'), null);
    await mod.persistDelete('whale-root'); // absent → resolves, not an error
  });

  it('rejects a non-ENOENT read failure instead of returning null', async () => {
    // A directory in the blob's place makes readFile fail with EISDIR — the
    // non-first-run case that used to be collapsed into null (and then let
    // redux-persist rewrite defaults over the real file).
    const dir = path.join(userData, 'persist', 'read-fail.json');
    try {
      await fsp.mkdir(dir, { recursive: true });
      await assert.rejects(mod.persistRead('read-fail'));
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps a one-time .bak of the blob that was read at session start', async () => {
    const file = path.join(userData, 'persist', 'backup-test.json');
    const bak = `${file}.bak`;
    try {
      await mod.persistWrite('backup-test', 'v1');
      assert.equal(existsSync(bak), false, 'first write has nothing to back up');

      await mod.persistWrite('backup-test', 'v2');
      assert.equal(await fsp.readFile(bak, 'utf8'), 'v1');

      await mod.persistWrite('backup-test', 'v3');
      assert.equal(
        await fsp.readFile(bak, 'utf8'),
        'v1',
        'later writes must not overwrite the pre-session backup'
      );
    } finally {
      await fsp.rm(file, { force: true });
      await fsp.rm(bak, { force: true });
    }
  });

  it('rejects when the blob cannot be removed (purge must not fake success)', async () => {
    // `persistDir()` caches on first use, so reuse the first test's userData
    // directory and pick a different key.
    const dir = path.join(userData, 'persist', 'purge-fail.json');
    try {
      // A directory in the blob's place makes unlink fail with EPERM/EISDIR —
      // a non-ENOENT error that used to be logged and swallowed.
      await fsp.mkdir(dir, { recursive: true });
      await assert.rejects(mod.persistDelete('purge-fail'));
      assert.ok(existsSync(dir), 'failed delete must leave the path untouched');
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});
