import { applyMiddleware, createStore, type Middleware } from 'redux';
import { persistReducer, persistStore, createTransform, REHYDRATE } from 'redux-persist';

import i18n, { ensureLanguageBundle } from '-/i18n';
import { notifyApp } from '-/services/app-notice';
import rootReducer, { RootState } from '-/reducers';
import { ExtensionsState } from '-/reducers/extensions';
import { flushExtensionEditors } from '-/services/extension-save-flush';
import { flushCollectionSaves, setCollectionProfileFlush } from '-/services/collection-save-flush';
import mainProcessStorage, { setPersistFailureHandler } from './storage';
import { createPersistFailureReporter } from './persist-failure';

/**
 * redux-persist: survives app restarts by writing whitelisted slices to a
 * JSON file in the main process (via window.whale IPC). We do not use
 * localStorage because Chromium flushes it asynchronously and the last write
 * can be lost when the renderer process exits.
 */

// Only persist user preferences from the extensions slice; registry is loaded
// from disk at runtime and editState is transient.
const extensionsTransform = createTransform(
  (inboundState: ExtensionsState) => ({
    userDefaults: inboundState.userDefaults,
    enabledOverrides: inboundState.enabledOverrides,
  }),
  (outboundState: Partial<ExtensionsState>) => ({
    registry: null,
    userDefaults: outboundState.userDefaults ?? {},
    enabledOverrides: outboundState.enabledOverrides ?? {},
    editState: {},
  }),
  { whitelist: ['extensions'] }
);

const persistConfig = {
  key: 'whale-root',
  // Bump when the shape of any persisted slice changes in a way that the
  // per-slice `=== undefined` migrations in the reducers can't paper over.
  // v1 = initial 9-slice layout (locations, settings, taglibrary, workflow,
  // recent, savedsearches, extensions, ai). v2 = the `ai` conversation slice
  // was removed together with the built-in AI assistant (0.5.0) — the v2
  // migrate drops the stale persisted key so combineReducers never sees it.
  version: 2,
  storage: mainProcessStorage,
  whitelist: [
    'locations',
    'settings',
    'taglibrary',
    'workflow',
    'recent',
    'savedsearches',
    'extensions',
  ] as string[],
  transforms: [extensionsTransform],
  // Coalesce bursts (typing in the text editor dispatches edit-state updates
  // per keystroke). Without this every dispatch re-serialized the whole root
  // and rewrote the file; the transform already strips editState, but the
  // persistoid still wrote the identical bytes each time.
  throttle: 1000,
  // v2: drop the removed `ai` slice from any pre-0.5.0 persisted root. The
  // settings-level `ai*` fields are stripped separately by the settings
  // reducer (see stripRemovedAiFields in reducers/settings.ts) because
  // settings rehydrates per-key via autoMergeLevel1, not via this migrate.
  // redux-persist's PersistedState is a string-keyed bag; the cast keeps the
  // strict `unknown` signature while preserving the original pass-through.
  migrate: (state: unknown, version: number): Promise<Record<string, unknown>> => {
    if (version === 2 && state && typeof state === 'object' && Object.hasOwn(state, 'ai')) {
      const next = { ...(state as Record<string, unknown>) };
      delete next.ai;
      return Promise.resolve(next);
    }
    return Promise.resolve(state as Record<string, unknown>);
  },
  // Verbose redux-persist logging in dev; off in production. The explicit
  // failure reporter below is what surfaces errors to the user in production.
  debug: process.env.NODE_ENV === 'development',
};

const persistedReducer = persistReducer(persistConfig, rootReducer);

// A rejected IPC read is only one failure path. redux-persist also emits
// REHYDRATE with err on its own timeout, JSON decoding and migration failures.
// Pause before the reducer can schedule the first write of the defaults.
const guardRehydration: Middleware = () => (next) => (action) => {
  if (action.type === REHYDRATE && action.key === persistConfig.key && action.err) {
    reportPersistFailure('read', action.err);
  }
  return next(action);
};
export const store = createStore(persistedReducer, applyMiddleware(guardRehydration));
export const persistor = persistStore(store);
setCollectionProfileFlush(() => persistor.flush());

// Speak the persisted language from the very first frame. The state lives in
// the main process, so it rehydrates asynchronously and i18n has to boot with
// a default (`en`); switching in Root's effect re-rendered the whole tree
// once and flashed an English frame for everyone else. This subscriber is
// registered before react-redux's, so it runs while `PersistGate` still holds
// the tree back — Root then mounts straight into the right language (Root
// keeps the `document.documentElement.lang` sync). Only `en` is bundled
// inline; the other bundles are chunks, so `ensureLanguageBundle` may have to
// fetch one. `whenLanguageSettled` lets `PersistGate`'s `onBeforeLift` hold
// the tree until the switch that rehydration triggered has applied, so the
// gate still never releases the tree in the wrong language.
let syncedLanguage: string | undefined;
/** In-flight switches, newest last. Empty whenever nothing is loading. */
const pendingSwitches: Array<Promise<void>> = [];
function syncLanguage(): void {
  const language = store.getState().settings?.language;
  if (!language || language === syncedLanguage) return;
  syncedLanguage = language;
  const settled = ensureLanguageBundle(language).then(() => {
    if (i18n.language !== language) void i18n.changeLanguage(language);
  });
  pendingSwitches.push(settled);
  // Drop the entry once it settles so the list cannot grow without bound.
  void settled.then(() => {
    const index = pendingSwitches.indexOf(settled);
    // `splice` returns the removed promise; it is deliberately unused.
    void pendingSwitches.splice(index, 1);
  });
}
syncLanguage();
store.subscribe(syncLanguage);

/**
 * Resolves once every language switch started so far has applied — i.e. the
 * bundle for the newest requested language is registered and `i18n.language`
 * points at it. Used as `PersistGate`'s `onBeforeLift`: the gate opens only
 * after the tree can render in the persisted language. `ensureLanguageBundle`
 * never rejects (a failed fetch falls back to `en`), so neither does this.
 */
export function whenLanguageSettled(): Promise<void> {
  return pendingSwitches.length === 0
    ? Promise.resolve()
    : Promise.all(pendingSwitches).then(() => undefined);
}
// A failed rehydrate read must never overwrite the existing blob with reducer
// defaults. Pausing the persistor here happens before redux-persist's REHYDRATE
// handler calls `conditionalUpdate`, so the default state stays in memory only.
const reportPersistFailure = createPersistFailureReporter({
  pause: () => persistor.pause(),
  notify: notifyApp,
  translate: (key) => String(i18n.t(key)),
  log: (message, error) => console.error(message, error),
});
setPersistFailureHandler(reportPersistFailure);

// Ensure pending redux-persist writes are flushed before the window unloads.
// The main process intercepts the close event and asks the renderer to flush.
// Load-bearing with the async (invoke) storage adapter: in-flight writes must
// be drained here before main destroys the window (8s closeFallback aside).
// Extension editors keep their buffers inside the iframe, so a dirty
// drawio/markdown/json tab needs its own flush — redux-persist never sees
// that content (editState is transient and the transform strips it).
if (typeof window !== 'undefined' && window.whale?.onBeforeUnloadFlush) {
  window.whale.onBeforeUnloadFlush(async () => {
    // `flushComplete` MUST run even when a flush rejects (disk full, EACCES,
    // a hung extension iframe): main blocks the close for 8 s waiting for this
    // ack, then force-kills the window. Without the `finally` a single storage
    // failure turned every close into an 8 s hang and dropped the error.
    try {
      await Promise.all([flushCollectionSaves(() => persistor.flush()), flushExtensionEditors()]);
    } catch (error) {
      console.error('[persist] before-unload flush failed:', error);
    } finally {
      window.whale.flushComplete();
    }
  });
}

export type { RootState };
