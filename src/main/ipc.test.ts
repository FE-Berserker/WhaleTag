/**
 * Regression test for `shell:revealAndSelect` — the right-click "Reveal in
 * File Explorer" handler. Pre-fix this was silently broken on Windows:
 *   - The implementation used `child_process.execFile('explorer.exe',
 *     ['/select,<path>'])` which mis-parses paths containing spaces,
 *     commas, or non-ASCII on Win10/11.
 *   - The `run` helper always resolved (never rejected), so spawn failures
 *     vanished into a console.warn with no UI feedback.
 *
 * These tests pin down the contract so a future refactor can't reintroduce
 * either bug:
 *   - Windows: `shell.showItemInFolder(path)` is the only FS touch.
 *   - macOS:   `execFile('open', ['-R', path])`.
 *   - Linux:   `execFile('xdg-open', [parent])` then
 *              `execFile('nautilus', ['--select', path])`; the first is
 *              best-effort (`tolerateNonZeroExit`) and the second must
 *              surface failures.
 *   - Spawn errors reject (not resolve) so the renderer can show an error
 *     instead of closing the menu with no feedback.
 *
 * Mocking strategy: Electron 42's bundled `node:test` predates
 * `t.mock.module` (probed — `t.mock` and `mock.*` are empty). We work
 * around this by populating `require.cache` with stub entries for
 * `electron` and `child_process` before the dynamic `import('./ipc')`.
 * `ipc.ts` is compiled to CommonJS by ts-node, so `require('electron')`
 * picks up the stub. The original cached entries (if any) are restored in
 * afterEach so other test files aren't poisoned.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { createRequire } from 'module';
import { existsSync, promises as fsp, realpathSync } from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { setAllowedRoots, getAllowedRoots, setProtectedDirs, setReadOnlyRoots } from './allowed-roots';
import { samplePackFor } from '../shared/sample-library';
import type { AppHandlerDeps } from './ipc/app';
import { clearPickedFiles, isPickedFile } from './picked-sources';
import { closeAllWatchers } from './dir-watcher';
import {
  __resetKnownRootsForTest,
  flushKnownRootsWrites,
  initKnownRoots,
  isKnownRoot,
} from './known-roots';
import { setDriveTypeQueryForTests } from './services/trash-support';
import { pendingStartupMigrationForTests } from './migrate-date-tags';

// tsconfig.json has `module: CommonJS`, so `import.meta.url` is not
// available. `__filename` is the CommonJS equivalent — the test file
// runs through ts-node/register, which sets it.
const require_ = createRequire(__filename);

// The 2026-07-18 god-file split moved the handlers from `ipc.ts` into
// `ipc/*.ts` domain modules (docs/01 §13). Every one of them must be dropped
// from require.cache between tests so each rig re-evaluates them against
// the freshly injected `electron` / `child_process` stubs — clearing only
// `./ipc` (the registrar) would leave the domain modules pinned to a stale
// stub from an earlier test.
const IPC_MODULE_SPECS = [
  './ipc',
  './ipc/app',
  // Imported by ipc/app and ipc/fs-read; binds `ipcMain` at module load.
  './ipc/typed',
  './ipc/fs-read',
  './ipc/fs-write',
  './ipc/fs-roots',
  './ipc/dialogs',
  // Imported by the registrar; reads the `electron` stub's dialog at call time.
  './ipc/onboarding',
  './ipc/shell',
  './ipc/search-index',
  './ipc/meta',
  './ipc/thumbnails',
  './ipc/extensions',
  './ipc/window',
  './ipc/persist',
  // Imported by `ipc/fs-write`; reads the `electron` stub at module load.
  './executable-launch',
  // Imported by ./ipc/fs-write; prompts through the `electron` stub's dialog.
  './permanent-delete',
  // Imported by ./ipc/fs-write; touches electron.shell, so it must be
  // re-evaluated against the stub of every rig.
  './services/fs-write',
];

function clearIpcModuleCache(): void {
  for (const spec of IPC_MODULE_SPECS) {
    try {
      delete require_.cache[require_.resolve(spec)];
    } catch {
      // Module not resolvable yet (never required) — nothing to clear.
    }
  }
}

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown> | unknown;
type Listener = (...args: unknown[]) => void;

/** Outcome for the next (or current call index) `execFile` invocation. */
type ExecOutcome = 'success' | 'exit-error' | 'spawn-error';

interface TestRig {
  ipcHandlers: Map<string, Handler>;
  showItemInFolderCalls: { args: unknown[] }[];
  execFileCalls: { args: unknown[] }[];
  /** Per-call outcome. Index aligns with the call sequence. */
  outcomes: ExecOutcome[];
  /** Directory paths the stubbed native folder dialog returns (empty = cancel). */
  dialogPaths: string[];
  /** Path the stubbed native image-open dialog returns (empty = cancel). */
  imageDialogPaths: string[];
  /** Path the stubbed native save dialog returns (empty = cancel). */
  saveDialogPaths: string[];
  /** Options of every `dialog.showSaveDialog` the handlers showed. */
  saveDialogPrompts: { defaultPath?: string }[];
  /** Every `shell.openPath` argument, in order. */
  openPathCalls: string[];
  /** Options of every `dialog.showMessageBox` the handlers showed. */
  messageBoxes: { options: Record<string, unknown> }[];
  /**
   * Response index the next `dialog.showMessageBox` resolves with
   * (0 = first button, 1 = second). Indexed per call; defaults to 1
   * (Cancel) so a test must opt in to approve a launch.
   */
  messageBoxResponses: number[];
  /** Listeners registered through `ipcMain.on`, by channel. */
  ipcListeners: Map<string, Listener>;
  /** Calls into the stubbed auto-update module, recorded as `name:argument`. */
  autoUpdateCalls: string[];
  /** Subscriptions the `app:*` domain made on the stubbed auto-update bus. */
  autoUpdateSubscriptions: Map<string, (...args: unknown[]) => void>;
  /** Everything the handlers pushed to live windows (`webContents.send`). */
  sentMessages: { channel: string; payload: unknown }[];
  /**
   * Register every domain with no-op lifecycle deps; pass overrides to
   * observe what the `app:*` channels hand back to the window owner.
   */
  registerIpcHandlers: (deps?: Partial<AppHandlerDeps>) => void;
}

const SAVED_CACHE = new Map<string, NodeJS.Module | undefined>();

function injectMock(moduleName: string, exports: unknown): void {
  const modulePath = require_.resolve(moduleName);
  if (!SAVED_CACHE.has(modulePath)) {
    SAVED_CACHE.set(modulePath, require_.cache[modulePath]);
  }
  const existing = require_.cache[modulePath];
  // Reuse the original children / paths so dependents keep working.
  const stub: NodeJS.Module = {
    id: modulePath,
    filename: modulePath,
    loaded: true,
    exports,
    children: existing?.children ?? [],
    paths: existing?.paths ?? [],
  } as NodeJS.Module;
  require_.cache[modulePath] = stub;
}

function clearInjectedMocks(): void {
  for (const [modulePath, original] of SAVED_CACHE.entries()) {
    if (original) {
      require_.cache[modulePath] = original;
    } else {
      delete require_.cache[modulePath];
    }
  }
  SAVED_CACHE.clear();
}

function setPlatform(p: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: p, configurable: true });
}

async function buildRig(): Promise<TestRig> {
  const ipcHandlers = new Map<string, Handler>();
  const showItemInFolderCalls: { args: unknown[] }[] = [];
  const execFileCalls: { args: unknown[] }[] = [];
  const outcomes: ExecOutcome[] = [];
  const dialogPaths: string[] = [];
  const imageDialogPaths: string[] = [];
  const saveDialogPaths: string[] = [];
  const saveDialogPrompts: { defaultPath?: string }[] = [];
  const openPathCalls: string[] = [];
  const messageBoxes: { options: Record<string, unknown> }[] = [];
  const messageBoxResponses: number[] = [];
  const ipcListeners = new Map<string, Listener>();
  const autoUpdateCalls: string[] = [];
  const autoUpdateSubscriptions = new Map<
    string,
    (...args: unknown[]) => void
  >();
  const sentMessages: { channel: string; payload: unknown }[] = [];
  // One live window (records what is pushed to it) and one already
  // destroyed (must never be touched).
  const liveWindows = [
    {
      isDestroyed: () => false,
      webContents: {
        send: (channel: string, payload: unknown) => {
          sentMessages.push({ channel, payload });
        },
      },
    },
    {
      isDestroyed: () => true,
      webContents: {
        send: () => {
          throw new Error('a destroyed window must not be messaged');
        },
      },
    },
  ];

  // Inject `electron` stub. `ipc.ts` uses named imports, which the
  // CommonJS interop layer resolves from the default export. Setting the
  // same object on both keeps every import style happy.
  const electronStub = {
    ipcMain: {
      handle: (channel: string, handler: Handler) => {
        ipcHandlers.set(channel, handler);
      },
      // Fire-and-forget channels (`drag:startFile`, the `app:*` family)
      // are recorded so tests can drive them.
      on: (channel: string, listener: Listener) => {
        ipcListeners.set(channel, listener);
      },
    },
    shell: {
      showItemInFolder: (...args: unknown[]) => {
        showItemInFolderCalls.push({ args });
      },
      // A real trash move removes the entry from its original place.
      trashItem: async (target: string) => {
        await fsp.rm(target, { recursive: true, force: true });
      },
      // `openNative` resolves '' on success (Electron returns an error string
      // only on failure).
      openPath: async (target: string) => {
        openPathCalls.push(target);
        return '';
      },
    },
    dialog: {
      // The folder picker asks for `openDirectory`, the image picker for
      // `openFile`; each has its own scripted answer.
      showOpenDialog: async (options?: { properties?: string[] }) => {
        const paths = options?.properties?.includes('openFile')
          ? imageDialogPaths
          : dialogPaths;
        return {
          canceled: paths.length === 0,
          filePaths: [...paths],
        };
      },
      showSaveDialog: async (options?: { defaultPath?: string }) => {
        saveDialogPrompts.push({ defaultPath: options?.defaultPath });
        return {
          canceled: saveDialogPaths.length === 0,
          filePath: saveDialogPaths[saveDialogPaths.length - 1],
        };
      },
      // Approval prompts (`fs:openNative` launches, `shell:runCommand`):
      // record the options and answer with the scripted button index.
      showMessageBox: async (...args: unknown[]) => {
        const last = args[args.length - 1] as Record<string, unknown>;
        messageBoxes.push({ options: last });
        const index = messageBoxes.length - 1;
        return { response: messageBoxResponses[index] ?? 1, checkboxChecked: false };
      },
    },
    clipboard: { writeText: () => undefined },
    nativeImage: {
      createFromPath: () => null,
      createFromBuffer: () => null,
    },
    // Tests pass a bare `{}` as the IPC event, so no window is ever found
    // and prompts render unparented.
    BrowserWindow: class {
      static fromWebContents(): null {
        return null;
      }
      static getAllWindows() {
        return liveWindows;
      }
    },
  };
  injectMock('electron', electronStub);

  // Inject `child_process` stub. The real handler calls
  // `execFile(cmd, args, opts, callback)`, so the stub matches.
  const childProcessStub = {
    exec: () => undefined,
    execFile: (
      cmd: unknown,
      args: unknown,
      _opts: unknown,
      cb: (err: { code?: number; message: string } | null) => void
    ) => {
      execFileCalls.push({ args: [cmd, args] });
      const child = new EventEmitter();
      const outcome = outcomes[execFileCalls.length - 1] ?? 'success';
      setImmediate(() => {
        if (outcome === 'spawn-error') {
          child.emit('error', new Error('spawn ENOENT'));
          return;
        }
        if (outcome === 'exit-error') {
          cb({ code: 1, message: 'exited 1' });
          return;
        }
        cb(null);
      });
      return child;
    },
  };
  injectMock('child_process', childProcessStub);

  // `ipc/app` binds the `app:update-*` channels to auto-update.ts, whose
  // module load pulls in electron-updater. The update logic has its own
  // tests (auto-update.test.ts); here the transports are stubs.
  injectMock('./auto-update', {
    checkForUpdates: async () => {
      autoUpdateCalls.push('checkForUpdates');
      return { updateAvailable: false };
    },
    downloadUpdate: async () => {
      autoUpdateCalls.push('downloadUpdate');
      return { downloaded: false };
    },
    quitAndInstall: () => {
      autoUpdateCalls.push('quitAndInstall');
    },
    setAutoUpdateCheckEnabled: (enabled: boolean) => {
      autoUpdateCalls.push(`setAutoUpdateCheckEnabled:${String(enabled)}`);
    },
    subscribe: (name: string, listener: (...args: unknown[]) => void) => {
      autoUpdateSubscriptions.set(name, listener);
    },
  });

  // Now require the module under test. `require_` is from
  // `createRequire(__filename)` so the resolution is relative to this
  // test file. `require.cache` is the mechanism that lets the stubs
  // above intercept `require('electron')` / `require('child_process')`
  // from inside the `ipc/*` modules. (Await `import()` would try to
  // resolve as ESM, which doesn't auto-resolve `.ts` under ts-node.)
  // Drop any cached ipc modules from a prior test in this run so the next
  // `require_('./ipc')` re-evaluates them against the freshly injected
  // `electron` / `child_process` stubs.
  clearIpcModuleCache();
  const mod = require_('./ipc');
  return {
    ipcHandlers,
    showItemInFolderCalls,
    execFileCalls,
    outcomes,
    dialogPaths,
    imageDialogPaths,
    saveDialogPaths,
    saveDialogPrompts,
    openPathCalls,
    messageBoxes,
    messageBoxResponses,
    ipcListeners,
    autoUpdateCalls,
    autoUpdateSubscriptions,
    sentMessages,
    registerIpcHandlers: (deps: Partial<AppHandlerDeps> = {}) =>
      mod.registerIpcHandlers({
        crashLogPath: () => '',
        onPersistFlushed: () => undefined,
        requestMainWindowClose: () => undefined,
        requestUpdateInstall: (install: () => void) => install(),
        ...deps,
      }),
  };
}

describe('shell:revealAndSelect handler', () => {
  const originalPlatform = process.platform;
  let rig: TestRig;

  beforeEach(async () => {
    // Each test gets a fresh dynamic import; the previous test's module
    // record is invalidated by clearing the require.cache below.
    clearInjectedMocks();
    rig = await buildRig();
    // Reveal is a UX gesture (no realpath stage) but still takes the lexical
    // allowed-roots gate: the fixture paths below must be inside a location.
    setAllowedRoots(['C:\\Users\\foo', '/Users/foo', '/home/foo']);
  });

  afterEach(() => {
    setPlatform(originalPlatform);
    setAllowedRoots([]);
    clearInjectedMocks();
    // Also wipe the ipc modules themselves from the cache so the next test
    // re-runs their top-level imports against fresh stubs.
    clearIpcModuleCache();
  });

  it('refuses a path outside every location before touching the OS or the filesystem', async () => {
    // `stat` / `openPath` / `showItemInFolder` on an attacker-supplied UNC
    // path would make the main process open an SMB session (Windows
    // auto-authenticates → credential-hash disclosure). The lexical gate
    // refuses before any of that — no execFile, no shell call.
    setPlatform('win32');
    rig.registerIpcHandlers();

    for (const [channel, target] of [
      ['shell:revealPath', '\\\\attacker.example\\s\\x'],
      ['shell:revealPath', 'C:\\Users\\stranger\\file.txt'],
      ['shell:revealAndSelect', '\\\\attacker.example\\s\\x'],
    ] as const) {
      await assert.rejects(
        async () => {
          await rig.ipcHandlers.get(channel)!({}, target);
        },
        /Refused: path is outside any configured location/,
        `${channel} must refuse ${target}`
      );
    }
    assert.equal(rig.showItemInFolderCalls.length, 0);
    assert.equal(rig.execFileCalls.length, 0);

    // Fail closed with no locations, like every other guarded channel.
    setAllowedRoots([]);
    await assert.rejects(
      async () => {
        await rig.ipcHandlers.get('shell:revealPath')!({}, 'C:\\Users\\foo\\bar.md');
      },
      /Refused: no configured locations/
    );
  });

  it('Windows: routes through shell.showItemInFolder (no execFile)', async () => {
    setPlatform('win32');
    rig.registerIpcHandlers();

    const handler = rig.ipcHandlers.get('shell:revealAndSelect');
    assert.ok(handler, 'shell:revealAndSelect handler should be registered');
    await handler!({}, 'C:\\Users\\foo\\file with space.txt');

    assert.equal(
      rig.showItemInFolderCalls.length,
      1,
      'shell.showItemInFolder must be called once on Windows'
    );
    assert.equal(
      rig.showItemInFolderCalls[0].args[0],
      'C:\\Users\\foo\\file with space.txt',
      'showItemInFolder should receive the full path verbatim'
    );
    assert.equal(
      rig.execFileCalls.length,
      0,
      'execFile must not be called on Windows (regression: pre-fix used explorer.exe /select,<path>)'
    );
  });

  it('macOS: spawns `open -R <path>`', async () => {
    setPlatform('darwin');
    rig.registerIpcHandlers();

    const handler = rig.ipcHandlers.get('shell:revealAndSelect')!;
    await handler({}, '/Users/foo/bar.md');

    assert.equal(rig.execFileCalls.length, 1);
    const [cmd, args] = rig.execFileCalls[0].args as [string, string[]];
    assert.equal(cmd, 'open');
    assert.deepEqual(args, ['-R', '/Users/foo/bar.md']);
  });

  it('macOS: spawn errors reject (not silently resolve)', async () => {
    setPlatform('darwin');
    rig.registerIpcHandlers();
    rig.outcomes.push('spawn-error');

    const handler = rig.ipcHandlers.get('shell:revealAndSelect')!;
    await assert.rejects(
      async () => {
        await handler({}, '/Users/foo/bar.md');
      },
      /spawn ENOENT/,
      'spawn failures must reject so the renderer can show an error'
    );
  });

  it('Linux: asks D-Bus FileManager1 first and stops on success', async () => {
    setPlatform('linux');
    rig.registerIpcHandlers();

    const handler = rig.ipcHandlers.get('shell:revealAndSelect')!;
    await handler({}, '/home/foo/bar.md');

    assert.equal(
      rig.execFileCalls.length,
      1,
      'a working D-Bus ShowItems call is the select-capable step; no CLI fallback needed'
    );
    const [cmd, args] = rig.execFileCalls[0].args as [string, string[]];
    assert.equal(cmd, 'dbus-send');
    assert.equal(args[0], '--session');
    assert.ok(args.includes('org.freedesktop.FileManager1.ShowItems'));
    assert.ok(
      args.some((a) => a.startsWith('array:string:file:') && a.endsWith('bar.md')),
      'the file URI must be passed to ShowItems'
    );
  });

  it('Linux: a failing D-Bus call falls through to nautilus --select', async () => {
    setPlatform('linux');
    rig.registerIpcHandlers();
    rig.outcomes.push('exit-error'); // no FileManager1 service listening
    rig.outcomes.push('success'); // nautilus works

    const handler = rig.ipcHandlers.get('shell:revealAndSelect')!;
    await handler({}, '/home/foo/bar.md');
    assert.equal(rig.execFileCalls.length, 2);
    const [cmd, args] = rig.execFileCalls[1].args as [string, string[]];
    assert.equal(cmd, 'nautilus');
    assert.deepEqual(args, ['--select', '/home/foo/bar.md']);
  });

  it('Linux: missing managers are skipped and xdg-open is the last resort', async () => {
    setPlatform('linux');
    rig.registerIpcHandlers();
    rig.outcomes.push('spawn-error'); // dbus-send missing
    rig.outcomes.push('spawn-error'); // nautilus missing
    rig.outcomes.push('spawn-error'); // dolphin missing
    rig.outcomes.push('success'); // xdg-open opens the folder

    const handler = rig.ipcHandlers.get('shell:revealAndSelect')!;
    await handler({}, '/home/foo/bar.md');
    assert.equal(rig.execFileCalls.length, 4);
    const [cmd, args] = rig.execFileCalls[3].args as [string, string[]];
    assert.equal(cmd, 'xdg-open');
    assert.deepEqual(args, ['/home/foo']);
  });

  it('Linux: every step failing rejects so the user sees an error', async () => {
    setPlatform('linux');
    rig.registerIpcHandlers();
    rig.outcomes.push('spawn-error', 'spawn-error', 'spawn-error', 'spawn-error');

    const handler = rig.ipcHandlers.get('shell:revealAndSelect')!;
    await assert.rejects(
      async () => {
        await handler({}, '/home/foo/bar.md');
      },
      /Could not reveal .* in a file manager: .*xdg-open/,
      'the aggregated error must name the steps that were tried'
    );
  });
});

/**
 * Read-side confinement (docs/13 §10): `fs:readFileBase64` / `fs:readTextFile` /
 * `fs:openNative` must refuse paths outside the configured locations —
 * previously they were bare `fsp.readFile` / `shell.openPath`, so an
 * extension iframe (`openLinkExternally`) could read or
 * OS-launch anything on disk. The guard is the same
 * `assertWithinAllowedRoot` the write channels use, so it fails CLOSED when
 * no roots are registered.
 */
describe('read-side allowedRoots guards', () => {
  let rig: TestRig;
  let root: string;

  beforeEach(async () => {
    clearInjectedMocks();
    rig = await buildRig();
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-read-guard-'));
    setAllowedRoots([root]);
    rig.registerIpcHandlers();
  });

  afterEach(async () => {
    setAllowedRoots([]);
    clearInjectedMocks();
    clearIpcModuleCache();
    await fsp.rm(root, { recursive: true, force: true });
  });

  it('fs:readFileBase64 reads inside, refuses outside', async () => {
    const inside = path.join(root, 'a.txt');
    await fsp.writeFile(inside, 'hello');
    const handler = rig.ipcHandlers.get('fs:readFileBase64')!;
    assert.equal(Buffer.from((await handler({}, inside)) as string, 'base64').toString('utf8'), 'hello');
    await assert.rejects(
      async () => handler({}, path.join(os.tmpdir(), 'whale-outside.bin')),
      /Refused/
    );
  });

  it('fs:readTextFile reads inside, refuses outside', async () => {
    const inside = path.join(root, 'note.txt');
    await fsp.writeFile(inside, 'hello whale', 'utf8');
    const handler = rig.ipcHandlers.get('fs:readTextFile')!;
    assert.equal(await handler({}, inside), 'hello whale');
    await assert.rejects(
      async () => handler({}, path.join(os.tmpdir(), 'outside.txt')),
      /Refused/
    );
  });

  it('fs:openNative opens inside, refuses outside', async () => {
    const inside = path.join(root, 'a.txt');
    await fsp.writeFile(inside, 'x');
    const handler = rig.ipcHandlers.get('fs:openNative')!;
    await handler({}, inside); // resolves — stubbed shell.openPath returns ''
    await assert.rejects(
      async () => handler({}, 'C:\\Windows\\System32\\cmd.exe'),
      /Refused/
    );
  });

  it('fs:openNative converts file:// URLs before the root check', async () => {
    const inside = path.join(root, 'a.txt');
    await fsp.writeFile(inside, 'x');
    const handler = rig.ipcHandlers.get('fs:openNative')!;
    // drawio link clicks arrive as URLs; the guard must see the real path.
    await handler({}, pathToFileURL(inside).href);
    await assert.rejects(
      async () => handler({}, pathToFileURL(path.join(os.tmpdir(), 'out.txt')).href),
      /Refused/
    );
  });

  it('fs:openNative refuses outside paths before it would ever prompt', async () => {
    const handler = rig.ipcHandlers.get('fs:openNative')!;
    await assert.rejects(async () => handler({}, 'C:\\Windows\\System32\\cmd.exe'), /Refused/);
    assert.equal(rig.messageBoxes.length, 0);
    assert.equal(rig.openPathCalls.length, 0);
  });

  it('thumbnail:get refuses a file outside every allowed root', async () => {
    const handler = rig.ipcHandlers.get('thumbnail:get')!;
    await assert.rejects(
      async () => handler({}, path.join(os.tmpdir(), 'outside.jpg')),
      /Refused/
    );
  });

  it('fs:zipEntries refuses an archive path outside the locations', async () => {
    const inside = path.join(root, 'a.txt');
    await fsp.writeFile(inside, 'x');
    const handler = rig.ipcHandlers.get('fs:zipEntries')!;
    await assert.rejects(
      async () => handler({}, [inside], path.join(os.tmpdir(), 'evil.zip')),
      /Refused/
    );
  });

  it('fs:listDirectory lists inside an allowed root and refuses outside', async () => {
    await fsp.writeFile(path.join(root, 'one.txt'), 'x');
    await fsp.mkdir(path.join(root, 'sub'));
    const handler = rig.ipcHandlers.get('fs:listDirectory')!;
    const entries = (await handler({}, root)) as { name: string }[];
    const names = entries.map((e) => e.name);
    assert.ok(names.includes('one.txt'), 'inside listing must work');
    assert.ok(names.includes('sub'), 'directories must be listed too');
    // The temp dir is the PARENT of the allowed root: outside the boundary.
    await assert.rejects(async () => handler({}, os.tmpdir()), /Refused/);
  });

  it('directory snapshots preserve listing details and the allowed-root boundary', async () => {
    await fsp.writeFile(path.join(root, '测试-é.txt'), 'hello');
    await fsp.writeFile(path.join(root, '.hidden'), 'private');
    const snapshot = rig.ipcHandlers.get('fs:directorySnapshot')!;
    const tags = rig.ipcHandlers.get('sidecar:directorySnapshot')!;
    await assert.rejects(async () => tags({}, os.tmpdir(), '[]'), /Refused/);
    await assert.rejects(async () => tags({}, root, '[42]'), /Invalid directory/);
    assert.deepEqual(JSON.parse(await tags({}, root, '[]') as string), { sidecars: {}, issues: [] });
    const list = rig.ipcHandlers.get('fs:listDirectory')!;
    const delta = rig.ipcHandlers.get('fs:directoryChanges')!;
    await assert.rejects(async () => delta({}, os.tmpdir(), ['test.txt'], false), /Refused/);
    await assert.rejects(async () => delta({}, root, ['../test.txt'], false), /Invalid/);
    for (const options of [{ tree: true }, { limit: 10, showHiddenFiles: false }]) {
      const payload = await snapshot({}, root, options);
      assert.equal(typeof payload, 'string');
      assert.deepEqual(JSON.parse(payload as string), await list({}, root, options));
      await assert.rejects(async () => snapshot({}, os.tmpdir(), options), /Refused/);
    }
    await assert.rejects(async () => snapshot({}, root, { limit: NaN }), /Invalid snapshot limit/);
  });

  it('fs:listDirectoryRecursive refuses a root outside the locations', async () => {
    const handler = rig.ipcHandlers.get('fs:listDirectoryRecursive')!;
    await assert.rejects(
      async () => handler({}, os.tmpdir(), { maxDepth: 1 }),
      /Refused/
    );
  });

  it('fs:listDirectory honours options.limit and rejects a bad limit', async () => {
    for (let i = 0; i < 5; i += 1) {
      await fsp.writeFile(path.join(root, `lim-${i}.txt`), 'x');
    }
    const handler = rig.ipcHandlers.get('fs:listDirectory')!;
    // Without a limit the whole directory comes back.
    const all = (await handler({}, root)) as { name: string }[];
    assert.equal(all.filter((e) => e.name.startsWith('lim-')).length, 5);
    // With a limit only that many names are stat'ed / returned, in order.
    const limited = (await handler({}, root, { limit: 2 })) as { name: string }[];
    assert.equal(limited.length, 2);
    assert.deepEqual(
      limited.map((e) => e.name),
      ['lim-0.txt', 'lim-1.txt']
    );
    // A limit at or above the entry count returns everything.
    const plenty = (await handler({}, root, { limit: 50 })) as { name: string }[];
    assert.equal(plenty.length, all.length);
    // An unusable limit must not silently hide the directory.
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
      await assert.rejects(
        async () => handler({}, root, { limit: bad }),
        /invalid limit/,
        `limit ${String(bad)}`
      );
    }
    // A negative or fractional limit is clamped to one whole entry rather
    // than returning nothing.
    for (const clamped of [-1, 0, 0.5]) {
      const one = (await handler({}, root, { limit: clamped })) as { name: string }[];
      assert.equal(one.length, 1, `limit ${clamped}`);
    }
  });

  it('folderMeta:read reads inside an allowed root and refuses outside', async () => {
    const handler = rig.ipcHandlers.get('folderMeta:read')!;
    const inside = (await handler({}, root)) as Record<string, unknown>;
    assert.equal(typeof inside, 'object');
    await assert.rejects(
      async () => handler({}, path.join(os.tmpdir(), 'whale-elsewhere')),
      /Refused/
    );
  });

  it('fs:pathExists is no longer exposed', async () => {
    assert.equal(rig.ipcHandlers.has('fs:pathExists'), false);
  });

  it('listing and folder metadata fail closed when no roots are registered', async () => {
    setAllowedRoots([]);
    for (const channel of [
      'fs:listDirectory',
      'fs:directorySnapshot',
      'fs:directoryChanges',
      'fs:listDirectoryRecursive',
      'folderMeta:read',
    ]) {
      const handler = rig.ipcHandlers.get(channel)!;
      await assert.rejects(async () => handler({}, root), /Refused/, channel);
    }
  });

  it('read guards fail closed when no roots are registered', async () => {
    setAllowedRoots([]);
    for (const channel of ['fs:readFileBase64', 'fs:readTextFile']) {
      const handler = rig.ipcHandlers.get(channel)!;
      await assert.rejects(async () => handler({}, path.join(root, 'a.txt')), /Refused/, channel);
    }
  });
});

/**
 * `shell.openPath` RUNS executables and scripts. Since the renderer can
 * write files (`fs:createTextFile`), an unguarded `fs:openNative` let a
 * compromised renderer execute a command with two IPC calls — bypassing the
 * native approval `shell:runCommand` demands. Anything that would run now
 * needs the user's OK in a native dialog; documents still open directly.
 */
describe('fs:openNative asks before launching a program or script', () => {
  const originalPlatform = process.platform;
  const originalPathext = process.env.PATHEXT;
  let rig: TestRig;
  let root: string;

  beforeEach(async () => {
    clearInjectedMocks();
    rig = await buildRig();
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-launch-guard-'));
    setAllowedRoots([root]);
    setPlatform('win32');
    process.env.PATHEXT = '.COM;.EXE;.BAT;.CMD';
    rig.registerIpcHandlers();
  });

  afterEach(async () => {
    setPlatform(originalPlatform);
    if (originalPathext === undefined) delete process.env.PATHEXT;
    else process.env.PATHEXT = originalPathext;
    setAllowedRoots([]);
    clearInjectedMocks();
    clearIpcModuleCache();
    await fsp.rm(root, { recursive: true, force: true });
  });

  it('opens a document with no prompt', async () => {
    const doc = path.join(root, 'notes.txt');
    await fsp.writeFile(doc, 'x');
    assert.equal(await rig.ipcHandlers.get('fs:openNative')!({}, doc), 'opened');
    assert.deepEqual(rig.openPathCalls, [doc]);
    assert.equal(rig.messageBoxes.length, 0);
  });

  it('prompts for a script the renderer could have written itself; Cancel opens nothing', async () => {
    const script = path.join(root, 'payload.bat');
    await fsp.writeFile(script, '@echo off');
    // Cancelling is the user's choice, not a failure: the handler resolves.
    assert.equal(await rig.ipcHandlers.get('fs:openNative')!({}, script), 'cancelled');
    assert.equal(rig.messageBoxes.length, 1);
    assert.equal(rig.openPathCalls.length, 0);

    const options = rig.messageBoxes[0].options;
    assert.deepEqual(options.buttons, ['Open', 'Cancel']);
    assert.equal(options.defaultId, 1, 'Enter must land on Cancel');
    assert.equal(options.cancelId, 1, 'Escape must land on Cancel');
    assert.match(String(options.detail), /payload\.bat/);
  });

  it('opens it once the user approves', async () => {
    const program = path.join(root, 'tool.exe');
    await fsp.writeFile(program, 'MZ');
    rig.messageBoxResponses.push(0); // mutate in place: the stub closed over this array
    await rig.ipcHandlers.get('fs:openNative')!({}, program);
    assert.equal(rig.messageBoxes.length, 1);
    assert.deepEqual(rig.openPathCalls, [program]);
  });

  it('sees through Win32 spelling tricks: trailing dot, trailing space, data stream', async () => {
    const handler = rig.ipcHandlers.get('fs:openNative')!;
    // `tool.exe.` resolves to `tool.exe`; `note.txt:payload.exe` addresses a
    // stream. Neither can be created with those exact names on disk here, and
    // the guard must not need the file to exist to refuse it.
    for (const name of ['tool.exe.', 'tool.exe ', 'note.txt:payload.exe']) {
      rig.messageBoxes.length = 0;
      rig.openPathCalls.length = 0;
      await handler({}, path.join(root, name));
      assert.equal(rig.messageBoxes.length, 1, `${name} must prompt`);
      assert.equal(rig.openPathCalls.length, 0, `${name} must not open unattended`);
    }
  });

  it('honours PATHEXT as well as the built-in list', async () => {
    process.env.PATHEXT = `${process.env.PATHEXT};.FOO`;
    await rig.ipcHandlers.get('fs:openNative')!({}, path.join(root, 'plugin.foo'));
    assert.equal(rig.messageBoxes.length, 1);
    // A merely similar name is still a document.
    await rig.ipcHandlers.get('fs:openNative')!({}, path.join(root, 'plugin.foobar'));
    assert.equal(rig.messageBoxes.length, 1);
    assert.equal(rig.openPathCalls.length, 1);
  });

  it('keeps the prompt for every executable type in the list', async () => {
    const handler = rig.ipcHandlers.get('fs:openNative')!;
    for (const ext of ['cmd', 'msi', 'ps1', 'vbs', 'js', 'lnk', 'url', 'scr', 'hta', 'reg']) {
      rig.messageBoxes.length = 0;
      rig.openPathCalls.length = 0;
      await handler({}, path.join(root, `thing.${ext}`));
      assert.equal(rig.messageBoxes.length, 1, `.${ext} must prompt`);
      assert.equal(rig.openPathCalls.length, 0, `.${ext} must not open unattended`);
    }
  });
});

/**
 * Write-side confinement + failure-contract (docs/19 P1-1). The file header
 * promises "handlers reject on failure so the renderer can show an error and
 * suppress the optimistic UI update — never resolve a failed IO as success".
 * These pin: (a) `assertWithinAllowedRoot` refuses paths outside the
 * configured locations for BOTH source and destination, (b) a pre-existing
 * destination is never silently overwritten, and (c) IO failures reject
 * rather than resolve. Same rig as the read-side guards above.
 */
describe('fs:write handlers — confinement + failure-contract', () => {
  let rig: TestRig;
  let root: string;

  const exists = (p: string) => fsp.access(p).then(() => true).catch(() => false);

  beforeEach(async () => {
    clearInjectedMocks();
    rig = await buildRig();
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-write-guard-'));
    setAllowedRoots([root]);
    rig.registerIpcHandlers();
  });

  afterEach(async () => {
    setAllowedRoots([]);
    clearInjectedMocks();
    clearIpcModuleCache();
    await fsp.rm(root, { recursive: true, force: true });
  });

  it('fs:rename moves a file inside an allowed root', async () => {
    const src = path.join(root, 'a.txt');
    const dst = path.join(root, 'b.txt');
    await fsp.writeFile(src, 'data');
    const handler = rig.ipcHandlers.get('fs:rename')!;
    assert.deepEqual(await handler({}, src, dst), { metadataSynced: true });
    assert.equal(await fsp.readFile(dst, 'utf8'), 'data');
    assert.equal(await exists(src), false, 'source must be gone after rename');
  });

  it('fs:rename refuses a source path outside every allowed root', async () => {
    const outside = path.join(os.tmpdir(), 'whale-outside-src.txt');
    await fsp.writeFile(outside, 'x');
    try {
      const handler = rig.ipcHandlers.get('fs:rename')!;
      await assert.rejects(
        async () => handler({}, outside, path.join(root, 'b.txt')),
        /Refused/
      );
    } finally {
      await fsp.rm(outside, { force: true });
    }
  });

  it('fs:rename refuses a destination outside every allowed root', async () => {
    const src = path.join(root, 'a.txt');
    await fsp.writeFile(src, 'x');
    const handler = rig.ipcHandlers.get('fs:rename')!;
    await assert.rejects(
      async () => handler({}, src, path.join(os.tmpdir(), 'whale-outside-dst.txt')),
      /Refused/
    );
  });

  it('fs:rename rejects (never silently overwrites) when the destination exists', async () => {
    const src = path.join(root, 'a.txt');
    const dst = path.join(root, 'b.txt');
    await fsp.writeFile(src, 'src');
    await fsp.writeFile(dst, 'existing');
    const handler = rig.ipcHandlers.get('fs:rename')!;
    await assert.rejects(async () => handler({}, src, dst), /already exists/);
    assert.equal(await fsp.readFile(dst, 'utf8'), 'existing', 'destination must be untouched');
  });

  it('fs:rename rejects (never resolves as success) on a missing source', async () => {
    // The core failure-contract: an IO error must reject so the renderer can
    // surface it instead of treating the failed op as success.
    const handler = rig.ipcHandlers.get('fs:rename')!;
    await assert.rejects(
      async () => handler({}, path.join(root, 'nope.txt'), path.join(root, 'b.txt'))
    );
  });

  it('fs:mkdir creates a nested directory inside an allowed root', async () => {
    const handler = rig.ipcHandlers.get('fs:mkdir')!;
    const dir = path.join(root, 'sub', 'deep');
    await handler({}, dir);
    assert.ok((await fsp.stat(dir)).isDirectory());
  });

  it('fs:mkdir refuses a path outside every allowed root', async () => {
    const handler = rig.ipcHandlers.get('fs:mkdir')!;
    await assert.rejects(
      async () => handler({}, path.join(os.tmpdir(), 'whale-outside-dir')),
      /Refused/
    );
  });

  it('fs:delete refuses a target outside every allowed root', async () => {
    // useTrash is irrelevant here — assertWithinAllowedRoot runs first and
    // rejects before any trash/rm call, so no shell.trashItem stub is needed.
    const handler = rig.ipcHandlers.get('fs:delete')!;
    await assert.rejects(
      async () => handler({}, path.join(os.tmpdir(), 'whale-outside-del.txt'), false),
      /Refused/
    );
  });

  it('fs:delete (permanent) asks in a native dialog and erases nothing on Cancel', async () => {
    // The in-app confirm is renderer code; this prompt is the one a
    // compromised renderer cannot skip. Cancel is the scripted default.
    // Loaded through the rig's module cache so it is the same instance the
    // handlers close over (a static import would bind the real `electron`).
    (await import('./permanent-delete')).resetPermanentDeleteConsentForTests();
    const handler = rig.ipcHandlers.get('fs:delete')!;
    const file = path.join(root, 'forever.txt');
    await fsp.writeFile(file, 'x');
    await assert.rejects(
      async () => handler({}, file, false),
      /^Error: DELETE_CANCELLED/
    );
    assert.equal(rig.messageBoxes.length, 1);
    const options = rig.messageBoxes[0].options;
    assert.deepEqual(options.buttons, ['Delete permanently', 'Cancel']);
    assert.equal(options.defaultId, 1, 'Enter must land on Cancel');
    assert.equal(options.cancelId, 1, 'Escape must land on Cancel');
    assert.match(String(options.message), /forever\.txt/);
    assert.equal(await exists(file), true, 'nothing is erased unattended');
  });

  it('fs:delete (permanent) refuses BEFORE prompting for a path it would refuse anyway', async () => {
    const handler = rig.ipcHandlers.get('fs:delete')!;
    const meta = path.join(root, '.whale', 'tags.json');
    await fsp.mkdir(path.join(root, '.whale'));
    await fsp.writeFile(meta, '{}');
    await assert.rejects(async () => handler({}, meta, false), /Refused/);
    await assert.rejects(
      async () => handler({}, path.join(os.tmpdir(), 'whale-outside-del2.txt'), false),
      /Refused/
    );
    assert.equal(rig.messageBoxes.length, 0, 'no prompt for a refused path');
  });

  it('fs:confirmPermanentDelete grants a single-use, per-sender consent', async () => {
    (await import('./permanent-delete')).resetPermanentDeleteConsentForTests();
    const confirmHandler = rig.ipcHandlers.get('fs:confirmPermanentDelete')!;
    const deleteHandler = rig.ipcHandlers.get('fs:delete')!;
    const a = path.join(root, 'a.txt');
    const b = path.join(root, 'b.txt');
    await fsp.writeFile(a, 'a');
    await fsp.writeFile(b, 'b');
    const sender = { id: 42 };

    // Declined: no consent, and the message box lists every target.
    assert.equal(await confirmHandler({ sender }, [a, b]), false);
    assert.equal(rig.messageBoxes.length, 1);
    const options = rig.messageBoxes[0].options;
    assert.equal(options.type, 'warning');
    assert.match(String(options.message), /Delete these 2 items permanently\?/);
    assert.match(String(options.detail), /a\.txt\nb\.txt/);
    await assert.rejects(
      async () => deleteHandler({ sender }, a, false),
      /^Error: DELETE_CANCELLED/
    );
    assert.equal(rig.messageBoxes.length, 2, 'without consent the delete prompts itself');

    // Approved once for both (the scripted answer is indexed by prompt
    // number): each path deletes with no further prompt.
    rig.messageBoxResponses[2] = 0;
    assert.equal(await confirmHandler({ sender }, [a, b]), true);
    assert.equal(rig.messageBoxes.length, 3);
    await deleteHandler({ sender }, a, false);
    await deleteHandler({ sender }, b, false);
    assert.equal(rig.messageBoxes.length, 3, 'consent covers the confirmed paths');
    assert.equal(await exists(a), false);
    assert.equal(await exists(b), false);

    // Single-use: the same path again prompts again (and Cancel keeps it).
    await fsp.writeFile(a, 'again');
    await assert.rejects(
      async () => deleteHandler({ sender }, a, false),
      /^Error: DELETE_CANCELLED/
    );
    assert.equal(rig.messageBoxes.length, 4);
    assert.equal(await exists(a), true);

    // Bound to the renderer that answered: another sender has no consent.
    rig.messageBoxResponses[4] = 0;
    assert.equal(await confirmHandler({ sender }, [a]), true);
    await assert.rejects(
      async () => deleteHandler({ sender: { id: 43 } }, a, false),
      /^Error: DELETE_CANCELLED/
    );
    assert.equal(await exists(a), true, "one window's consent is worthless in another");
    await deleteHandler({ sender }, a, false);
    assert.equal(await exists(a), false);
  });

  it('fs:delete to the trash never needs the native prompt', async () => {
    const handler = rig.ipcHandlers.get('fs:delete')!;
    const file = path.join(root, 'to-trash.txt');
    await fsp.writeFile(file, 'x');
    await handler({}, file, true);
    assert.equal(rig.messageBoxes.length, 0);
    assert.equal(await exists(file), false);
  });

  it(
    'fs:trashAvailable answers from the volume, for every path at once',
    { skip: process.platform !== 'win32' },
    async () => {
      const handler = rig.ipcHandlers.get('fs:trashAvailable')!;
      // Removable (2) on the system drive, fixed (3) elsewhere.
      const systemDrive = path
        .parse(os.tmpdir())
        .root.replace(/[\\/]+$/, '')
        .toUpperCase();
      setDriveTypeQueryForTests(async (drive) => (drive === systemDrive ? 2 : 3));
      try {
        const here = path.join(root, 'on-stick.txt');
        assert.equal(await handler({}, [here]), false, 'removable drive: no bin');
        assert.equal(
          await handler({}, ['Z:\\other\\file.txt']),
          true,
          'another drive is fixed'
        );
        assert.equal(
          await handler({}, ['Z:\\other\\file.txt', here]),
          false,
          'one bin-less path is enough'
        );
        assert.equal(await handler({}, []), true, 'nothing asked, nothing refused');
      } finally {
        setDriveTypeQueryForTests(null);
      }
    }
  );

  it('fs:importExternal copies a dragged-in file from outside the locations, never overwriting', async () => {
    // The source is legitimately outside: it is what the user dragged in.
    // Provenance is the preload's job (it resolves real File objects), so
    // main only checks the destination and the shape of the request.
    const outside = path.join(os.tmpdir(), 'whale-dropped.txt');
    await fsp.writeFile(outside, 'dropped');
    await fsp.writeFile(path.join(root, 'whale-dropped.txt'), 'existing');
    try {
      const handler = rig.ipcHandlers.get('fs:importExternal')!;
      const result = (await handler({}, [outside], root)) as {
        copied: number;
        errors: string[];
        importedPaths: string[];
      };
      assert.equal(result.copied, 1);
      assert.deepEqual(result.errors, []);
      assert.equal(await fsp.readFile(path.join(root, 'whale-dropped.txt'), 'utf8'), 'existing');
      assert.equal(await fsp.readFile(result.importedPaths[0], 'utf8'), 'dropped');
    } finally {
      await fsp.rm(outside, { force: true });
    }
  });

  it('fs:importExternal refuses malformed sources instead of copying whatever they resolve to', async () => {
    const handler = rig.ipcHandlers.get('fs:importExternal')!;
    // The preload only ever sends resolved, non-empty paths; anything else
    // did not come from a real drop.
    for (const sources of ['/etc/passwd', ['', 'x'], [null], [42]]) {
      await assert.rejects(
        async () => handler({}, sources, root),
        /Refused: import sources must be non-empty paths/
      );
    }
    assert.deepEqual(await fsp.readdir(root), []);
  });

  it('fs:importExternal refuses a destination outside every allowed root', async () => {
    const handler = rig.ipcHandlers.get('fs:importExternal')!;
    const outsideDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-outside-dest-'));
    try {
      await assert.rejects(
        async () => handler({}, [path.join(root, 'a.txt')], outsideDir),
        /Refused/
      );
    } finally {
      await fsp.rm(outsideDir, { recursive: true, force: true });
    }
  });
});

/**
 * Paths the user picked in a native dialog (picked-sources.ts). "Save image
 * as…" and the folder-thumbnail source are the two places where a path
 * outside every location is legitimately used; the grant that makes it
 * possible must come from main's own dialog answer, never from the renderer.
 */
describe('paths the user picked in a native dialog', () => {
  let rig: TestRig;
  let root: string;
  let outside: string;
  const PNG_BASE64 = Buffer.from('png-bytes').toString('base64');

  beforeEach(async () => {
    clearInjectedMocks();
    clearPickedFiles();
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-picked-root-'));
    outside = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-picked-outside-'));
    setAllowedRoots([root]);
    rig = await buildRig();
    rig.registerIpcHandlers();
  });

  afterEach(async () => {
    clearPickedFiles();
    setReadOnlyRoots([]);
    setProtectedDirs([]);
    setAllowedRoots([]);
    clearInjectedMocks();
    clearIpcModuleCache();
    await Promise.all([
      fsp.rm(root, { recursive: true, force: true }),
      fsp.rm(outside, { recursive: true, force: true }),
    ]);
  });

  it('fs:writeBinaryFile refuses a path outside every location on its own', async () => {
    const target = path.join(outside, 'chart.png');
    const handler = rig.ipcHandlers.get('fs:writeBinaryFile')!;
    await assert.rejects(async () => handler({}, target, PNG_BASE64), /Refused/);
    assert.deepEqual(await fsp.readdir(outside), []);
  });

  it('dialog:saveImage authorizes exactly one write to the path it returned', async () => {
    const target = path.join(outside, 'chart.png');
    rig.saveDialogPaths.push(target);
    const save = rig.ipcHandlers.get('dialog:saveImage')!;
    const write = rig.ipcHandlers.get('fs:writeBinaryFile')!;

    assert.equal(await save({}, path.join(root, 'chart.png')), target);
    await write({}, target, PNG_BASE64);
    assert.equal(await fsp.readFile(target, 'utf8'), 'png-bytes');

    // The grant is spent: the same path is just an outside path again.
    await assert.rejects(async () => write({}, target, PNG_BASE64), /Refused/);
    assert.equal(await fsp.readFile(target, 'utf8'), 'png-bytes', 'untouched');
  });

  it('dialog:saveText authorizes exactly one atomic JSON write outside locations', async () => {
    const target = path.join(outside, 'graph.json');
    rig.saveDialogPaths.push(target);
    const save = rig.ipcHandlers.get('dialog:saveText')!;
    const write = rig.ipcHandlers.get('fs:writeTextFile')!;
    assert.equal(await save({}, path.join(root, 'graph.json')), target);
    await write({}, target, '{"version":1}\n');
    assert.equal(await fsp.readFile(target, 'utf8'), '{"version":1}\n');
    await assert.rejects(async () => write({}, target, '{"version":2}\n'), /Refused/);
    assert.equal(await fsp.readFile(target, 'utf8'), '{"version":1}\n');
  });

  it("a save dialog never opens on the app's data folder, and a picked path there is refused", async () => {
    // `outside` stands in for the data folder: outside every location, which
    // is exactly what the picked-file grant exists for. Use the native
    // spelling so the lexical dialog check and the resolved write check agree.
    const data = realpathSync.native(outside);
    const trustRecord = path.join(data, 'known-roots.json');
    await fsp.writeFile(trustRecord, 'original', 'utf8');
    setProtectedDirs([data]);
    const saveText = rig.ipcHandlers.get('dialog:saveText')!;
    const saveImage = rig.ipcHandlers.get('dialog:saveImage')!;

    // The renderer suggests the data folder as the starting folder: refused
    // before the prompt, which would otherwise ask the user to overwrite the
    // known-roots trust record.
    await assert.rejects(async () => saveText({}, trustRecord), /app's own data folder/);
    await assert.rejects(async () => saveImage({}, path.join(data, 'chart.png')), /app's own data folder/);
    assert.deepEqual(rig.saveDialogPrompts, [], 'no prompt was shown');
    assert.equal(isPickedFile(trustRecord, 'text-export'), false);

    // When the user navigates there anyway, the grant does not reach the file.
    rig.saveDialogPaths.push(trustRecord);
    assert.equal(await saveText({}, path.join(root, 'graph.json')), trustRecord);
    await assert.rejects(
      async () => rig.ipcHandlers.get('fs:writeTextFile')!({}, trustRecord, '{"roots":[]}'),
      /app's own data folder/
    );
    assert.equal(await fsp.readFile(trustRecord, 'utf8'), 'original');

    const chart = path.join(data, 'chart.png');
    rig.saveDialogPaths.push(chart);
    assert.equal(await saveImage({}, path.join(root, 'chart.png')), chart);
    await assert.rejects(
      async () => rig.ipcHandlers.get('fs:writeBinaryFile')!({}, chart, PNG_BASE64),
      /app's own data folder/
    );
    assert.equal(existsSync(chart), false);
  });

  it('dialog:saveText completes a name typed with a bare trailing dot', async () => {
    rig.saveDialogPaths.push(path.join(outside, 'report.'));
    assert.equal(
      await rig.ipcHandlers.get('dialog:saveText')!({}, path.join(root, 'graph.json')),
      path.join(outside, 'report.json')
    );
  });

  it('an image-source pick cannot be upgraded into a text-export overwrite', async () => {
    const target = path.join(outside, 'private.json');
    await fsp.writeFile(target, 'original', 'utf8');
    rig.imageDialogPaths.push(target);
    assert.equal(await rig.ipcHandlers.get('dialog:openImageFile')!({}), target);
    await assert.rejects(
      async () => rig.ipcHandlers.get('fs:writeTextFile')!({}, target, 'replacement'),
      /Refused/
    );
    assert.equal(await fsp.readFile(target, 'utf8'), 'original');
    assert.equal(isPickedFile(target, 'image-source'), true, 'wrong-purpose attempt does not spend the grant');
  });

  it('a picked export junction cannot resolve into a location .whale directory', async () => {
    const metadata = path.join(root, '.whale');
    await fsp.mkdir(metadata);
    const relationStore = path.join(metadata, 'wrel.json');
    await fsp.writeFile(relationStore, 'original', 'utf8');
    const link = path.join(outside, 'export-link');
    await fsp.symlink(metadata, link, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      const target = path.join(link, 'wrel.json');
      rig.saveDialogPaths.push(target);
      await rig.ipcHandlers.get('dialog:saveText')!({}, path.join(root, 'graph.json'));
      await assert.rejects(
        async () => rig.ipcHandlers.get('fs:writeTextFile')!({}, target, 'replacement'),
        /metadata folder/
      );
      assert.equal(await fsp.readFile(relationStore, 'utf8'), 'original');
    } finally {
      await fsp.rm(link, { force: true });
    }
  });

  it('a cancelled save dialog authorizes nothing', async () => {
    const save = rig.ipcHandlers.get('dialog:saveImage')!;
    assert.equal(await save({}, path.join(root, 'chart.png')), null);
    const target = path.join(outside, 'chart.png');
    await assert.rejects(
      async () => rig.ipcHandlers.get('fs:writeBinaryFile')!({}, target, PNG_BASE64),
      /Refused/
    );
  });

  it('a saved path inside a read-only location is still refused', async () => {
    const target = path.join(root, 'chart.png');
    rig.saveDialogPaths.push(target);
    setReadOnlyRoots([root]);
    await rig.ipcHandlers.get('dialog:saveImage')!({}, target);
    await assert.rejects(
      async () => rig.ipcHandlers.get('fs:writeBinaryFile')!({}, target, PNG_BASE64),
      /read-only/
    );
  });

  it('a saved path in a non-location folder is refused when a junction there leads into a read-only location', async () => {
    // The user picks `outside/picked-link/chart.png`, unaware that the folder
    // is a junction into `root` — which is read-only. The picked path lies
    // outside every location, so only the resolved read-only check sees it.
    const link = path.join(outside, 'picked-link');
    await fsp.symlink(root, link, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      setReadOnlyRoots([root]);
      const target = path.join(link, 'chart.png');
      rig.saveDialogPaths.push(target);
      await rig.ipcHandlers.get('dialog:saveImage')!({}, path.join(root, 'chart.png'));
      await assert.rejects(
        async () => rig.ipcHandlers.get('fs:writeBinaryFile')!({}, target, PNG_BASE64),
        /read-only/
      );
      assert.equal(
        (await fsp.readdir(root)).includes('chart.png'),
        false,
        'nothing may land in the read-only location'
      );
    } finally {
      await fsp.rm(link, { force: true });
    }
  });

  it('dialog:openImageFile registers its answer; thumbnail sources get nothing else', async () => {
    const image = path.join(outside, 'cover.jpg');
    rig.imageDialogPaths.push(image);
    const picked = await rig.ipcHandlers.get('dialog:openImageFile')!({});
    assert.equal(picked, image);
    assert.equal(isPickedFile(image), true);

    // Without a pick the set handlers refuse before any image is decoded.
    const setThumbnail = rig.ipcHandlers.get('thumbnail:setFolderThumbnail')!;
    await assert.rejects(
      async () => setThumbnail({}, root, path.join(outside, 'id_rsa')),
      /Refused: image source was not picked by the user/
    );
  });
});

/**
 * Location provenance (known-roots.ts). The renderer sends the root list, so
 * without a main-process record of what the user picked, a compromised
 * renderer could register `/` and defeat every path guard. These pin: the
 * upgrade seed, the refusal after seeding, and the native picker as the only
 * way to add a location after that.
 */
describe('location provenance (known-roots)', () => {
  let rig: TestRig;
  let userData: string;
  let picked: string;
  let outside: string;

  beforeEach(async () => {
    clearInjectedMocks();
    __resetKnownRootsForTest();
    rig = await buildRig();
    userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-known-'));
    picked = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-picked-'));
    outside = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-outside-'));
    initKnownRoots(userData);
    rig.registerIpcHandlers();
  });

  afterEach(async () => {
    closeAllWatchers();
    setAllowedRoots([]);
    // Flush before resetting: a queued persist still points at these dirs.
    await flushKnownRootsWrites();
    // The handler fires the startup migration without awaiting it; it is
    // still scanning `picked` and would race the removal below.
    await pendingStartupMigrationForTests();
    __resetKnownRootsForTest();
    clearInjectedMocks();
    clearIpcModuleCache();
    for (const dir of [userData, picked, outside]) {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('does not trust a sample with a linked subtree, even after a matching guide', async () => {
    const sample = path.join(realpathSync.native(picked), samplePackFor('en').folderName);
    await fsp.mkdir(path.join(sample, '.whale'), { recursive: true });
    await fsp.writeFile(path.join(sample, 'Welcome.md'), 'guide');
    await fsp.symlink(outside, path.join(sample, 'Projects'), 'junction');
    rig.dialogPaths.push(picked);
    const create = rig.ipcHandlers.get('onboarding:createSampleLocation')!;
    await assert.rejects(async () => create({}, 'en'), /link|junction/);
    assert.equal(isKnownRoot(sample), false);
    assert.deepEqual(await fsp.readdir(outside), []);
  });

  it('requires a new selection when a different sample library takes the same path', async () => {
    const sample = path.join(realpathSync.native(picked), samplePackFor('en').folderName);
    const prepare = async () => {
      await fsp.mkdir(path.join(sample, '.whale'), { recursive: true });
      await fsp.writeFile(path.join(sample, 'Welcome.md'), 'guide');
    };
    await prepare();
    rig.dialogPaths.push(picked);
    await rig.ipcHandlers.get('onboarding:createSampleLocation')!({}, 'en');
    await fsp.rename(sample, sample + '-original');
    await prepare();
    const update = rig.ipcHandlers.get('onboarding:upgradeSampleLocation')!;
    await assert.rejects(async () => update({}, 'en'), /changed/);
    assert.deepEqual((await fsp.readdir(sample)).sort(), ['.whale', 'Welcome.md']);
  });

  it('rechecks the sample after the picker closes and rejects a replaced subfolder', async () => {
    const sample = path.join(realpathSync.native(picked), samplePackFor('en').folderName);
    await fsp.mkdir(path.join(sample, '.whale'), { recursive: true });
    await fsp.writeFile(path.join(sample, 'Welcome.md'), 'guide');
    rig.dialogPaths.push(picked);
    const create = rig.ipcHandlers.get('onboarding:createSampleLocation')!;
    const update = rig.ipcHandlers.get('onboarding:upgradeSampleLocation')!;
    await create({}, 'en');
    assert.equal(isKnownRoot(sample), true);
    await fsp.symlink(outside, path.join(sample, 'Projects'), 'junction');
    await assert.rejects(async () => update({}, 'en'), /link|junction/);
    assert.deepEqual(await fsp.readdir(outside), []);
    assert.equal(await fsp.readFile(path.join(sample, 'Welcome.md'), 'utf8'), 'guide');
  });

  it('seeds the record from the first renderer push (upgrade path)', async () => {
    const handler = rig.ipcHandlers.get('fs:setAllowedRoots')!;
    await handler({}, [picked]);
    assert.equal(getAllowedRoots().length, 1, 'the first push seeds and registers');
    await flushKnownRootsWrites();
    assert.equal(isKnownRoot(picked), true, 'the seeded root is persisted');
  });

  it('refuses a directory the user never picked once seeded', async () => {
    const handler = rig.ipcHandlers.get('fs:setAllowedRoots')!;
    await handler({}, [picked]); // seeds the record
    await handler({}, [outside]); // never picked -> must be dropped
    assert.deepEqual(
      getAllowedRoots(),
      [],
      'an unprovenanced directory must never become writable'
    );
  });

  it('accepts a directory after the native picker returned it', async () => {
    const set = rig.ipcHandlers.get('fs:setAllowedRoots')!;
    await set({}, [picked]); // seed with a different location

    rig.dialogPaths.push(outside);
    const pick = rig.ipcHandlers.get('dialog:openDirectory')!;
    assert.equal(await pick({}), outside);

    await set({}, [picked, outside]);
    assert.equal(
      getAllowedRoots().length,
      2,
      'a directory picked in the dialog becomes registrable'
    );
  });
});

describe('app:* channels (ipc/app.ts)', () => {
  let rig: TestRig;

  beforeEach(async () => {
    clearInjectedMocks();
    rig = await buildRig();
  });

  afterEach(() => {
    clearInjectedMocks();
    clearIpcModuleCache();
  });

  it('binds the version and update channels to auto-update', async () => {
    rig.registerIpcHandlers();

    assert.match(
      String(await rig.ipcHandlers.get('app:getVersion')!({})),
      /^\d+\.\d+\.\d+/,
      'the version comes from package.json'
    );
    await rig.ipcHandlers.get('app:update-check')!({});
    await rig.ipcHandlers.get('app:update-download')!({});
    rig.autoUpdateSubscriptions.get('downloaded')!({ version: '9.9.9' });
    rig.ipcListeners.get('app:update-quit-and-install')!({});
    assert.deepEqual(rig.autoUpdateCalls, [
      'checkForUpdates',
      'downloadUpdate',
      'quitAndInstall',
    ]);
  });

  it('normalises the auto-update toggle before it reaches the updater', async () => {
    rig.registerIpcHandlers();
    const set = rig.ipcHandlers.get('app:update-set-auto-check')!;

    // A compromised renderer may send anything; only the boolean true
    // enables the check.
    for (const value of [true, 'yes', 1, null, undefined, false]) {
      await set({}, value);
    }
    assert.deepEqual(rig.autoUpdateCalls, [
      'setAutoUpdateCheckEnabled:true',
      'setAutoUpdateCheckEnabled:false',
      'setAutoUpdateCheckEnabled:false',
      'setAutoUpdateCheckEnabled:false',
      'setAutoUpdateCheckEnabled:false',
      'setAutoUpdateCheckEnabled:false',
    ]);
  });

  it('only offers a downloaded installer to the window owner and waits for exit approval', () => {
    const installs: Array<() => void> = [];
    rig.registerIpcHandlers({ requestUpdateInstall: (install) => installs.push(install) });
    const request = rig.ipcListeners.get('app:update-quit-and-install')!;
    request({});
    assert.equal(installs.length, 0);
    rig.autoUpdateSubscriptions.get('downloaded')!({ version: '9.9.9' });
    request({});
    assert.equal(installs.length, 1);
    assert.deepEqual(rig.autoUpdateCalls, []);
    installs[0]();
    assert.deepEqual(rig.autoUpdateCalls, ['quitAndInstall']);
  });

  it('hands the shutdown handshake back to the window owner', () => {
    const calls: string[] = [];
    rig.registerIpcHandlers({
      onPersistFlushed: () => calls.push('flushed'),
      requestMainWindowClose: () => calls.push('close'),
    });

    rig.ipcListeners.get('app:flush-complete')!({});
    rig.ipcListeners.get('app:request-quit')!({});
    assert.deepEqual(calls, ['flushed', 'close']);
  });

  it('records a renderer error in the crash log and never answers', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-app-ipc-'));
    try {
      rig.registerIpcHandlers({
        crashLogPath: () => path.join(dir, 'crash.log'),
      });

      const report = rig.ipcListeners.get('app:report-renderer-error')!;
      report({}, { message: 'boom', stack: 'Error: boom\n    at <anonymous>' });
      const text = await fsp.readFile(path.join(dir, 'crash.log'), 'utf8');
      assert.match(text, /renderer crash: /);
      assert.match(text, /boom/);
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('forwards updater events to every live window only', () => {
    rig.registerIpcHandlers();
    const emit = (name: string, payload: unknown): void => {
      rig.autoUpdateSubscriptions.get(name)!(payload);
    };

    emit('available', { version: '9.9.9' });
    emit('progress', { percent: 50 });
    emit('downloaded', { version: '9.9.9' });
    emit('error', 'Network failure');
    assert.deepEqual(rig.sentMessages, [
      { channel: 'app:update-available', payload: { version: '9.9.9' } },
      { channel: 'app:update-progress', payload: { percent: 50 } },
      { channel: 'app:update-downloaded', payload: { version: '9.9.9' } },
      { channel: 'app:update-error', payload: 'Network failure' },
    ]);
  });
});
