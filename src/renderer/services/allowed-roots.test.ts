import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { createRequire } from 'module';

import { createModuleInjector } from '../test-support/module-cache';

const require_ = createRequire(__filename);
const { inject, restore: restoreInjectedModules } = createModuleInjector(require_);
const servicePath = require_.resolve('./allowed-roots');
const originalService = require_.cache[servicePath];

after(() => {
  restoreInjectedModules();
  if (originalService) require_.cache[servicePath] = originalService;
  else delete require_.cache[servicePath];
});

describe('allowed roots ordering', () => {
  it('waits for a new root registration started by the parent in the same effect flush', async () => {
    const registrations: string[][] = [];
    let releaseSecond!: () => void;
    const second = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    inject('./ipc-api', {
      ipcApi: {
        setAllowedRoots: async (roots: string[]) => {
          registrations.push(roots);
          if (registrations.length === 2) await second;
        },
      },
    });
    delete require_.cache[servicePath];
    const service = await import('./allowed-roots');

    await service.setAllowedRootsAndWait(['C:\\existing']);
    // A child effect asks first. Root's effect registers the newly added UNC
    // location later in the same synchronous effect flush, before microtasks.
    const waiting = service.waitForAllowedRoots();
    const registration = service.setAllowedRootsAndWait([
      'C:\\existing',
      '\\\\server\\share',
    ]);
    let settled = false;
    void waiting.then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(
      settled,
      false,
      'the child must wait for the new roots, not the previous resolved registration'
    );

    releaseSecond();
    await Promise.all([waiting, registration]);
    assert.deepEqual(registrations, [
      ['C:\\existing'],
      ['C:\\existing', '\\\\server\\share'],
    ]);
  });
});
