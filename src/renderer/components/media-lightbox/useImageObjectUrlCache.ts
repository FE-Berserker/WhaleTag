/**
 * Object-URL cache for the lightbox's images: one read per path, a window
 * of live URLs, and a cancellable read for each missing path.
 *
 *   * P1-3 (preload adjacent): the caller declares the window (current ± 1)
 *     with `keep` and asks `load` for each slot it wants.
 *   * P1-4 (immediate reclaim): `pruneOutside` revokes every URL outside the
 *     window, so walking a 100-image album does not accumulate 100 blobs —
 *     steady state is ~3 (the visible image plus its neighbours).
 *   * P3-19 (one read per path): `load` keeps at most one read in flight per
 *     path. Before, a cache miss on the current image read the file twice
 *     (loader + preloader) and a neighbour preload still in flight when the
 *     user navigated into its slot was thrown away and read again.
 *
 * Moving the window cancels reads for paths outside it. Check again at
 * completion in case the response won the race with cancellation.
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';

import { loadBlobFor } from './media-source';

// Function properties, not method signatures: the lightbox destructures
// them off the object, which `@typescript-eslint/unbound-method` only allows
// for properties.
export interface ImageObjectUrlCache {
  /** The object URL cached for `path` right now, if any. */
  get: (path: string) => string | undefined;
  /** Declare the paths the current window (index ± 1) wants to keep. */
  keep: (paths: Set<string>) => void;
  /**
   * `path` → object URL already in the cache, or the one read in flight for
   * it, starting that read if there is none. Resolves `null` when the result
   * was no longer wanted by the time it landed (the window moved off the
   * path, or the lightbox closed meanwhile) — the object URL is revoked then
   * and never cached. Rejects with the read error when the fetch failed.
   */
  load: (path: string) => Promise<string | null>;
  /** Revoke and drop every cached URL that is not in `keepPaths`. */
  pruneOutside: (keepPaths: Set<string>) => void;
  /**
   * End the open session: revoke every cached URL and make reads still in
   * flight for it land as "no longer wanted". A reopen starts fresh reads.
   */
  reset: () => void;
}

export function useImageObjectUrlCache(): ImageObjectUrlCache {
  // P1-3/P1-4: path → blob URL LRU.
  const urlsByPathRef = useRef<Map<string, string>>(new Map());
  // P3-19: path → the read in flight for it, resolving to the object URL it
  // stored (null when the result was no longer wanted — see `load`).
  const inflightRef = useRef(new Map<string, {
    controller: AbortController;
    read: Promise<string | null>;
  }>());
  // The paths the current window (index ± 1) wants to keep. A read checks
  // this WHEN IT LANDS, not when it starts.
  const preloadKeepRef = useRef<Set<string>>(new Set());

  const pruneOutside = useCallback((keepPaths: Set<string>) => {
    const urls = urlsByPathRef.current;
    for (const [path, url] of urls) {
      if (!keepPaths.has(path)) {
        URL.revokeObjectURL(url);
        urls.delete(path);
      }
    }
  }, []);

  const keep = useCallback((paths: Set<string>) => {
    preloadKeepRef.current = paths;
    for (const [path, request] of inflightRef.current) {
      if (paths.has(path)) continue;
      // Detach first. Immediately returning to this path needs a fresh read.
      inflightRef.current.delete(path);
      request.controller.abort();
    }
  }, []);

  const load = useCallback((path: string): Promise<string | null> => {
    const cached = urlsByPathRef.current.get(path);
    if (cached) return Promise.resolve(cached);
    const running = inflightRef.current.get(path);
    if (running) return running.read;
    const controller = new AbortController();
    const read = (async (): Promise<string | null> => {
      try {
        const blob = await loadBlobFor(path, controller.signal);
        const url = URL.createObjectURL(blob);
        const wanted =
          !controller.signal.aborted &&
          preloadKeepRef.current.has(path) &&
          !urlsByPathRef.current.has(path);
        if (wanted) {
          urlsByPathRef.current.set(path, url);
          return url;
        }
        URL.revokeObjectURL(url);
        return null;
      } catch (error) {
        if (controller.signal.aborted) return null;
        throw error;
      } finally {
        // Identity, not just the key: the map was cleared on close, and a
        // reopen may already have started a fresh read for this path.
        if (inflightRef.current.get(path)?.controller === controller) inflightRef.current.delete(path);
      }
    })();
    inflightRef.current.set(path, { controller, read });
    return read;
  }, []);

  const reset = useCallback(() => {
    const empty = new Set<string>();
    keep(empty);
    pruneOutside(empty);
  }, [keep, pruneOutside]);

  // Final cleanup on unmount (component truly going away, not just close).
  useEffect(() => reset, [reset]);

  const get = useCallback(
    (path: string) => urlsByPathRef.current.get(path),
    []
  );

  return useMemo(
    () => ({ get, keep, load, pruneOutside, reset }),
    [get, keep, load, pruneOutside, reset]
  );
}
