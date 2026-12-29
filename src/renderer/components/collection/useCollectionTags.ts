import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { reconcile } from '../../../shared/collection-receipts';
import type {
  CollectionReviewSnapshot, CollectionTagEdit, CollectionTagResult, DirEntry, IndexEntry,
} from '../../../shared/ipc-types';
import { useTagMetaContext } from '-/hooks/TagMetaContextProvider';
import {
  isFileIdentity, manualReviewPaths, pendingCount, retryEdits, sameReview, type CollectionBatch,
} from '-/domain/collection-recovery';
import { trackCollectionSave } from '-/services/collection-save-flush';
import { notifyApp } from '-/services/app-notice';
import { errorMessage } from '-/services/errors';
import { ipcApi } from '-/services/ipc-api';
import { joinPath } from '-/services/path-util';
import type { CollectionTagChange } from './collectionTagTypes';

interface Options {
  rootPath: string;
  readOnly: boolean;
  entries?: IndexEntry[];
  reloadLoaded: () => void;
  recovery?: CollectionBatch;
  saveRecovery: (batch: CollectionBatch | null) => Promise<void> | void;
}

/** A bound collection restores its last unresolved batch without replaying it.
 * A fresh search can never replace a failed edit's file or tag snapshot. */
export function useCollectionTags({
  rootPath, readOnly, entries, reloadLoaded, recovery, saveRecovery,
}: Options) {
  const { saveCollection } = useTagMetaContext();
  const [permitted, setPermitted] = useState<boolean | null>(null);
  const [batch, setBatch] = useState<CollectionBatch | null>(recovery ?? null);
  const [restored, setRestored] = useState(!!recovery);
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const pending = useRef<'write' | 'review' | null>(null);
  const lastRecovery = useRef(recovery);
  const writable = permitted === true && !readOnly;
  const report = batch;
  const latest = useRef({ report, rootPath, writable });
  useLayoutEffect(() => { latest.current = { report, rootPath, writable }; }, [report, rootPath, writable]);

  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  // Startup verification may finish after the user has opened this dialog.
  // Do not mirror our own in-flight checkpoint as a completed operation.
  useLayoutEffect(() => {
    if (lastRecovery.current === recovery) return;
    lastRecovery.current = recovery;
    if (!restored || pending.current === 'write' || recovery?.operationId) return;
    setBatch(recovery ?? null);
    setRestored(!!recovery);
    reloadLoaded();
  }, [recovery, restored, reloadLoaded]);
  useLayoutEffect(() => {
    setPermitted(null);
    if (readOnly) return;
    let cancelled = false;
    void ipcApi.canEditCollection(rootPath).then((ok) => {
      if (!cancelled) setPermitted(ok);
    }).catch((error: unknown) => {
      if (cancelled) return;
      setPermitted(false);
      notifyApp(errorMessage(error));
    });
    return () => { cancelled = true; };
  }, [rootPath, readOnly]);

  const legacyPaths = useMemo(() => manualReviewPaths(report), [report]);
  const readLegacy = useCallback(async (paths: string[]) => {
    if (!active.current || !latest.current.writable || latest.current.report !== report ||
        latest.current.rootPath !== rootPath || !paths.every((path) => legacyPaths.includes(path))) {
      throw new Error('Collection review no longer available');
    }
    return ipcApi.reviewCollectionTags(rootPath, paths);
  }, [legacyPaths, report, rootPath]);
  const needsSync = !!(report?.indexErrors.length || report?.uncertain.length);
  const canApply = writable && !needsSync && !batch?.failures.length;

  async function update(next: CollectionBatch | null) {
    if (pending.current === 'review') pending.current = 'write';
    await saveRecovery(next);
    if (active.current) {
      setBatch(next);
      setRestored(false);
    }
  }

  async function submit(edits: CollectionTagEdit[], previous: CollectionBatch | null) {
    if (pending.current || !writable || !edits.length) return;
    pending.current = 'write';
    setBusy(true);
    try {
      // Persist a non-retryable checkpoint BEFORE sending the first write.
      // Every retry gets a new token, even if the same paths are selected.
      const operationId = Array.from(crypto.getRandomValues(new Uint8Array(16)),
        (byte) => byte.toString(16).padStart(2, '0')).join('');
      const ready = saveRecovery({ ...reconcile(previous, edits, [], operationId), operationId });
      if (ready) await ready;
      let results: CollectionTagResult[];
      try {
        results = await saveCollection(rootPath, edits, operationId);
      } catch (error) {
        // No reliable write receipt. Offer an index check, never replay.
        notifyApp(errorMessage(error));
        results = [];
      }
      const next = reconcile(previous, edits, results, operationId);
      await update(next);
      if (active.current && next.saved > (previous?.saved ?? 0)) reloadLoaded();
    } finally {
      pending.current = null;
      if (active.current) setBusy(false);
    }
  }

  function apply(selected: DirEntry[], change: CollectionTagChange) {
    if (!entries || !canApply || (!change.add.length && !change.remove.length)) return;
    const paths = new Set(selected.map((entry) => entry.path));
    const edits: CollectionTagEdit[] = [];
    for (const { path, identity, size, mtime, isDir, tags } of entries) {
      const filePath = joinPath(rootPath, path);
      if (!paths.delete(filePath)) continue;
      if (!isFileIdentity(identity)) return;
      edits.push({ filePath, identity, size, mtime, isDir, tags, add: change.add, remove: change.remove });
    }
    if (paths.size) {
      reloadLoaded();
      return;
    }
    trackCollectionSave(submit(edits, null));
  }

  function retry(filePath?: string) {
    if (!batch) return;
    trackCollectionSave(submit(retryEdits(batch, filePath), batch));
  }

  function currentReview() {
    return active.current && latest.current.rootPath === rootPath && latest.current.report === report &&
      latest.current.writable === writable && lastRecovery.current === recovery;
  }

  // Inspect/refresh only exact rows. Ordinary directory refresh can traverse
  // subtrees and migrate sidecars, neither is appropriate for an old record.
  async function refreshLegacy(paths: string[]) {
    const result = await ipcApi.verifyCollectionTags(rootPath, [], paths);
    if (result.indexErrors.length) throw new Error(result.indexErrors[0].error);
  }

  async function resolveLegacy(filePath: string, snapshot?: CollectionReviewSnapshot) {
    if (!report || !currentReview() || pending.current || !legacyPaths.includes(filePath)) return false;
    pending.current = 'review';
    setBusy(true);
    try {
      if (snapshot) {
        if (!writable) return false;
        await refreshLegacy([filePath]);
        if (!currentReview()) return false;
        const rows = await readLegacy([filePath]);
        if (!currentReview() || rows.length !== 1 || !sameReview(snapshot, rows[0])) return false;
      }
      // Neither "reviewed" nor "forget" says anything about the old write.
      const next = { ...report, uncertain: report.uncertain.filter((path) => path !== filePath) };
      await update(pendingCount(next) ? next : null);
      if (snapshot && active.current) reloadLoaded();
      return true;
    } catch (error) {
      notifyApp(errorMessage(error));
      return false;
    } finally {
      pending.current = null;
      if (active.current) setBusy(false);
    }
  }

  function confirmLegacy(snapshot: CollectionReviewSnapshot) {
    const result = resolveLegacy(snapshot.filePath, snapshot);
    trackCollectionSave(result.then(() => undefined));
    return result;
  }

  async function sync() {
    if (!report || !needsSync || !writable || pending.current || !currentReview()) return;
    pending.current = 'review';
    setBusy(true);
    let refreshed = false;
    try {
      const paths = [...report.indexErrors, ...(report.proofs ?? [])].map((item) => item.filePath);
      if (paths.length) {
        await ipcApi.refreshCollectionIndex(rootPath, paths);
        if (!currentReview()) return;
        refreshed = true;
        await update(report.saved || report.failures.length || legacyPaths.length
          ? { ...report, indexErrors: [], uncertain: legacyPaths, proofs: undefined } : null);
      }
      if (legacyPaths.length && active.current) {
        refreshed = true;
        await refreshLegacy(legacyPaths);
      }
    } finally {
      if (active.current && refreshed) reloadLoaded();
      pending.current = null;
      if (active.current) setBusy(false);
    }
  }

  return {
    busy, writable, checking: !readOnly && permitted === null, canApply, report, restored, needsSync, apply,
    legacyPaths, readLegacy: writable ? readLegacy : undefined, confirmLegacy: writable ? confirmLegacy : undefined,
    forgetLegacy: (path: string) => trackCollectionSave(resolveLegacy(path).then(() => undefined)),
    retry: writable ? retry : undefined,
    dismiss: needsSync ? undefined : () => trackCollectionSave(update(null)),
    sync: () => trackCollectionSave(sync()),
  };
}
