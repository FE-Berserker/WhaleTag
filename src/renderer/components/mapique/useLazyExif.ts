import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { DirEntry, ExifProcessedRecord, WhaleLocation } from '../../../shared/ipc-types';
import { entriesNeedingExif } from '../../domain/mapique';
import { ipcApi } from '-/services/ipc-api';
import type { MapiqueNotice } from './constants';
import type { GeoTagSidecar } from './tray-data';

export interface LazyExifParams {
  /** Non-recursive entries of the current directory. */
  candidates: DirEntry[];
  sidecars: Record<string, GeoTagSidecar>;
  readOnly: boolean;
  onGpsFound: (entry: DirEntry, lat: number, lng: number) => void;
  setNotice: (notice: MapiqueNotice | null) => void;
  /** The active location; `null` outside any location. */
  currentLocation: Pick<WhaleLocation, 'path'> | null;
  currentDirectoryPath: string;
}

export interface LazyExifResult {
  extractingActive: boolean;
  handleRefreshExifCache: () => void;
}

/**
 * P2-3: EXIF-backed photo geocoding for the current directory, extracted in
 * small batches on demand and remembered per location. Extracted from
 * `MapiqueView.tsx` (docs/19 P3-30). The body is unchanged except for the
 * cache gate below (P2-5): extraction now waits for the persisted cache.
 */
export function useLazyExif({
  candidates,
  sidecars,
  readOnly,
  onGpsFound,
  setNotice,
  currentLocation,
  currentDirectoryPath,
}: LazyExifParams): LazyExifResult {
  const { t } = useTranslation();

  // True while one or more EXIF-extraction batches are still running. Tracked
  // via a counter ref so the spinner clears reliably even when the effect
  // re-runs (and cancels a prior batch) mid-extraction.
  const [extractingActive, setExtractingActive] = useState(false);
  const activeBatchesRef = useRef(0);
  // Files whose EXIF we have already attempted to extract (success or fail).
  // Cleared when the user navigates to a different directory — EXIF reads are
  // cheap and re-extracting is safer than caching a stale "already tried"
  // flag forever (P0-3 from plan §H.21).
  const processedRef = useRef<Set<string>>(new Set());

  // True once the persisted cache of the current directory has been read —
  // or when there is nothing to read. The lazy-EXIF effect below waits for
  // it. It used to read `processedRef` synchronously in the same commit,
  // while the load below was still in flight, so the persisted "no GPS"
  // records were bypassed on the first pass and every photo without GPS was
  // extracted again each time the perspective opened (docs/19 P2-5).
  const cacheSettledRef = useRef(true);
  // Bumped whenever a cache read starts. A read that settles after a newer
  // one started (directory change, Refresh) must not write its records.
  const cacheGenerationRef = useRef(0);
  // State twin of "the cache settled", the re-entry hook for the effect below.
  const [cacheVersion, setCacheVersion] = useState(0);

  // P3-4: bump to re-trigger EXIF extraction (e.g. after "Refresh" button
  // clears the persisted cache). Refs alone don't trigger the lazy-EXIF
  // effect, so a state bump is the simplest re-entry hook.
  const [exifRefreshKey, setExifRefreshKey] = useState(0);

  // P0-3 from plan §H.21: clear the EXIF "already tried" cache when the user
  // navigates to a different directory. Without this, deleting a sidecar's
  // lat/lng manually (or switching between two photo folders with the same
  // filenames) would never trigger re-extraction — `processedRef` would keep
  // blocking it for the component's lifetime.
  //
  // P3-4: replace the pure-clear effect with a clear-then-load. The clear
  // happens synchronously so the lazy-EXIF effect below doesn't fire with a
  // stale `processedRef`, then the persisted cache is rehydrated from
  // `index.db` to skip files we've already proven have no GPS.
  useEffect(() => {
    const rootPath = currentLocation?.path;
    const generation = ++cacheGenerationRef.current;
    processedRef.current = new Set();
    if (!rootPath) {
      // Nothing to wait for — also unblocks the effect below when a load was
      // in flight and the location went away in the meantime.
      cacheSettledRef.current = true;
      return;
    }
    cacheSettledRef.current = false;
    let cancelled = false;
    // Fire-and-forget: the IIFE handles its own errors, the effect only
    // flips `cancelled`.
    void (async () => {
      let records: ExifProcessedRecord[] = [];
      try {
        records = await ipcApi.loadExifProcessed(rootPath);
      } catch {
        // If the load fails (db missing, permission, etc.) leave the
        // in-memory set empty — extraction will re-attempt the work, and
        // the user can still hit Refresh to retry.
      }
      if (cancelled || generation !== cacheGenerationRef.current) return;
      const next = new Set<string>();
      for (const r of records) next.add(r.path);
      processedRef.current = next;
      cacheSettledRef.current = true;
      setCacheVersion((v) => v + 1);
    })();
    return () => {
      cancelled = true;
    };
  }, [currentDirectoryPath, currentLocation?.path]);

  // P3-4: wipe the persisted EXIF cache and re-trigger extraction. The
  // state bump feeds the lazy-EXIF effect below (refs alone don't).
  const handleRefreshExifCache = useCallback(async () => {
    const rootPath = currentLocation?.path;
    if (!rootPath) return;
    try {
      await ipcApi.clearExifProcessed(rootPath);
    } catch {
      // Best-effort; the in-memory clear + refresh still helps the user.
    }
    // A cache read that is still in flight belongs to the cache that was
    // just wiped: discard it, and don't let the effect below wait for it.
    cacheGenerationRef.current += 1;
    cacheSettledRef.current = true;
    processedRef.current = new Set();
    setExifRefreshKey((k) => k + 1);
    setNotice({ message: t('mapiqueExifCacheCleared') });
  }, [currentLocation?.path, t, setNotice]);

  // Lazy EXIF extraction for media candidates without GPS.
  useEffect(() => {
    // A read-only location refuses every sidecar write, so extracting here
    // would only raise one "read-only" notice per photo. Viewing the map and
    // placing markers by hand keep working.
    if (readOnly) return;
    // The persisted cache decides what still needs extracting: wait for it.
    if (!cacheSettledRef.current) return;
    const rootPath = currentLocation?.path;
    const missing = entriesNeedingExif(candidates, sidecars).filter(
      (e) => !processedRef.current.has(e.path)
    );
    if (missing.length === 0) return;

    // Only mark a path as "processed" once extraction has actually succeeded
    // (or definitively returned null). Marking upfront would permanently cache
    // transient failures (file lock, IO error, malformed EXIF) and prevent
    // re-attempts — plan §H.21 P0-2.
    const markProcessed = (path: string) => processedRef.current.add(path);

    // P3-4: persist the result so reopening this directory skips the file.
    // The try/catch is intentionally broad: a SQLite write failure must
    // never block the in-memory processedRef (which already short-circuits
    // the re-attempt within this session).
    // Batch EXIF results into one IPC (one transaction + fsync per batch)
    // instead of one IPC per image — a folder of N photos used to fire N
    // fsyncs on the main thread. Flushed when the batch fills and on completion.
    const EXIF_BATCH = 25;
    const pending: ExifProcessedRecord[] = [];
    const flushExif = (): void => {
      if (!rootPath || pending.length === 0) return;
      const batch = pending.splice(0, pending.length);
      ipcApi.markExifProcessedMany(rootPath, batch).catch(() => {
        // best-effort: swallow — in-memory processedRef is still correct.
      });
    };
    const persistExif = (path: string, gps: { lat: number; lng: number } | null) => {
      pending.push({
        path,
        status: gps ? 'ok' : 'none',
        lat: gps ? gps.lat : null,
        lng: gps ? gps.lng : null,
        triedAt: Date.now(),
      });
      if (pending.length >= EXIF_BATCH) flushExif();
    };

    let cancelled = false;
    const CONCURRENCY = 8;
    const queue = [...missing];

    activeBatchesRef.current += 1;
    setExtractingActive(true);

    async function worker() {
      while (!cancelled && queue.length > 0) {
        const entry = queue.shift()!;
        try {
          const gps = await ipcApi.extractGps(entry.path);
          if (cancelled) return;
          if (gps) onGpsFound(entry, gps.lat, gps.lng);
          // gps === null means "no GPS data" (definitively), not a transient
          // failure — cache that too so we don't rescan the same file forever.
          markProcessed(entry.path);
          persistExif(entry.path, gps);
        } catch {
          // Transient failure: leave the path out of `processedRef` so the
          // next time this effect runs (e.g. after a sidecar refresh or
          // location change) we'll try again.
        }
      }
    }

    // `.finally` always runs — even when this batch was cancelled by a
    // dependency change — so the active-batch counter never gets stuck.
    void Promise.all(Array.from({ length: CONCURRENCY }, worker)).finally(() => {
      // Flush records collected since the last size-triggered flush (also runs
      // on cancel, so completed extractions aren't lost on a dep change).
      flushExif();
      activeBatchesRef.current = Math.max(0, activeBatchesRef.current - 1);
      if (activeBatchesRef.current === 0) setExtractingActive(false);
    });

    return () => {
      cancelled = true;
    };
    // exifRefreshKey is the re-entry hook for the "Refresh EXIF cache"
    // button (P3-4): bumping it re-runs this effect with an empty
    // processedRef so every file gets re-extracted.
  }, [
    candidates,
    sidecars,
    onGpsFound,
    exifRefreshKey,
    currentLocation?.path,
    readOnly,
    cacheVersion,
  ]);

  return { extractingActive, handleRefreshExifCache };
}
