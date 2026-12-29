import { useEffect } from 'react';
import { useStore } from 'react-redux';
import { applyCollectionVerification, type CollectionRecovery } from '-/domain/collection-recovery';
import i18n from '-/i18n';
import type { RootState } from '-/reducers';
import {
  isCollectionBound, selectCollectionRecovery, selectSmartCollections, setCollectionRecovery,
} from '-/reducers/savedsearches';
import { waitForAllowedRoots } from '-/services/allowed-roots';
import { notifyApp } from '-/services/app-notice';
import { flushCollectionProfile, trackCollectionSave } from '-/services/collection-save-flush';
import { ipcApi } from '-/services/ipc-api';

/** Root mounts inside PersistGate. Capture only the restored records, so a
 * checkpoint for a live edit cannot become a background verification job. */
export function useCollectionRecoveryCheck(): void {
  const store = useStore<RootState>();
  useEffect(() => {
    const initial = store.getState();
    if (initial.settings.smartCollectionsEnabled === false) return;
    const jobs = selectSmartCollections(initial).flatMap((collection) => {
      const record = selectCollectionRecovery(initial, collection);
      if (!record || record.operationId || (!record.proofs?.length && !record.indexErrors.length)) return [];
      const location = initial.locations.items.find((item) => isCollectionBound(collection, item));
      if (!location || location.type !== 'local' || location.isReadOnly) return [];
      return [{ collection, location, record }];
    });
    if (!jobs.length) return;

    let cancelled = false;
    async function verify() {
      // Serialize startup checks to avoid simultaneous index refreshes for
      // several collections pinned to the same location.
      for (const { collection, location, record } of jobs) {
        const current = (expected: CollectionRecovery | undefined) => {
          const state = store.getState();
          return !cancelled && state.settings.smartCollectionsEnabled !== false &&
            state.locations.items.includes(location) &&
            selectSmartCollections(state).some((item) => item.id === collection.id && isCollectionBound(item, location)) &&
            selectCollectionRecovery(state, collection) === expected;
        };
        if (!current(record)) continue;
        let next;
        try {
          const result = await ipcApi.verifyCollectionTags(
            record.rootPath, record.proofs ?? [], record.indexErrors.map(({ filePath }) => filePath)
          );
          if (!current(record)) continue;
          next = applyCollectionVerification(record, result);
        } catch (error) {
          // An unavailable location leaves its existing manual review intact.
          console.warn('[collection] automatic verification failed', error);
          continue;
        }
        if (next === record) continue;
        const action = setCollectionRecovery(collection, next);
        store.dispatch(action);
        await flushCollectionProfile();
        if (!current(action.payload.record ?? undefined)) continue;
        const confirmed = next.saved - record.saved;
        const refreshed = record.indexErrors.length + confirmed - next.indexErrors.length;
        const summary = [collection.name];
        if (confirmed) summary.push(i18n.t('collectionTagConfirmed', { count: confirmed }));
        if (refreshed) summary.push(i18n.t('collectionTagIndexed', { count: refreshed }));
        if (summary.length > 1) notifyApp(summary.join(' · '), 'info');
      }
    }

    // Yield even if roots are already registered. StrictMode retires its
    // first effect before either continuation can issue an IPC.
    void waitForAllowedRoots().then(() => {
      if (!cancelled) trackCollectionSave(verify());
    }).catch((error: unknown) => {
      if (!cancelled) console.warn('[collection] root registration failed', error);
    });
    return () => { cancelled = true; };
  }, [store]);
}
