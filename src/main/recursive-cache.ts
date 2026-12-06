import path from 'path';
import { existsSync, promises as fsp } from 'fs';
import { META_DIR, INDEX_RECURSIVE_DIR } from '../shared/whale-meta';
import { atomicWriteJson } from './atomic-write';
import { metaPathIsReal } from './meta-dir';
import type { DirEntry } from '../shared/ipc-types';

/**
 * Recursive directory-listing cache for `viewDepth > 1`.
 *
 * `listDirectoryRecursive` stat-walks a whole subtree (up to 10000 entries) —
 * 200–500ms on a deep `node_modules`-style tree. This cache stores the flat
 * `DirEntry[]` result per (folder, depth) at
 * `<dir>/.whale/index-recursive/d<depth>.json`, so repeat visits, depth tweaks,
 * and perspective switches (FolderViz hits the same IPC) are instant.
 *
 * Shape mirrors `office-cache.ts` / `transcode-cache.ts`: path helper +
 * module-level `inflight` dedup + atomic write. The producer (the stat-walk) is
 * dependency-injected because `listDirectoryRecursive` lives in `ipc.ts` and
 * pulls in too much to import here; injecting it also makes the cache testable
 * without touching the real filesystem walker.
 *
 * Invalidation is hybrid (the per-folder twist the per-file caches don't have):
 *  1. **Read-time guard**: a hit requires the stored `dirPath` AND `folderMtime`
 *     to match the live folder. The path check is load-bearing for folder
 *     MOVE/COPY — the cache file follows the folder (it's inside `.whale/`), so
 *     without the path check a moved folder would serve entries whose absolute
 *     `path` fields still point at the old location. The mtime check catches
 *     direct-child add/remove/rename (WhaleTag-mediated or external Explorer).
 *  2. **`invalidateRecursiveScan`** (called from the fs-op handlers in ipc.ts):
 *     clears every ancestor's `index-recursive/` within MAX_VIEW_DEPTH levels,
 *     so a WhaleTag-mediated edit deep in a subtree invalidates the ancestors
 *     whose scan included it. The changed folder's OWN cache is left to the
 *     read-time path/mtime guard (or, for a folder move, the path mismatch).
 *     Over-invalidation is safe (just a re-scan).
 * External deep changes (rare) go stale until the user navigates into the deep
 * folder (its own read-time guard) or refreshes — the same tradeoff the per-file
 * caches make. See docs/15 P1-3.
 */

/** Bounded by the renderer's viewDepth clamp [1, 5] (settings.ts clampViewDepth):
 *  an ancestor more than 5 levels above a change can't have a cached scan that
 *  included it (max depth is 5). */
const MAX_VIEW_DEPTH = 5;

/** The uncached recursive stat-walk (injected — implemented in ipc.ts). */
export type RecursiveScanner = (
  dirPath: string,
  depth: number
) => Promise<DirEntry[]>;

interface RecursiveScanCache {
  entries: DirEntry[];
  /** mtimeMs of the key folder when the cache was built (read-time guard). */
  folderMtime: number;
  /** Absolute path of the key folder when built — catches a moved cache file
   *  whose entries still carry the old location's absolute paths. */
  dirPath: string;
}

/** `<dir>/.whale/index-recursive/d<depth>.json`. */
function recursiveCachePath(dirPath: string, depth: number): string {
  return path.join(dirPath, META_DIR, INDEX_RECURSIVE_DIR, `d${depth}.json`);
}

// Concurrent calls for the SAME (folder, depth) share one in-flight scan — a
// depth-slider drag or a perspective switch can race for the same key. Mirrors
// office-cache.ts's `inflight`.
const inflight = new Map<string, Promise<DirEntry[]>>();

/**
 * Returns the recursive listing of `dirPath` (to `depth`) — from the cache when
 * fresh, otherwise scanned via `scan` and cached. `scan` is the uncached
 * `listDirectoryRecursive` (injected from ipc.ts). Returns `DirEntry[]` to match
 * the existing `fs:listDirectoryRecursive` IPC contract (the cache is transparent
 * to the renderer).
 */
function normalizeDepth(depth: number): number {
  // IPC input is untrusted at runtime despite the TypeScript signature. Keep
  // cache paths inside `.whale/` and the scanner workload within UI bounds.
  if (!Number.isFinite(depth)) return 3;
  return Math.min(MAX_VIEW_DEPTH, Math.max(1, Math.trunc(depth)));
}

export function loadRecursiveScan(
  dirPath: string,
  depth: number,
  scan: RecursiveScanner
): Promise<DirEntry[]> {
  const normalizedDepth = normalizeDepth(depth);
  const key = `${dirPath}\u0000${normalizedDepth}`;
  const existing = inflight.get(key);
  if (existing) return existing;
  const run = doLoadRecursiveScan(dirPath, normalizedDepth, scan).finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, run);
  return run;
}

async function doLoadRecursiveScan(
  dirPath: string,
  depth: number,
  scan: RecursiveScanner
): Promise<DirEntry[]> {
  let srcMtime: number;
  try {
    srcMtime = (await fsp.stat(dirPath)).mtimeMs;
  } catch {
    // Folder gone/unreadable — bypass the cache and let the scanner throw the
    // real error (don't write a cache for a missing folder).
    return scan(dirPath, depth);
  }

  // Cache hit requires BOTH the path and the folder mtime to be unchanged.
  // Path check: catches a moved/copied folder whose cache followed it but whose
  // entries still carry the old absolute paths. Mtime check: catches direct-
  // child add/remove/rename. Deeper changes are caught by invalidateRecursiveScan.
  const target = recursiveCachePath(dirPath, depth);
  // The cache is derived data. One reached through a linked `.whale` (or a
  // linked `index-recursive`) is somebody else's file: it counts as absent —
  // neither read nor overwritten (meta-dir.ts).
  const cacheIsOurs = metaPathIsReal(dirPath, target);
  if (cacheIsOurs && existsSync(target)) {
    try {
      const cached = JSON.parse(
        await fsp.readFile(target, 'utf8')
      ) as RecursiveScanCache;
      if (cached.dirPath === dirPath && cached.folderMtime === srcMtime) {
        return cached.entries;
      }
    } catch {
      // corrupt/unreadable cache — fall through and regenerate
    }
  }

  const entries = await scan(dirPath, depth);
  if (!cacheIsOurs) return entries;
  try {
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await atomicWriteJson(target, {
      entries,
      folderMtime: srcMtime,
      dirPath,
    } satisfies RecursiveScanCache);
  } catch {
    // cache write is best-effort — the result is still returned to the caller
  }
  return entries;
}

/**
 * Clears `index-recursive/` for every ancestor folder of `changedPath` (within
 * MAX_VIEW_DEPTH levels). Called from the fs-op handlers (rename/move/copy/
 * delete/mkdir/importExternal) in ipc.ts — a WhaleTag-mediated change deep in a
 * subtree must invalidate the ancestors whose recursive scan included it.
 *
 * The changed folder's OWN cache is intentionally NOT cleared here: a content
 * change inside it is caught by the read-time mtime guard, and a folder MOVE is
 * caught by the read-time path guard. Over-invalidation (clearing a depth that
 * wouldn't have included the change) is safe — it just forces a re-scan.
 * Best-effort: never throws.
 */
export async function invalidateRecursiveScan(
  changedPath: string
): Promise<void> {
  let dir = path.dirname(changedPath);
  for (let i = 0; i < MAX_VIEW_DEPTH; i++) {
    const cacheDir = path.join(dir, META_DIR, INDEX_RECURSIVE_DIR);
    // Only through a real `.whale`: a recursive rm behind a link would delete
    // the `index-recursive` of whatever the link points at (meta-dir.ts).
    if (metaPathIsReal(dir, cacheDir)) {
      await fsp.rm(cacheDir, { recursive: true, force: true }).catch(() => undefined);
    }
    const parent = path.dirname(dir);
    if (parent === dir) break; // reached filesystem root
    dir = parent;
  }
}
