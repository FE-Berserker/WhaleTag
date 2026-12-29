import { persistRead, persistWrite, persistDelete, waitForReceiptCleanup } from '../persist-storage';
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
 * Split out of the old god-registrar `ipc.ts` (docs/01 §13) — behavior is
 * verbatim.
 */

export function registerPersistHandlers(): void {
  typedHandle('persist:read', (_event, key) => persistRead(key));
  typedHandle('persist:listReceiptTemps', async () => {
    await waitForReceiptCleanup();
    return listCollectionReceiptTemps();
  });
  typedHandle('persist:manageReceiptTemp', async (_event, token, action) => {
    await waitForReceiptCleanup();
    return manageCollectionReceiptTemp(token, action);
  });
  typedHandle('persist:write', (_event, key, value) =>
    persistWrite(key, value)
  );
  typedHandle('persist:delete', (_event, key) =>
    persistDelete(key)
  );
}
