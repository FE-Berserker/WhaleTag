/**
 * Object-URL cache for the lightbox's images: one read per path, a window
 * of live URLs, and a session tag that outlives neither the window nor an
 * open session.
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
 * A read checks the window WHEN IT LANDS, not when it starts: navigation
 * may have moved the window onto or away from its path while the bytes were
 * in flight. `reset` ends a session (close): a read started in that session
 * must never store into the next one.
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
  const inflightRef = useRef<Map<string, Promise<string | null>>>(new Map());
  // The paths the current window (index ± 1) wants to keep. A read checks
  // this WHEN IT LANDS, not when it starts.
  const preloadKeepRef = useRef<Set<string>>(new Set());
  // Bumped whenever the cache is emptied (close, unmount). A read started in
  // an earlier session must never store into the emptied map.
  const sessionRef = useRef(0);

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
  }, []);

  const load = useCallback((path: string): Promise<string | null> => {
    const cached = urlsByPathRef.current.get(path);
    if (cached) return Promise.resolve(cached);
    const running = inflightRef.current.get(path);
    if (running) return running;
    const session = sessionRef.current;
    // A holder, so the read can compare itself against the map from inside
    // its own `finally` (`const read = (… read …)()` is TS2454).
    const started: { read?: Promise<string | null> } = {};
    started.read = (async (): Promise<string | null> => {
      try {
        const blob = await loadBlobFor(path);
        const url = URL.createObjectURL(blob);
        const wanted =
          session === sessionRef.current &&
          preloadKeepRef.current.has(path) &&
          !urlsByPathRef.current.has(path);
        if (wanted) {
          urlsByPathRef.current.set(path, url);
          return url;
        }
        URL.revokeObjectURL(url);
        return null;
      } finally {
        // Identity, not just the key: the map was cleared on close, and a
        // reopen may already have started a fresh read for this path.
        if (inflightRef.current.get(path) === started.read) inflightRef.current.delete(path);
      }
    })();
    const read = started.read;
    inflightRef.current.set(path, read);
    return read;
  }, []);

  const reset = useCallback(() => {
    // A read still in flight belongs to the session that just ended: the
    // bump stops it from storing when it lands, and clearing the in-flight
    // map makes a reopen start a fresh read instead of joining it.
    sessionRef.current += 1;
    inflightRef.current.clear();
    for (const url of urlsByPathRef.current.values()) {
      URL.revokeObjectURL(url);
    }
    urlsByPathRef.current.clear();
  }, []);

  // Final cleanup on unmount (component truly going away, not just close).
  useEffect(() => {
    // Capture the map instance for the cleanup: reading `urlsByPathRef.current`
    // inside the teardown would observe whatever the ref points at later.
    const urls = urlsByPathRef.current;
    return () => {
      sessionRef.current += 1;
      for (const url of urls.values()) {
        URL.revokeObjectURL(url);
      }
      urls.clear();
    };
  }, []);

  const get = useCallback(
    (path: string) => urlsByPathRef.current.get(path),
    []
  );

  return useMemo(
    () => ({ get, keep, load, pruneOutside, reset }),
    [get, keep, load, pruneOutside, reset]
  );
}
