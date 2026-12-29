import path from 'path';
import { existsSync, promises as fsp } from 'fs';
import { META_DIR, INDEX_RECURSIVE_DIR } from '../shared/whale-meta';
import { atomicWriteJson } from './atomic-write';
import { metaPathIsReal } from './meta-dir';
import { foldPath } from './path-fold';
import { isReadOnlyPath } from './allowed-roots';
import type { DirEntry } from '../shared/ipc-types';

/** Cache only the scan. Sidecars are always loaded separately. */
const MAX_VIEW_DEPTH = 5;
const MAX_DIRTY_FOLDERS = 4096;

export type RecursiveScanner = (dirPath: string, depth: number) => Promise<DirEntry[]>;

interface RecursiveScanCache {
  entries: DirEntry[];
  folderMtime: number;
  dirPath: string;
  scannedAt: number;
}

interface ScanOptions {
  force?: boolean;
  showHiddenFiles?: boolean;
}

// Changes are stamped before broadcasting, even for directories currently
// off screen. Index 0 means a lost filename anywhere under this root. Bound
// memory during huge copies: on overflow invalidate all older scans once.
const changes = new Map<string, number[]>();
let invalidatedAllAt = 0;
let clock = 0;
function nextStamp(): number {
  clock = Math.max(clock + 1, Date.now());
  return clock;
}

function markChanged(dir: string, minimumDepth: number, stamp: number): void {
  const key = foldPath(path.resolve(dir));
  if (!changes.has(key) && changes.size >= MAX_DIRTY_FOLDERS) {
    changes.clear();
    invalidatedAllAt = stamp;
    return;
  }
  const depths = changes.get(key) ?? [];
  for (let d = minimumDepth; d <= MAX_VIEW_DEPTH; d++) depths[d] = stamp;
  changes.set(key, depths);
}

function changedAt(dir: string, depth: number): number {
  let key = foldPath(path.resolve(dir));
  let stamp = Math.max(invalidatedAllAt, changes.get(key)?.[depth] ?? 0);
  for (;;) {
    stamp = Math.max(stamp, changes.get(key)?.[0] ?? 0);
    const parent = path.dirname(key);
    if (parent === key) return stamp;
    key = parent;
  }
}

function markAncestors(parentDir: string, stamp: number): void {
  let dir = parentDir;
  // A change one level below the last visible directory may alter its mtime.
  for (let distance = 1; distance <= MAX_VIEW_DEPTH + 1; distance++) {
    markChanged(dir, Math.max(1, distance - 1), stamp);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
}

/** In-memory only: watcher paths must never direct filesystem writes. */
export function noteRecursiveChanges(root: string, paths: readonly string[]): void {
  const stamp = nextStamp();
  if (!paths.length || paths.includes('')) {
    markChanged(root, 0, stamp);
    return;
  }
  // A large copy often reports hundreds of files with the same parent.
  const parents = new Set(paths.map((rel) => path.dirname(path.join(root, rel))));
  for (const dir of parents) markAncestors(dir, stamp);
}

const inflight = new Map<string, { started: number; run: Promise<DirEntry[]> }>();

function normalizeDepth(depth: number): number {
  if (!Number.isFinite(depth)) return 3;
  return Math.min(MAX_VIEW_DEPTH, Math.max(1, Math.trunc(depth)));
}

export function loadRecursiveScan(
  dirPath: string,
  depth: number,
  scan: RecursiveScanner,
  options: ScanOptions = {}
): Promise<DirEntry[]> {
  const d = normalizeDepth(depth);
  const suffix = options.showHiddenFiles === false ? '-visible' : '';
  const target = path.join(dirPath, META_DIR, INDEX_RECURSIVE_DIR, `d${d}${suffix}.json`);
  const key = foldPath(path.resolve(target));
  const started = nextStamp();
  // A forced read must neither join the old scan nor let its delayed write
  // replace the newer cache, even when the forced read itself fails.
  if (options.force) markChanged(dirPath, d, started);
  const dirty = changedAt(dirPath, d);
  const existing = inflight.get(key);
  if (existing && existing.started >= dirty) return existing.run;

  const current = () => inflight.get(key)?.started === started && changedAt(dirPath, d) <= started;
  const run = (async () => {
    let folderMtime: number;
    try {
      folderMtime = (await fsp.stat(dirPath)).mtimeMs;
    } catch {
      return scan(dirPath, d);
    }
    const ours = metaPathIsReal(dirPath, target);
    if (!options.force && ours && existsSync(target)) {
      try {
        const cached = JSON.parse(await fsp.readFile(target, 'utf8')) as RecursiveScanCache;
        if (
          cached.dirPath === dirPath && cached.folderMtime === folderMtime &&
          cached.scannedAt >= dirty && Array.isArray(cached.entries) && current()
        ) return cached.entries;
      } catch {
        // A missing or damaged derived cache is rebuilt from the directory.
      }
    }
    const entries = await scan(dirPath, d);
    if (!ours || !current() || isReadOnlyPath(dirPath)) return entries;
    try {
      await fsp.mkdir(path.dirname(target), { recursive: true });
      if (current() && metaPathIsReal(dirPath, target)) {
        await atomicWriteJson(target, {
          entries, folderMtime, dirPath, scannedAt: started,
        } satisfies RecursiveScanCache);
      }
    } catch (error) {
      console.warn('[recursive-cache] could not cache listing', target, error);
    }
    return entries;
  })().finally(() => {
    if (inflight.get(key)?.started === started) inflight.delete(key);
  });
  inflight.set(key, { started, run });
  return run;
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
  markAncestors(path.dirname(changedPath), nextStamp());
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
