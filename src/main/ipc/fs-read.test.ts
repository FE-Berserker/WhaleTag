import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fsp, realpathSync } from 'fs';
import type { DirEntry } from '../../shared/ipc-types';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import { setAllowedRoots } from '../allowed-roots';

const require_ = createRequire(__filename);
const FS_READ_MODULE = './fs-read';
// `typedHandle` binds `ipcMain` when its module loads, so a fresh rig needs a
// fresh copy of it too — a cached one would register into an earlier rig.
const TYPED_MODULE = './typed';

function forget(spec: string): void {
  try {
    delete require_.cache[require_.resolve(spec)];
  } catch {
    // The module has not been loaded yet.
  }
}

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown> | unknown;

const savedElectron = new Map<string, NodeJS.Module | undefined>();

function registerHandlers(): Map<string, Handler> {
  const handlers = new Map<string, Handler>();
  const electronPath = require_.resolve('electron');
  if (!savedElectron.has(electronPath)) {
    savedElectron.set(electronPath, require_.cache[electronPath]);
  }
  const existing = require_.cache[electronPath];
  require_.cache[electronPath] = {
    id: electronPath,
    filename: electronPath,
    loaded: true,
    exports: {
      ipcMain: {
        handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
      },
    },
    children: existing?.children ?? [],
    paths: existing?.paths ?? [],
  } as NodeJS.Module;

  forget(FS_READ_MODULE);
  forget(TYPED_MODULE);
  require_(FS_READ_MODULE).registerFsReadHandlers();
  return handlers;
}

describe('file read and listing IPC', () => {
  let handlers: Map<string, Handler>;
  let root: string;
  let outside: string;

  beforeEach(async () => {
    const scratch = await fsp.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-fs-read64-'));
    root = await fsp.realpath(scratch);
    outside = await fsp.realpath(
      await fsp.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-fs-read64-outside-'))
    );
    setAllowedRoots([root]);
    handlers = registerHandlers();
  });

  afterEach(async () => {
    setAllowedRoots([]);
    for (const [modulePath, original] of savedElectron.entries()) {
      if (original) require_.cache[modulePath] = original;
      else delete require_.cache[modulePath];
    }
    savedElectron.clear();
    forget(FS_READ_MODULE);
    forget(TYPED_MODULE);
    await Promise.all([
      fsp.rm(root, { recursive: true, force: true }),
      fsp.rm(outside, { recursive: true, force: true }),
    ]);
  });

  it('only probes registered roots, including when they go offline or become files', async () => {
    const check = handlers.get('fs:checkLocationRoot')!;
    assert.equal(await check({}, root), true);
    const nested = path.join(root, 'nested');
    await fsp.mkdir(nested);
    await assert.rejects(async () => check({}, nested), /Refused/);
    await assert.rejects(async () => check({}, outside), /Refused/);
    setAllowedRoots([nested]);
    await fsp.rmdir(nested);
    assert.equal(await check({}, nested), false);
    await fsp.writeFile(nested, 'file');
    assert.equal(await check({}, nested), false);
    await fsp.unlink(nested);
    await fsp.mkdir(nested);
    assert.equal(await check({}, nested), true);
    const pending = check({}, nested);
    setAllowedRoots([]);
    assert.equal(await pending, false);
  });

  it('refuses a root alias redirected to another registered location', async () => {
    const check = handlers.get('fs:checkLocationRoot')!;
    const alias = path.join(root, 'alias');
    const target = path.join(root, 'original');
    await fsp.mkdir(target);
    await fsp.symlink(target, alias, 'junction');
    setAllowedRoots([alias, outside]);
    assert.equal(await check({}, alias), true);
    await fsp.unlink(alias);
    await fsp.symlink(outside, alias, 'junction');
    assert.equal(await check({}, alias), false);
  });

  it('forces a fresh recursive scan after a nested edit without a root mtime change', async () => {
    await fsp.mkdir(path.join(root, '.whale'));
    await fsp.mkdir(path.join(root, '.hidden'));
    const child = path.join(root, 'sub');
    await fsp.mkdir(child);
    const list = handlers.get('fs:listDirectoryRecursive')!;
    const read = async (force = false, showHiddenFiles = false) => {
      const result = await list({}, root, { maxDepth: 2, force, showHiddenFiles }) as DirEntry[];
      return result.map((entry) => entry.name);
    };
    assert.deepEqual(await read(), ['sub']);
    assert.ok((await read(false, true)).includes('.hidden'));
    const before = (await fsp.stat(root)).mtimeMs;
    await fsp.writeFile(path.join(child, 'new.txt'), 'new');
    assert.equal((await fsp.stat(root)).mtimeMs, before);
    assert.deepEqual(await read(true), ['sub', 'new.txt']);
    assert.deepEqual(await read(), ['sub', 'new.txt']);
    await assert.rejects(async () => list({}, outside, { force: true }), /Refused/);
    await assert.rejects(
      async () => handlers.get('fs:listDirectory')!({}, outside, { tree: true }), /Refused/
    );
  });

  it('returns canonical base64 as one string, never a byte array', async () => {
    const filePath = path.join(root, 'all-bytes.bin');
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    await fsp.writeFile(filePath, bytes);

    const result = await handlers.get('fs:readFileBase64')!({}, filePath);

    assert.equal(typeof result, 'string');
    assert.equal(Array.isArray(result), false);
    assert.equal(Buffer.isBuffer(result), false);
    assert.equal(result, Buffer.from(bytes).toString('base64'));
  });

  it('refuses an outside path before reading it', async () => {
    const filePath = path.join(outside, 'secret.bin');
    await fsp.writeFile(filePath, Uint8Array.from([0, 255, 1, 254]));

    await assert.rejects(
      async () => handlers.get('fs:readFileBase64')!({}, filePath),
      /Refused/
    );
  });
});
