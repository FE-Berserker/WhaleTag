/**
 * Co-located tests for the store module's startup behaviour: the persisted UI
 * language reaches i18next while `PersistGate` still holds the tree back, so
 * the first frame is not rendered in English and then re-rendered.
 */
import globalJsdom from 'global-jsdom';

import { createRequire } from 'module';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import i18n from '-/i18n';
import { emptyQuery } from '../../shared/search-query';
import {
  addSmartCollection, removeSmartCollection, selectSmartCollections, selectCollectionRecovery, setCollectionRecovery,
} from '../reducers/savedsearches';
import { setLanguage } from '../reducers/settings/appearance';

const require_ = createRequire(__filename);

let cleanupDom: (() => void) | undefined;
/** What the (mocked) main-process storage hands back on the next read. */
let persisted: Record<string, unknown> | null = null;

function injectMock(moduleName: string, exports: Record<string, unknown>): void {
  const id = require_.resolve(moduleName);
  const existing = require_.cache[id];
  if (existing) {
    for (const key of Object.keys(existing.exports)) delete existing.exports[key];
    Object.assign(existing.exports, exports);
    return;
  }
  const mod = { exports: {} as Record<string, unknown> };
  Object.assign(mod.exports, exports);
  require_.cache[id] = mod as NodeModule;
}

/** A redux-persist engine that answers from memory, asynchronously. redux-persist
 *  addresses the root under its `persist:` prefix; the adapter on the other
 *  side of the real engine strips it. */
const memoryStorage = {
  getItem: async (key: string): Promise<string | null> =>
    key.endsWith('whale-root') && persisted ? JSON.stringify(persisted) : null,
  setItem: async (key: string, value: string): Promise<void> => {
    if (key.endsWith('whale-root')) persisted = JSON.parse(value);
  },
  removeItem: async (): Promise<void> => undefined,
};

async function bootstrapped(persistor: {
  getState: () => { bootstrapped: boolean };
  subscribe: (listener: () => void) => () => void;
}): Promise<void> {
  if (persistor.getState().bootstrapped) return;
  await new Promise<void>((resolve) => {
    persistor.subscribe(() => {
      if (persistor.getState().bootstrapped) resolve();
    });
  });
}

before(() => {
  cleanupDom = globalJsdom();
  injectMock('./storage', {
    __esModule: true,
    default: memoryStorage,
    setPersistFailureHandler: () => undefined,
  });
});

after(() => cleanupDom?.());

async function restartStore() {
  delete require_.cache[require_.resolve('./configureStore')];
  const { store, persistor, whenLanguageSettled } = await import('./configureStore');
  await bootstrapped(persistor);
  await whenLanguageSettled();
  return { store, persistor };
}

describe('configureStore startup language', () => {
  it('switches i18next to the persisted language before the tree is released', async (context) => {
    // redux-persist arms a 5 s rehydrate timeout and a 1 s persistoid interval
    // for the lifetime of the store; in this process they would otherwise hold
    // the test file open for ~9 s after the assertions already finished.
    context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    // redux-persist v5 stores every slice as its own JSON string inside the
    // root blob (`getStoredState` deserializes twice), exactly as the real
    // adapter's file would read.
    persisted = {
      settings: JSON.stringify({ language: 'zh' }),
      _persist: JSON.stringify({ version: 2, rehydrated: true }),
    };
    const { store, persistor, whenLanguageSettled } = await import('./configureStore');
    await bootstrapped(persistor);

    assert.equal(store.getState().settings.language, 'zh', 'the state rehydrated');
    // The switch is started by a store subscriber while PersistGate still holds
    // the tree; the `zh` bundle is a lazy chunk, so it lands asynchronously.
    // `whenLanguageSettled` is what the gate's `onBeforeLift` awaits, and once
    // it resolves the language must be in place with no further await.
    await whenLanguageSettled();
    assert.equal(i18n.language, 'zh');
    assert.equal(String(i18n.t('missing.key', { defaultValue: 'probe' })), 'probe');

    // A later change goes through the same path (Root's effect finds nothing to
    // do): it is tracked as a pending switch until its bundle is registered.
    store.dispatch(setLanguage('ja'));
    await whenLanguageSettled();
    assert.equal(i18n.language, 'ja');
    // Let the fake timers drain the pending writes so the interval clears
    // itself instead of outliving this test.
    context.mock.timers.tick(10_000);
  });

  it('settles immediately when no bundle is loading', async () => {
    // `whenLanguageSettled` is called by PersistGate on every lift; with no
    // switch in flight it must not introduce a tick of waiting for `en` users.
    const { whenLanguageSettled } = await import('./configureStore');
    assert.equal(i18n.language, 'ja', 'precondition: previous test left ja active');

    // Same language as before → no new switch → resolves at once.
    let settled = false;
    void whenLanguageSettled().then(() => {
      settled = true;
    });
    await Promise.resolve();
    assert.equal(settled, true);
  });
});

describe('configureStore profile migration', () => {
  it('drops the retired ai slice when rehydrating a v1 profile into v2', async (context) => {
    context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    persisted = {
      ai: JSON.stringify({ enabled: true }),
      _persist: JSON.stringify({ version: 1, rehydrated: true }),
    };
    const { store, persistor } = await restartStore();
    assert.equal(Object.hasOwn(store.getState(), 'ai'), false);
    await persistor.flush();
    persisted = null;
  });
});

describe('configureStore saved searches', () => {
  it('restores rejected edits after flushing and forgets a resolved batch on the next restart', async (context) => {
    context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    persisted = null;
    const first = await restartStore();
    const pin = addSmartCollection({
      name: 'Review', locationId: 'photos', rootPath: '/photos',
      query: { ...emptyQuery(), tags: ['待审'] }, viewMode: 'list', sort: { key: 'name', dir: 'asc' },
    });
    first.store.dispatch(pin);
    const batch = {
      saved: 1, add: ['已审'], remove: ['待审'], indexErrors: [], uncertain: [],
      failures: [{
        filePath: '/photos/B/same.jpg', identity: 'f'.repeat(64), tags: ['待审'],
        isDir: false, size: 12, mtime: 456, error: 'busy',
      }],
    };
    first.store.dispatch(setCollectionRecovery(pin.payload, batch));
    await first.persistor.flush();
    first.persistor.pause();
    const second = await restartStore();
    const [restored] = selectSmartCollections(second.store.getState());
    assert.deepEqual(selectCollectionRecovery(second.store.getState(), restored), {
      ...batch, version: 1, collectionId: restored.id, locationId: 'photos', rootPath: '/photos',
    });
    second.store.dispatch(setCollectionRecovery(restored, { ...batch, saved: 2, failures: [] }));
    await second.persistor.flush();
    second.persistor.pause();
    const third = await restartStore();
    assert.equal(selectCollectionRecovery(third.store.getState(), restored), undefined);
    assert.deepEqual(selectSmartCollections(third.store.getState()), [pin.payload]);
    context.mock.timers.tick(10_000);
  });

  it('restores a pinned collection alongside a legacy search across flush and restart', async (context) => {
    context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const existing = { id: 'old', name: 'Notes', query: { ...emptyQuery(), text: 'note' } };
    persisted = {
      savedsearches: JSON.stringify({ items: [existing] }),
      _persist: JSON.stringify({ version: 2, rehydrated: true }),
    };
    const first = await restartStore();
    assert.deepEqual(first.store.getState().savedsearches, { items: [existing] });
    const pin = addSmartCollection({
      name: '待审图片', locationId: 'removed', rootPath: '/photos',
      query: { ...emptyQuery(), tags: ['待审'], extensions: ['jpg'], modifiedAfter: 1001 },
      viewMode: 'gallery', sort: { key: 'modified', dir: 'desc' },
    });
    first.store.dispatch(pin);
    await first.persistor.flush();
    first.persistor.pause();

    // The source is absent at startup. Keep its identity for an explicit relink.
    const second = await restartStore();
    assert.deepEqual(selectSmartCollections(second.store.getState()), [pin.payload]);
    assert.deepEqual(second.store.getState().savedsearches.items, [existing]);
    second.store.dispatch(removeSmartCollection(pin.payload.id));
    await second.persistor.flush();
    second.persistor.pause();

    const third = await restartStore();
    assert.deepEqual(selectSmartCollections(third.store.getState()), []);
    assert.deepEqual(third.store.getState().savedsearches.items, [existing]);
    context.mock.timers.tick(10_000);
  });
});

describe('failed profile rehydration', () => {
  for (const reason of ['timeout', 'invalid root', 'invalid settings']) {
    it('blocks default writes after ' + reason + ', including the close flush', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
      t.mock.method(console, 'error', () => undefined);
      let release!: (value: string) => void;
      const pending = new Promise<string>((resolve) => { release = resolve; });
      t.mock.method(memoryStorage, 'getItem', async () => {
        if (reason === 'timeout') return pending;
        return reason === 'invalid root' ? '{' : JSON.stringify({ settings: '{' });
      });
      const writes = t.mock.method(memoryStorage, 'setItem', async () => undefined);
      delete require_.cache[require_.resolve('./configureStore')];
      const { store, persistor } = await import('./configureStore');
      if (reason === 'timeout') t.mock.timers.tick(5100);
      await bootstrapped(persistor);
      release(JSON.stringify({ settings: JSON.stringify({ language: 'ja' }) }));
      store.dispatch(setLanguage('en'));
      await persistor.flush();
      t.mock.timers.tick(10000);
      assert.equal(writes.mock.calls.length, 0);
    });
  }
});
