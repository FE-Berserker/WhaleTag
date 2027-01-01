/**
 * Redux-persist storage adapter backed by main-process file IO (async IPC).
 *
 * Electron's localStorage is asynchronously flushed to disk by Chromium and
 * can lose data on process exit. This adapter routes every read/write through
 * `window.whale` async IPC (`invoke`) to the main process, which commits the
 * JSON file (atomic tmp + rename) before the invoke resolves — the durability
 * guarantee of the old `sendSync` adapter, but without blocking the renderer
 * main thread or the main-process event loop (2026-07-18 migration; the
 * `persist:*Sync` channels were removed).
 *
 * Rehydration is async: `PersistGate` (index.tsx) already gates first render
 * on it. Pending writes are drained on window close via `persistor.flush()`
 * in configureStore.ts — that handshake is load-bearing and must stay,
 * otherwise the last in-flight write could be lost when the window closes.
 *
 * Robustness (H.25 — settings reverting to defaults):
 *  - A read failure is **not** reported as `null`. `null` means the file is
 *    absent (first run); rejecting lets `configureStore` pause redux-persist
 *    before the defaults can be written over the real file.
 *  - The getItem path is **defensive** about what the main process hands back.
 *    A non-null, non-undefined, non-string value is treated as a read failure
 *    rather than fed into `JSON.parse` and corrupting the rehydrated state.
 *  - Failures are reported to the registered handler (one user-visible notice
 *    + pause on read failure) and logged, so nothing is silently swallowed.
 *  - The legacy localStorage migration is still here, but it now logs
 *    when it actually moves bytes (so a one-time migration is visible) and
 *    drops the blob once the copy is on disk, so it stays one-time.
 */

import type { Storage } from 'redux-persist';
import { acknowledgeCollectionReceipts, restoreCollectionReceipts } from './collection-journal';

export type PersistFailureKind = 'read' | 'write' | 'delete';
export type PersistFailureHandler = (
  kind: PersistFailureKind,
  error: unknown
) => void;

let failureHandler: PersistFailureHandler | null = null;

/**
 * Register the store-level failure handler. Kept as a module setter instead of
 * an import from configureStore to avoid a cycle: redux-persist constructs the
 * storage adapter before the store/persistor exist.
 */
export function setPersistFailureHandler(
  handler: PersistFailureHandler | null
): void {
  failureHandler = handler;
}

function reportFailure(kind: PersistFailureKind, error: unknown): void {
  if (!failureHandler) return;
  try {
    failureHandler(kind, error);
  } catch (e) {
    // A throwing reporter must not turn a failed storage operation into an
    // unhandled rejection inside redux-persist's write chain.
    console.error('[persist-storage-adapter] failure handler threw', e);
  }
}

function assertWhale(): void {
  if (typeof window === 'undefined' || !window.whale) {
    throw new Error('Main-process storage requires window.whale');
  }
}

// flush() awaits redux-persist's most recent promise only. Keep every root
// write and its receipt acknowledgement in that promise's dependency chain.
let previousSave = Promise.resolve();
function queueSave(task: () => Promise<void>): Promise<void> {
  const run = previousSave.then(task);
  previousSave = run.catch(() => undefined);
  return run;
}

const PROFILE_KEY = 'persist:whale-root';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// redux-persist accepts primitives and arrays as empty roots. Several reducers
// also reset unusable lists to defaults. Reject those before hydration or a
// one-time legacy migration can replace the user's only copy.
async function readProfile(value: string): Promise<string> {
  if (!value.trim()) throw new Error('Existing profile is empty');
  const root: unknown = JSON.parse(value);
  if (!isRecord(root) || !Object.keys(root).length) throw new Error('Invalid profile root');
  const lists = new Map([
    ['locations', 'items'], ['recent', 'items'], ['savedsearches', 'items'],
    ['taglibrary', 'groups'], ['workflow', 'stages'],
  ]);
  for (const [name, data] of Object.entries(root)) {
    if (typeof data !== 'string') throw new Error('Invalid profile encoding: ' + name);
    const slice: unknown = JSON.parse(data);
    const list = lists.get(name);
    if (!list && name !== 'settings' && name !== 'extensions' && name !== '_persist') continue;
    if (!isRecord(slice) || (list && !Array.isArray(slice[list]))) {
      throw new Error('Invalid profile data: ' + name);
    }
  }
  return restoreCollectionReceipts(value);
}

const mainProcessStorage: Storage = {
  getItem: async (key: string): Promise<string | null> => {
    assertWhale();
    let value: unknown;
    try {
      value = await window.whale.persistRead(key);
      if (key === PROFILE_KEY && value !== null) {
        if (typeof value !== 'string') throw new Error('Invalid profile response');
        return await readProfile(value);
      }
    } catch (e) {
      console.error('[persist-storage-adapter] read IPC failed for', key, e);
      reportFailure('read', e);
      // Reject: returning null here makes redux-persist believe this is a
      // fresh install and immediately rewrite the defaults (data loss).
      throw e;
    }
    if (value === null || value === undefined) {
      // One-time migration from the old localStorage-backed storage. If the new
      // JSON file does not exist yet but localStorage still has the redux-
      // persist blob, copy it over so existing users do not lose settings.
      if (typeof localStorage !== 'undefined') {
        let legacy: string | null = null;
        try {
          legacy = localStorage.getItem(key);
        } catch (e) {
          // A sealed quota or a disabled storage must not fail the read: the
          // file is simply absent, so redux-persist sees a first run.
          console.warn('[persist-storage-adapter] could not read localStorage for', key, e);
        }
        if (legacy !== null) {
          let restored = legacy;
          if (key === PROFILE_KEY) {
            try {
              restored = await readProfile(legacy);
            } catch (error) {
              reportFailure('read', error);
              throw error;
            }
          }
          console.warn(
            '[persist-storage-adapter] migrating legacy localStorage blob for',
            key
          );
          try {
            await window.whale.persistWrite(key, legacy);
            // The file is now the only copy. Leaving the blob behind means the
            // "one-time" migration runs again whenever the file goes missing
            // on its own (a fresh profile directory restored over, a partial
            // backup) and quietly puts every setting back to the day of the
            // migration. A failed write keeps it, so the next read retries.
            try {
              localStorage.removeItem(key);
            } catch (e) {
              // Nothing is lost either way: the file is written, the stale
              // blob just survives until the storage becomes writable again.
              console.error(
                '[persist-storage-adapter] failed to drop the migrated localStorage blob for',
                key,
                e
              );
            }
          } catch (e) {
            // The legacy blob is still the user's real state; use it for this
            // session even if the migration write failed (the next persist
            // write retries the same file). Never fall back to defaults here.
            console.error(
              '[persist-storage-adapter] failed to write migrated blob for',
              key,
              e
            );
            reportFailure('write', e);
          }
          return restored;
        }
      }
      return null;
    }
    if (typeof value !== 'string') {
      const error = new Error(
        `persist read returned non-string for ${key} (type: ${typeof value})`
      );
      console.error('[persist-storage-adapter]', error.message, '— discarding');
      reportFailure('read', error);
      throw error;
    }
    return value;
  },
  setItem: (key: string, value: string): Promise<void> => queueSave(async () => {
    assertWhale();
    try {
      await window.whale.persistWrite(key, value);
      if (key === PROFILE_KEY) await acknowledgeCollectionReceipts(value);
    } catch (e) {
      // Surface the failure: the previous file is still intact, but the
      // `setItem` Promise now rejects, so redux-persist logs the error and the
      // user gets a notice instead of losing changes silently.
      console.error('[persist-storage-adapter] write IPC failed for', key, e);
      reportFailure('write', e);
      throw e;
    }
  }),
  removeItem: (key: string): Promise<void> => queueSave(async () => {
    assertWhale();
    try {
      await window.whale.persistDelete(key);
    } catch (e) {
      console.error('[persist-storage-adapter] delete IPC failed for', key, e);
      reportFailure('delete', e);
      throw e;
    }
  }),
};

export default mainProcessStorage;
