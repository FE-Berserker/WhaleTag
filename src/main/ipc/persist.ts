import { isReceiptKey, persistRead, persistWrite, persistDelete, profileKey, waitForReceiptCleanup } from '../persist-storage';
import { listCollectionReceiptTemps, manageCollectionReceiptTemp } from '../collection-receipt-review';
import { typedHandle } from './typed';

/**
 * redux-persist storage handlers backed by a main-process JSON file.
 * localStorage in Electron is asynchronously flushed by Chromium and can
 * lose data on process exit. The handlers commit the blob via async fs
 * (atomic tmp + rename) so state is on disk before the invoke resolves —
 * same durability as the removed sendSync + sync-fs variant, but without
 * blocking the renderer main thread or the main event loop (2026-07-18).
 *
 * The renderer can read and acknowledge a collection receipt. Only the
 * main-process journal can create one. Validate before filename mapping.
 */
function readableKey(key: string): string {
  if (key !== profileKey && !isReceiptKey(key)) throw new Error('Invalid persistence key');
  return key;
}

export function registerPersistHandlers(): void {
  typedHandle('persist:read', (_event, key) => persistRead(readableKey(key)));
  typedHandle('persist:listReceiptTemps', async () => {
    await waitForReceiptCleanup();
    return listCollectionReceiptTemps();
  });
  typedHandle('persist:manageReceiptTemp', async (_event, token, action) => {
    await waitForReceiptCleanup();
    return manageCollectionReceiptTemp(token, action);
  });
  typedHandle('persist:write', (_event, key, value) => {
    if (key !== profileKey || typeof value !== 'string') throw new Error('Invalid profile write');
    return persistWrite(key, value);
  });
  typedHandle('persist:delete', (_event, key) => persistDelete(readableKey(key)));
}
