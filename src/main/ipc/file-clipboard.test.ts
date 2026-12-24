import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { promises as fsp } from 'fs';
import os from 'os';
import path from 'path';

import { setAllowedRoots } from '../allowed-roots';

const require_ = createRequire(__filename);
const HANDLER_MODULE = './file-clipboard';
const TYPED_MODULE = './typed';
const CLIPBOARD_MODULE = '../services/file-clipboard';
const FS_WRITE_MODULE = '../services/fs-write';
const WINDOWS_ONLY = { skip: process.platform !== 'win32' };

type Handler = (event: unknown, ...args: any[]) => Promise<any>;
const savedCache = new Map<string, NodeJS.Module | undefined>();

function forget(specifier: string): void {
  try {
    delete require_.cache[require_.resolve(specifier)];
  } catch {
    // Not loaded yet.
  }
}

function injectMock(specifier: string, exports: unknown): void {
  const modulePath = require_.resolve(specifier);
  if (!savedCache.has(modulePath)) {
    savedCache.set(modulePath, require_.cache[modulePath]);
  }
  const previous = require_.cache[modulePath];
  require_.cache[modulePath] = {
    id: modulePath,
    filename: modulePath,
    loaded: true,
    exports,
    children: previous?.children ?? [],
    paths: previous?.paths ?? [],
  } as NodeJS.Module;
}

let clipboardPaths: string[] = [];
let clipboardOwned = false;
let clipboardWrites: string[][] = [];
let importCalls: Array<{ sources: string[]; destDir: string }> = [];
let importErrorFormatter:
  | ((source: string, error: unknown) => string)
  | undefined;
let nativeConfirmationResponse = 0;
let nativeConfirmations: Array<{ detail?: string }> = [];
let nativeConfirmationHook: (() => void | Promise<void>) | undefined;
const EVENT = { sender: { id: 1 } };

function registerHandlers(): Map<string, Handler> {
  const handlers = new Map<string, Handler>();
  injectMock('electron', {
    BrowserWindow: { fromWebContents: () => null },
    dialog: {
      showMessageBox: async (options: { detail?: string }) => {
        nativeConfirmations.push(options);
        await nativeConfirmationHook?.();
        return { response: nativeConfirmationResponse };
      },
    },
    ipcMain: {
      handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    },
  });
  injectMock(CLIPBOARD_MODULE, {
    windowsFileClipboard: {
      readPaths: async () => clipboardPaths,
      writePaths: async (paths: string[]) => {
        clipboardWrites.push(paths);
      },
      owns: () => clipboardOwned,
    },
  });
  injectMock(FS_WRITE_MODULE, {
    assertNotMetaDirPath: (target: string) => {
      if (target.split(/[\\/]/).includes('.whale')) {
        throw new Error('Refused: metadata folder');
      }
    },
    importExternal: async (
      sources: string[],
      destDir: string,
      _invalidate?: unknown,
      formatError?: (source: string, error: unknown) => string
    ) => {
      importCalls.push({ sources, destDir });
      importErrorFormatter = formatError;
      return {
        copied: sources.length,
        errors: [],
        importedPaths: sources.map((source) =>
          path.join(destDir, path.basename(source))
        ),
      };
    },
  });
  forget(HANDLER_MODULE);
  forget(TYPED_MODULE);
  require_(HANDLER_MODULE).registerFileClipboardHandlers();
  return handlers;
}

function restoreMocks(): void {
  for (const [modulePath, original] of savedCache) {
    if (original) require_.cache[modulePath] = original;
    else delete require_.cache[modulePath];
  }
  savedCache.clear();
  forget(HANDLER_MODULE);
  forget(TYPED_MODULE);
}

describe('file clipboard IPC', WINDOWS_ONLY, () => {
  let root: string;
  let handlers: Map<string, Handler>;

  beforeEach(async () => {
    root = await fsp.realpath(
      await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-file-clipboard-ipc-'))
    );
    setAllowedRoots([root]);
    clipboardPaths = [];
    clipboardOwned = false;
    clipboardWrites = [];
    importCalls = [];
    importErrorFormatter = undefined;
    nativeConfirmationResponse = 0;
    nativeConfirmations = [];
    nativeConfirmationHook = undefined;
    handlers = registerHandlers();
  });

  afterEach(async () => {
    restoreMocks();
    setAllowedRoots([]);
    await fsp.rm(root, { recursive: true, force: true });
  });

  it('writes only existing absolute paths inside an allowed location', async () => {
    const source = path.join(root, 'a.txt');
    await fsp.writeFile(source, 'a');
    await handlers.get('clipboard:writeFiles')!({}, [source]);
    assert.deepEqual(clipboardWrites, [[source]]);

    await assert.rejects(
      handlers.get('clipboard:writeFiles')!({}, ['C:\\outside\\secret.txt']),
      /outside any configured location/
    );
    await assert.rejects(
      handlers.get('clipboard:writeFiles')!({}, ['relative.txt']),
      /Invalid file clipboard paths/
    );
    await assert.rejects(handlers.get('clipboard:writeFiles')!({}, []), /Invalid/);
    await assert.rejects(
      handlers.get('clipboard:writeFiles')!({}, [path.join(root, 'missing.txt')]),
      /ENOENT/
    );
    await assert.rejects(
      handlers.get('clipboard:writeFiles')!({}, [
        path.join(root, '.whale', 'sidecar.json'),
      ]),
      /Refused: metadata folder/
    );
    assert.deepEqual(clipboardWrites, [[source]], 'rejected writes never reach Windows');
  });

  it('probes only the presence of a FileDrop list', async () => {
    clipboardPaths = [];
    assert.equal(await handlers.get('clipboard:hasFiles')!({}), false);
    clipboardPaths = ['C:\\outside\\a.txt'];
    assert.equal(await handlers.get('clipboard:hasFiles')!({}), true);
    clipboardPaths = ['C:\\.'];
    assert.equal(await handlers.get('clipboard:hasFiles')!({}), false);
    clipboardPaths = ['\\\\.\\PhysicalDrive0'];
    assert.equal(await handlers.get('clipboard:hasFiles')!({}), false);
  });

  it('returns internal only for an unchanged Whale-owned clipboard', async () => {
    clipboardPaths = ['C:\\inside\\a.txt'];
    clipboardOwned = true;
    const outcome = await handlers.get('clipboard:importFiles')!(EVENT, root, true);
    assert.deepEqual(outcome, { kind: 'internal' });
    assert.deepEqual(importCalls, []);
  });

  it('reads external sources in main and hands them directly to importExternal', async () => {
    clipboardPaths = ['C:\\outside\\a.txt', 'D:\\outside\\b.txt'];
      const outcome = await handlers.get('clipboard:importFiles')!(EVENT, root, true);
    assert.equal(outcome.kind, 'imported');
    assert.equal(outcome.sourceCount, 2);
    assert.equal(outcome.result.copied, 2);
    assert.equal(nativeConfirmations.length, 1);
    assert.ok(nativeConfirmations[0].detail?.includes('C:\\outside\\a.txt'));
    assert.ok(nativeConfirmations[0].detail?.includes(root));
    assert.deepEqual(importCalls, [
      { sources: clipboardPaths, destDir: root },
    ]);
    assert.equal(
      importErrorFormatter?.('C:\\private\\source.txt', { code: 'ENOENT' }),
      'source.txt: ENOENT'
    );
  });

  it('does not call the importer for an empty system clipboard', async () => {
    clipboardPaths = [];
    assert.deepEqual(
      await handlers.get('clipboard:importFiles')!(EVENT, root, false),
      { kind: 'empty' }
    );
    assert.deepEqual(importCalls, []);
  });

  it('does not expose or import external sources after native cancellation', async () => {
    clipboardPaths = ['C:\\outside\\secret.txt'];
    nativeConfirmationResponse = 1;
    assert.deepEqual(
      await handlers.get('clipboard:importFiles')!(EVENT, root, false),
      { kind: 'cancelled' }
    );
    assert.deepEqual(importCalls, []);
  });

  it('rejects relative paths and drive or share roots from the OS list', async () => {
    clipboardPaths = ['relative.txt'];
    await assert.rejects(
      handlers.get('clipboard:importFiles')!(EVENT, root, false),
      /Invalid Windows file clipboard source/
    );
    clipboardPaths = [path.parse(root).root];
    await assert.rejects(
      handlers.get('clipboard:importFiles')!(EVENT, root, false),
      /Invalid Windows file clipboard source/
    );
    for (const source of [
      'C:\\.',
      'C:\\..',
      'C:\\foo\\..',
      '\\\\server\\share\\.',
      '\\\\.\\PhysicalDrive0',
      '\\\\?\\C:\\outside\\a.txt',
    ]) {
      clipboardPaths = [source];
      await assert.rejects(
        handlers.get('clipboard:importFiles')!(EVENT, root, false),
        /Invalid Windows file clipboard source/
      );
    }
    assert.deepEqual(importCalls, []);
    assert.deepEqual(nativeConfirmations, []);
  });

  it('cancels when Windows changes the clipboard during native confirmation', async () => {
    clipboardPaths = ['C:\\outside\\before.txt'];
    nativeConfirmationHook = () => {
      clipboardPaths = ['C:\\outside\\after.txt'];
    };
    assert.deepEqual(
      await handlers.get('clipboard:importFiles')!(EVENT, root, false),
      { kind: 'cancelled' }
    );
    assert.deepEqual(importCalls, []);
  });

  it('allows only one native confirmation per window at a time', async () => {
    clipboardPaths = ['C:\\outside\\a.txt'];
    let release!: () => void;
    nativeConfirmationHook = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    const first = handlers.get('clipboard:importFiles')!(EVENT, root, false);
    while (nativeConfirmations.length === 0) await Promise.resolve();
    assert.deepEqual(
      await handlers.get('clipboard:importFiles')!(EVENT, root, false),
      { kind: 'cancelled' }
    );
    release();
    assert.equal((await first).kind, 'imported');
    assert.equal(nativeConfirmations.length, 1);
    assert.equal(importCalls.length, 1);
  });
});
