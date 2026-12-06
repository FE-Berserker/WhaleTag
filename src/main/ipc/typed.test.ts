import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

/** `typedHandle` is `ipcMain.handle` under a channel of the shared table:
 *  this pins the runtime half; the compile-time half is pinned by
 *  src/shared/ipc-contract.typecheck.ts (checked by `npm run type-check`). */

type Handler = (...args: unknown[]) => unknown;
const require_ = createRequire(__filename);
const SAVED_CACHE = new Map<string, NodeJS.Module | undefined>();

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

function restoreMocks(): void {
  for (const [modulePath, original] of SAVED_CACHE.entries()) {
    if (original) {
      require_.cache[modulePath] = original;
    } else {
      delete require_.cache[modulePath];
    }
  }
  SAVED_CACHE.clear();
}

describe('typedHandle', () => {
  const handlers = new Map<string, Handler>();

  before(() => {
    injectMock('electron', {
      ipcMain: {
        handle: (channel: string, handler: Handler) => {
          handlers.set(channel, handler);
        },
      },
    });
  });

  after(restoreMocks);

  it('is ipcMain.handle under the contract channel', async () => {
    const { typedHandle } = require_('./typed') as typeof import('./typed');

    typedHandle('fs:readTextFile', (_event, filePath) => `read:${filePath}`);
    typedHandle('app:getVersion', () => '1.2.3');

    assert.deepEqual([...handlers.keys()], ['fs:readTextFile', 'app:getVersion']);
    assert.equal(
      await handlers.get('fs:readTextFile')!({ sender: null }, 'a.txt'),
      'read:a.txt'
    );
    assert.equal(await handlers.get('app:getVersion')!({ sender: null }), '1.2.3');
  });
});
