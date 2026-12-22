import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs, { promises as fsp } from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import {
  assertLexicallyWithinAllowedRoot,
  assertWithinAllowedRoot,
  getAllowedRoots,
  isConfiguredRoot,
  isReadOnlyPath,
  setAllowedRoots,
  setReadOnlyRoots,
} from '../allowed-roots';
import {
  __resetKnownRootsForTest,
  acceptRootsFromRenderer,
  flushKnownRootsWrites,
  initKnownRoots,
  rememberPickedRoot,
} from '../known-roots';
import { CASE_INSENSITIVE_FS } from '../path-fold';

/**
 * `fs:setAllowedRoots` is the one place the renderer's location list enters
 * the main process, so the handler is pinned end to end: the known-roots
 * filter, the removal diff that closes a location's index.db, the LAN
 * invalidation, the read-only subset and the watcher / migration hand-off.
 * Everything the handler reaches outside this folder is a mock; known-roots
 * and allowed-roots are the real modules.
 */

const require_ = createRequire(__filename);
const TARGET = './fs-roots';
// `typedHandle` binds `ipcMain` when its module loads, so a fresh rig needs a
// fresh copy of it too — a cached one would register into an earlier rig.
const TYPED_MODULE = './typed';
const SAVED_CACHE = new Map<string, NodeJS.Module | undefined>();

type Handler = (event: unknown, ...args: unknown[]) => unknown;

let networkLocationAnswer = 1;
const networkLocationPrompts: string[] = [];

interface RootsRig {
  handlers: Map<string, Handler>;
  /** The renderer's sync push. */
  push: (roots: string[], readOnlyRoots?: string[]) => void;
  closedDbs: string[];
  watched: string[][];
  migrations: string[][];
}

function injectMock(moduleName: string, exports: unknown): void {
  const modulePath = require_.resolve(moduleName);
  if (!SAVED_CACHE.has(modulePath)) {
    SAVED_CACHE.set(modulePath, require_.cache[modulePath]);
  }
  const existing = require_.cache[modulePath];
  require_.cache[modulePath] = {
    id: modulePath,
    filename: modulePath,
    loaded: true,
    exports,
    children: existing?.children ?? [],
    paths: existing?.paths ?? [],
  } as NodeJS.Module;
}

function clearInjectedMocks(): void {
  for (const [modulePath, original] of SAVED_CACHE.entries()) {
    if (original) require_.cache[modulePath] = original;
    else delete require_.cache[modulePath];
  }
  SAVED_CACHE.clear();
}

function buildRig(): RootsRig {
  const rig: RootsRig = {
    handlers: new Map(),
    push: () => undefined,
    closedDbs: [],
    watched: [],
    migrations: [],
  };
  rig.push = (roots, readOnlyRoots) => {
    rig.handlers.get('fs:setAllowedRoots')!({}, roots, readOnlyRoots);
  };
  injectMock('electron', {
    ipcMain: {
      handle: (channel: string, handler: Handler) => {
        rig.handlers.set(channel, handler);
      },
    },
    BrowserWindow: { fromWebContents: () => null },
    dialog: {
      showMessageBoxSync: (...args: unknown[]) => {
        const options = args[0] as { message?: string };
        networkLocationPrompts.push(options.message ?? '');
        return networkLocationAnswer;
      },
    },
  });
  injectMock('../index-worker-host', {
    closeIndexDb: (rootPath: string) => {
      rig.closedDbs.push(rootPath);
      return Promise.resolve();
    },
  });
  injectMock('../dir-watcher', {
    syncWatchedRoots: (roots: string[]) => {
      rig.watched.push(roots);
    },
  });
  injectMock('../migrate-date-tags', {
    triggerStartupMigration: (roots: string[]) => {
      rig.migrations.push(roots);
      return Promise.resolve();
    },
  });
  // A fresh copy of the handler module gives a fresh `lastSyncedRoots`.
  for (const spec of [TARGET, TYPED_MODULE]) {
    try {
      delete require_.cache[require_.resolve(spec)];
    } catch {
      // The module has not been loaded yet.
    }
  }
  require_(TARGET).registerFsRootsHandlers();
  return rig;
}

function captureWarnings(run: () => void): string[] {
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    lines.push(args.map(String).join(' '));
  };
  try {
    run();
  } finally {
    console.warn = original;
  }
  return lines;
}

async function tmpdir(): Promise<string> {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'whale-roots-ipc-'));
}

describe('ipc/fs-roots', () => {
  let userData: string;
  let rootA: string;
  let rootB: string;
  let stranger: string;

  beforeEach(async () => {
    userData = await tmpdir();
    rootA = await tmpdir();
    rootB = await tmpdir();
    stranger = await tmpdir();
    networkLocationAnswer = 1;
    networkLocationPrompts.length = 0;
    initKnownRoots(userData);
    setAllowedRoots([]);
    setReadOnlyRoots([]);
  });

  afterEach(async () => {
    clearInjectedMocks();
    // Let the record's fire-and-forget write finish before its directory goes.
    await flushKnownRootsWrites().catch(() => undefined);
    __resetKnownRootsForTest();
    setAllowedRoots([]);
    setReadOnlyRoots([]);
    for (const dir of [userData, rootA, rootB, stranger]) {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  describe('fs:parentDir', () => {
    it('answers with the directory above the probe', () => {
      const rig = buildRig();
      const probe = path.join(rootA, 'sub');
      assert.equal(
        rig.handlers.get('fs:parentDir')!({}, probe),
        path.dirname(probe)
      );
    });
  });

  describe('fs:setAllowedRoots', () => {
    function stubUncRoot(unc: string, reachable: () => boolean = () => true): () => void {
      const mutableFs = fs as unknown as {
        realpathSync: typeof fs.realpathSync;
        lstatSync: typeof fs.lstatSync;
        statSync: typeof fs.statSync;
      };
      const originalRealpath = mutableFs.realpathSync;
      const originalLstat = mutableFs.lstatSync;
      const originalStat = mutableFs.statSync;
      const isUnc = (target: fs.PathLike): boolean =>
        String(target).toLowerCase().startsWith(unc.toLowerCase());
      const offline = () => Object.assign(new Error('offline test server'), { code: 'ENOENT' });
      mutableFs.realpathSync = ((target: fs.PathLike) => {
        if (isUnc(target)) {
          if (!reachable()) throw offline();
          return unc;
        }
        return originalRealpath(target);
      }) as typeof fs.realpathSync;
      mutableFs.lstatSync = ((target: fs.PathLike) => {
        if (isUnc(target)) {
          if (!reachable()) throw offline();
          return { isSymbolicLink: () => false, isDirectory: () => true } as fs.Stats;
        }
        return originalLstat(target);
      }) as typeof fs.lstatSync;
      mutableFs.statSync = ((target: fs.PathLike) => {
        if (isUnc(target)) {
          if (!reachable()) throw offline();
          return { dev: 1, ino: 0 } as fs.Stats;
        }
        return originalStat(target);
      }) as typeof fs.statSync;
      return () => {
        mutableFs.realpathSync = originalRealpath;
        mutableFs.lstatSync = originalLstat;
        mutableFs.statSync = originalStat;
      };
    }

    it('seeds the location record from the first push and registers every absolute root', async () => {
      const rig = buildRig();
      const relative = path.join('relative', 'dir');
      rig.push([rootA, rootB, relative, '   ', 42 as unknown as string]);

      assert.equal(isConfiguredRoot(rootA), true);
      assert.equal(isConfiguredRoot(rootB), true);
      assert.doesNotThrow(() =>
        assertWithinAllowedRoot(path.join(rootA, 'a.txt'))
      );
      assert.deepEqual(rig.watched, [[rootA, rootB]]);

      await flushKnownRootsWrites();
      const doc = JSON.parse(
        await fsp.readFile(path.join(userData, 'known-roots.json'), 'utf8')
      ) as { roots: string[] };
      assert.deepEqual(doc.roots, [rootA, rootB]);
    });

    it('refuses a location the user never picked once the record is seeded', () => {
      const rig = buildRig();
      rig.push([rootA]);

      const warnings = captureWarnings(() => rig.push([rootA, stranger]));

      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /never picked by the user/);
      assert.equal(isConfiguredRoot(rootA), true);
      assert.equal(isConfiguredRoot(stranger), false);
      assert.throws(
        () => assertWithinAllowedRoot(path.join(stranger, 's.txt')),
        /Refused: path is outside any configured location/
      );
      assert.deepEqual(rig.watched.at(-1), [rootA]);
    });

    it('accepts a location picked in the native dialog after seeding', () => {
      const rig = buildRig();
      rig.push([rootA]);
      rememberPickedRoot(rootB);

      const warnings = captureWarnings(() => rig.push([rootA, rootB]));

      assert.deepEqual(warnings, []);
      assert.equal(isConfiguredRoot(rootB), true);
    });

    it('accepts a UNC network location remembered by main after seeding', { skip: process.platform !== 'win32' }, async () => {
      const rig = buildRig();
      rig.push([rootA]);
      const unc = '\\\\DESKTOP-7RT9AA7\\齿轮箱团队共享文件夹';
      const originalRealpath = fs.realpathSync;
      // Prove that registration uses the offline spelling fallback rather than
      // requiring the test machine to have that real server and share.
      fs.realpathSync = ((target: fs.PathLike) => {
        if (String(target).toLowerCase().startsWith(unc.toLowerCase())) {
          throw Object.assign(new Error('offline test server'), { code: 'ENOENT' });
        }
        return originalRealpath(target);
      }) as typeof fs.realpathSync;
      let warnings: string[];
      try {
        rememberPickedRoot(unc);
        warnings = captureWarnings(() => rig.push([rootA, unc]));
      } finally {
        fs.realpathSync = originalRealpath;
      }

      assert.deepEqual(warnings, []);
      assert.equal(isConfiguredRoot(unc), true);
      assert.doesNotThrow(() => assertLexicallyWithinAllowedRoot(unc));
      await flushKnownRootsWrites();
      const doc = JSON.parse(
        await fsp.readFile(path.join(userData, 'known-roots.json'), 'utf8')
      ) as { roots: string[] };
      assert.ok(doc.roots.includes(unc));
    });

    it('keeps a UNC root accepted when realpath changes between remember and push', { skip: process.platform !== 'win32' }, (t) => {
      const rig = buildRig();
      rig.push([rootA]);
      const unc = '\\\\DESKTOP-7RT9AA7\\齿轮箱团队共享文件夹';
      let reachable = false;
      t.after(stubUncRoot(unc, () => reachable));
      // A successful SMB connection does not guarantee that the first realpath
      // is available. The later push/list must recognise the same UNC root.
      rememberPickedRoot(unc);
      reachable = true;
      const warnings = captureWarnings(() => rig.push([rootA, unc]));
      assert.doesNotThrow(() => assertWithinAllowedRoot(unc));

      assert.deepEqual(warnings, []);
      assert.deepEqual(networkLocationPrompts, [], 'an already remembered root needs no second approval');
    });

    it('accepts an existing persisted UNC root after native approval', { skip: process.platform !== 'win32' }, async (t) => {
      // Simulate a previous install with its local-root seed already written.
      acceptRootsFromRenderer([rootA]);
      const rig = buildRig();
      const unc = '\\\\DESKTOP-7RT9AA7\\齿轮箱团队共享文件夹';
      t.after(stubUncRoot(unc));

      networkLocationAnswer = 0;
      const warnings = captureWarnings(() => rig.push([rootA, unc]));
      assert.deepEqual(warnings, []);
      assert.equal(isConfiguredRoot(unc), true);
      assert.equal(networkLocationPrompts.length, 1);
      assert.ok(networkLocationPrompts[0]?.includes(unc));
      await flushKnownRootsWrites();
      const doc = JSON.parse(
        await fsp.readFile(path.join(userData, 'known-roots.json'), 'utf8')
      ) as { roots: string[] };
      assert.ok(doc.roots.includes(unc));
    });

    it('does not repeatedly prompt after restored UNC approval is declined', { skip: process.platform !== 'win32' }, (t) => {
      acceptRootsFromRenderer([rootA]);
      const rig = buildRig();
      const unc = '\\\\DESKTOP-7RT9AA7\\齿轮箱团队共享文件夹';
      t.after(stubUncRoot(unc));

      networkLocationAnswer = 1;
      const first = captureWarnings(() => rig.push([rootA, unc]));
      const second = captureWarnings(() => rig.push([rootA, unc]));

      assert.equal(isConfiguredRoot(unc), false);
      assert.equal(first.length, 1);
      assert.equal(second.length, 1);
      assert.equal(networkLocationPrompts.length, 1);

      rig.push([rootA]);
      captureWarnings(() => rig.push([rootA, unc]));
      assert.equal(networkLocationPrompts.length, 1, 'renderer removal/re-add cannot reset the one-shot prompt');

      // The explicit network-location dialog remains available: its main-side
      // connect handler remembers the root before the renderer pushes it again.
      rememberPickedRoot(unc);
      captureWarnings(() => rig.push([rootA, unc]));
      assert.equal(networkLocationPrompts.length, 1);
    });

    it('does not offer unknown UNC roots after the first root sync', { skip: process.platform !== 'win32' }, () => {
      const rig = buildRig();
      rig.push([rootA]);
      const unc = '\\\\DESKTOP-7RT9AA7\\齿轮箱团队共享文件夹';
      networkLocationAnswer = 0;
      const warnings = captureWarnings(() => rig.push([rootA, unc]));
      assert.equal(warnings.length, 1);
      assert.deepEqual(networkLocationPrompts, []);
      assert.deepEqual(rig.watched.at(-1), [rootA]);
    });

    it('does not silently seed an unapproved UNC root on the first push', { skip: process.platform !== 'win32' }, async () => {
      const rig = buildRig();
      const unc = '\\\\DESKTOP-7RT9AA7\\齿轮箱团队共享文件夹';
      networkLocationAnswer = 1;
      const warnings = captureWarnings(() => rig.push([rootA, unc]));
      assert.equal(warnings.length, 1);
      assert.equal(networkLocationPrompts.length, 1);
      assert.deepEqual(rig.watched.at(-1), [rootA]);
      await flushKnownRootsWrites();
      const doc = JSON.parse(
        await fsp.readFile(path.join(userData, 'known-roots.json'), 'utf8')
      ) as { roots: string[] };
      assert.deepEqual(doc.roots, [rootA]);
    });

    it('never offers the IPC$ sign-in share as a restored location', { skip: process.platform !== 'win32' }, () => {
      const rig = buildRig();
      const ipc = '\\\\DESKTOP-7RT9AA7\\IPC$';
      networkLocationAnswer = 0;
      const warnings = captureWarnings(() => rig.push([rootA, ipc]));
      assert.equal(warnings.length, 1);
      assert.deepEqual(networkLocationPrompts, []);
      assert.deepEqual(rig.watched.at(-1), [rootA]);
    });

    it('keeps read-only marks to accepted locations only', () => {
      const rig = buildRig();
      rig.push([rootA, rootB]);
      rig.push([rootA, rootB], [rootA, stranger]);

      assert.equal(isReadOnlyPath(path.join(rootA, 'a.txt')), true);
      assert.equal(isReadOnlyPath(path.join(rootB, 'b.txt')), false);
      assert.equal(isReadOnlyPath(stranger), false);
    });

    it('drops a read-only mark together with its location', () => {
      const rig = buildRig();
      rig.push([rootA, rootB], [rootB]);
      assert.equal(isReadOnlyPath(path.join(rootB, 'b.txt')), true);

      // The stale entry for the removed location must not outlive it.
      rig.push([rootA], [rootB]);

      assert.equal(isReadOnlyPath(path.join(rootB, 'b.txt')), false);
    });

    it('closes the index of a removed location', () => {
      const rig = buildRig();
      rig.push([rootA, rootB]);

      rig.push([rootA]);

      assert.deepEqual(rig.closedDbs, [rootB]);
      assert.equal(isConfiguredRoot(rootA), true);
      assert.equal(isConfiguredRoot(rootB), false);
      assert.deepEqual(rig.watched.at(-1), [rootA]);
    });

    it('leaves the index alone when the same locations come back in another order', () => {
      const rig = buildRig();
      rig.push([rootA, rootB]);

      rig.push([rootB, rootA]);

      assert.deepEqual(rig.closedDbs, []);
      assert.equal(isConfiguredRoot(rootA), true);
      assert.equal(isConfiguredRoot(rootB), true);
    });

    it('treats a trailing separator as the same location', () => {
      const rig = buildRig();
      rig.push([rootA, rootB]);

      rig.push([`${rootA}${path.sep}`, rootB]);

      assert.deepEqual(rig.closedDbs, []);
    });

    it(
      'treats another letter case as the same location',
      { skip: !CASE_INSENSITIVE_FS },
      () => {
        const rig = buildRig();
        rig.push([rootA, rootB]);

        rig.push([rootA.toUpperCase(), rootB]);

        assert.deepEqual(rig.closedDbs, []);
      }
    );

    it('hands the accepted roots to the watcher and the startup migration on every push', () => {
      const rig = buildRig();
      rig.push([rootA]);
      rig.push([rootA, stranger]);

      assert.equal(rig.migrations.length, 2);
      assert.deepEqual(rig.migrations[0], getAllowedRoots());
      assert.deepEqual(rig.migrations[1], getAllowedRoots());
      assert.deepEqual(rig.watched, [[rootA], [rootA]]);
    });
  });
});
