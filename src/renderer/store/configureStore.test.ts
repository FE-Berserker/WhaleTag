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
  setItem: async (): Promise<void> => undefined,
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

describe('configureStore startup language', () => {
  it('switches i18next to the persisted language before the tree is released', async () => {
    // redux-persist v5 stores every slice as its own JSON string inside the
    // root blob (`getStoredState` deserializes twice), exactly as the real
    // adapter's file would read.
    persisted = {
      settings: JSON.stringify({ language: 'zh' }),
      _persist: JSON.stringify({ version: 2, rehydrated: true }),
    };
    const { store, persistor } = await import('./configureStore');
    await bootstrapped(persistor);

    assert.equal(store.getState().settings.language, 'zh', 'the state rehydrated');
    // No await between "bootstrapped" and this check: the switch is made by a
    // store subscriber, which runs before react-redux lets PersistGate render.
    assert.equal(i18n.language, 'zh');
    assert.equal(String(i18n.t('missing.key', { defaultValue: 'probe' })), 'probe');

    // A later change goes through the same path (Root's effect finds nothing to do).
    store.dispatch(setLanguage('ja'));
    assert.equal(i18n.language, 'ja');
  });
});
