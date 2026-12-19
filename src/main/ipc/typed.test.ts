import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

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

  /**
   * Registrations that bypass the shared channel table (`src/main`, sources
   * only). Every `invoke` channel has been migrated, so the count is zero and
   * must stay there: a handler written as `typedHandle('channel', ...)` gets
   * its entry in src/shared/ipc-types.ts checked against the preload bridge
   * and every renderer call, which a bare `ipcMain.handle('channel', …)`
   * escapes. (`typed.ts` itself is the one legitimate `ipcMain.handle`, and
   * it takes the channel as a variable, so the pattern below skips it.)
   */
  function bareHandleRegistrations(dir: string, out: string[] = []): string[] {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        bareHandleRegistrations(file, out);
        continue;
      }
      if (!/\.ts$/.test(entry.name) || /\.test\.ts$|\.d\.ts$/.test(entry.name)) continue;
      const text = fs.readFileSync(file, 'utf8');
      for (const _ of text.matchAll(/ipcMain\.handle\(\s*['"`]/g)) out.push(path.relative(dir, file));
    }
    return out;
  }

  it('registers every handler through the contract channel', () => {
    const bare = bareHandleRegistrations(path.join(__dirname, '..'));
    assert.ok(
      bare.length === 0,
      `${bare.length} ipcMain.handle registration(s) bypass the contract (${bare.join(', ')}): use typedHandle with an ipc-types entry`
    );
  });
});
