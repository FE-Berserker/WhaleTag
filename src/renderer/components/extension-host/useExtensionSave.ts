import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';
import type { useDispatch } from 'react-redux';
import type { TFunction } from 'i18next';
import {
  type HostMessage,
  isSaveAckCurrent,
} from '../../../shared/extension-types';
import { ipcApi } from '-/services/ipc-api';
import { notifyApp } from '-/services/app-notice';
import { setFileEditState } from '-/reducers/extensions';

export interface ExtensionSaveInputs {
  dispatch: ReturnType<typeof useDispatch>;
  t: TFunction;
  tabId: string;
  filePath: string;
  readOnly: boolean;
  loadFailed: boolean;
  postToExtension: (message: HostMessage) => void;
  markTabSavedContent: (tabId: string, content: string) => void;
  registerSaveCurrent: (
    tabId: string,
    fn: (() => Promise<boolean>) | null
  ) => void;
  latestRevisionRef: MutableRefObject<number | undefined>;
  lastWrittenContentRef: MutableRefObject<string | null>;
}

/**
 * The save pipeline of an extension tab: `handleSave` (serialized,
 * revision-aware writes), `saveCurrent` - registered with the tab provider so
 * closing a tab flushes first - and the waiters that let every close caller
 * share one write.
 */
export function useExtensionSave({
  dispatch,
  t,
  tabId,
  filePath,
  readOnly,
  loadFailed,
  postToExtension,
  markTabSavedContent,
  registerSaveCurrent,
  latestRevisionRef,
  lastWrittenContentRef,
}: ExtensionSaveInputs) {
  const [saving, setSaving] = useState(false);

  // The write currently in flight (serialized: a second save chains after it
  // instead of being refused, so a close requested mid-save still lands).
  const saveInFlightRef = useRef<Promise<boolean> | null>(null);
  // Everyone waiting for "the document on disk is current": each `saveCurrent`
  // caller adds one entry, the next completed write answers them all. A single
  // slot used to mean a second caller (close during a flush, a batch refresh)
  // silently replaced the first, which then waited out its 15 s timeout and
  // reported a failure for a save that had succeeded.
  const saveWaitersRef = useRef(
    new Set<{ resolve: (ok: boolean) => void; timer: ReturnType<typeof setTimeout> }>()
  );
  // A `requestSave` is out with the extension and not yet answered.
  const saveRequestedRef = useRef(false);
  // Counts `handleSave` calls: lets a write tell whether a newer save has
  // been queued behind it.
  const saveSeqRef = useRef(0);

  // Unmount only (the host cleanup effect re-runs whenever `dispatch` changes, and a
  // waiter must survive a re-render): nobody will answer the waiters once the
  // iframe is gone. Resolve them as failed (and stop their timers) rather than
  // leaving 15 s timeouts to fire notices into the next view.
  useEffect(
    () => () => {
      for (const waiter of saveWaitersRef.current) {
        clearTimeout(waiter.timer);
        waiter.resolve(false);
      }
      saveWaitersRef.current.clear();
    },
    []
  );

  /**
   * Resolve every waiter with `ok` and stop their timers — but only once the
   * write queue has drained: a waiter stands for "the bytes the extension
   * handed over are on disk", and a save queued behind this one still has
   * bytes outstanding. The last write in the chain is the one that settles.
   */
  const settleSaveWaiters = useCallback((ok: boolean) => {
    if (saveInFlightRef.current) return;
    for (const waiter of saveWaitersRef.current) {
      clearTimeout(waiter.timer);
      waiter.resolve(ok);
    }
    saveWaitersRef.current.clear();
  }, []);

  const handleSave = useCallback(
    async (content: string, revision?: number): Promise<boolean> => {
      if (readOnly) {
        notifyApp(
          t('extensionSaveError', { message: t('readOnlyLocation') })
        );
        return false;
      }
      setSaving(true);
      const mySeq = ++saveSeqRef.current;
      const write = async (): Promise<boolean> => {
        try {
          await ipcApi.writeFileWithRevision(filePath, content);
          lastWrittenContentRef.current = content;
          // The tab may be unmounted later by the iframe mount policy and
          // rebuilt from this cache; keep it at the bytes now on disk (also
          // when the ack is stale — the write itself still landed).
          markTabSavedContent(tabId, content);
          postToExtension({ type: 'savingFile', path: filePath, revision });
          const ackCurrent = isSaveAckCurrent(revision, latestRevisionRef.current);
          dispatch(
            setFileEditState(tabId, {
              // An older write still completed successfully, but it must not
              // clear dirty for edits reported while that write was pending.
              ...(ackCurrent ? { dirty: false } : {}),
              saving: false,
            })
          );
          // A save queued behind this one carries the newer bytes, so an
          // "outdated" report here would only be noise about a state that is
          // about to be fixed; the last write in the chain reports.
          if (!ackCurrent && saveSeqRef.current === mySeq) {
            // The bytes on disk are already outdated. Report the save as failed
            // so a close or window flush cannot discard the newer editor state.
            notifyApp(
              t('extensionSaveError', { message: t('extensionSaveOutdated') })
            );
          }
          return ackCurrent;
        } catch (e) {
          dispatch(
            setFileEditState(tabId, {
              dirty: true,
              saving: false,
            })
          );
          notifyApp(
            t('extensionSaveError', {
              message: e instanceof Error ? e.message : String(e),
            })
          );
          return false;
        }
      };
      // Serialize writes: the previous write's outcome is not this one's, so
      // chain after it whether it resolved or rejected.
      const previous = saveInFlightRef.current;
      const next = previous ? previous.then(write, write) : write();
      saveInFlightRef.current = next;
      try {
        return await next;
      } finally {
        if (saveInFlightRef.current === next) {
          saveInFlightRef.current = null;
          setSaving(false);
        }
      }
    },
    [
      dispatch,
      filePath,
      postToExtension,
      readOnly,
      tabId,
      t,
      markTabSavedContent,
      // `useRef` results of the host: same identity for the tab's lifetime.
      lastWrittenContentRef,
      latestRevisionRef,
    ]
  );

  // §unsaved-close — waiters for the in-flight `requestSave` round-trip. Added
  // by `saveCurrent`, resolved by the `parentSaveDocument` case in onMessage
  // once the extension hands back its latest content and `handleSave` writes
  // it. Waiters + timeout, without a second message listener.

  // Ask the extension to save its current document and wait for the write to
  // land. Exposed to `requestCloseCurrent` (in the context provider, where
  // closeView/setActiveView live) via the registered ref. Returns false on
  // read-only, timeout (15s — covers large-file writes + revision backup), or
  // write failure; the caller then keeps the view open.
  const saveCurrent = useCallback(async (): Promise<boolean> => {
    if (loadFailed) {
      notifyApp(t('extensionSaveError', { message: t('extLoadFailed') }));
      return false;
    }
    if (readOnly) {
      notifyApp(
        t('extensionSaveError', { message: t('readOnlyLocation') })
      );
      return false;
    }
    return new Promise<boolean>((resolve) => {
      const waiter = {
        resolve,
        timer: setTimeout(() => {
          saveWaitersRef.current.delete(waiter);
          if (saveWaitersRef.current.size === 0) {
            // Nothing else is waiting: the outstanding request is dead too.
            saveRequestedRef.current = false;
          }
          // This host owns the failure notice; the close provider only
          // restores focus for a registered handler that returned false.
          notifyApp(
            t('extensionSaveError', { message: t('extensionSaveTimeout') })
          );
          resolve(false);
        }, 15000),
      };
      saveWaitersRef.current.add(waiter);
      // If a save is already in flight or already requested (toolbar Save
      // clicked a moment ago, or another close caller), don't fire a second
      // requestSave — the pending parentSaveDocument will answer this waiter
      // too. Otherwise ask the extension to save.
      if (!saveInFlightRef.current && !saveRequestedRef.current) {
        saveRequestedRef.current = true;
        postToExtension({ type: 'requestSave', path: filePath });
      }
    });
  }, [postToExtension, filePath, loadFailed, readOnly, t]);

  // Register this tab's saveCurrent into the context so closeTab(tabId) can
  // trigger a save before closing. Keyed by tab id; cleared on unmount.
  useEffect(() => {
    registerSaveCurrent(tabId, saveCurrent);
    return () => {
      registerSaveCurrent(tabId, null);
    };
  }, [registerSaveCurrent, saveCurrent, tabId]);

  return { saving, handleSave, settleSaveWaiters, saveRequestedRef };
}
