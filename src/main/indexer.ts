import path from 'path';
import { promises as fsp, type Stats } from 'fs';
import { mergeTags } from '../shared/tags';
import type { IndexEntry } from '../shared/ipc-types';
import { readSidecars } from './sidecar';
import { mapWithConcurrency } from './concurrency';
import { isSameOrDescendantPath } from './path-fold';

/**
 * Walks a location root into a flat list of IndexEntry (relative paths,
 * portable). The list is ingested into the SQLite index by `index-db.ts` —
 * this module no longer reads or writes wsi.json (plan §6.6 P2 moved the index
 * to SQLite). Tags are always re-read from sidecars on every walk: tagging
 * doesn't change mtime, so a mtime cache on tags would hide newly-applied tags.
 *
 * Besides the full walk there is a targeted one: {@link buildTouchReport}
 * re-checks only the paths a directory-watcher burst touched, so a one-file
 * edit no longer costs a walk of the whole location.
 */

/** Directories never indexed (our metadata dir + common heavy build artifacts). */
const IGNORE_DIRS = new Set(['.whale', 'node_modules', '.git']);

/** Relative path with forward slashes (stored portably in the index). */
function toRel(rootPath: string, fullPath: string): string {
  return path.relative(rootPath, fullPath).split(path.sep).join('/');
}

function extOf(name: string): string {
  return name.includes('.')
    ? name.slice(name.lastIndexOf('.') + 1).toLowerCase()
    : '';
}

function makeEntry(
  rootPath: string,
  fullPath: string,
  name: string,
  isDir: boolean,
  mtime: number,
  size: number,
  tags: string[],
  tagsUnreadable = false
): IndexEntry {
  return {
    name,
    path: toRel(rootPath, fullPath),
    isDir,
    size: isDir ? 0 : size,
    mtime,
    ext: isDir ? '' : extOf(name),
    tags,
    ...(tagsUnreadable ? { tagsUnreadable: true } : {}),
  };
}

/** Result of a walk: the entries plus whether every path could be read. */
export interface WalkReport {
  entries: IndexEntry[];
  /**
   * False when at least one directory/file failed with an error other than
   * ENOENT (EPERM/EACCES/EBUSY…). The tree may still be there, so the
   * ingester must not treat missing entries as deletions.
   */
  complete: boolean;
  /** Paths that could not be read/walked (for the warning log). */
  unreadable: string[];
}

/**
 * Result of re-checking the paths one change burst touched — the targeted
 * counterpart of {@link WalkReport}, consumed by `index-db.ingestTouchedPaths`.
 */
export interface TouchReport {
  /** Fresh entries for the touched files and for every touched directory that
   *  could be listed (the directory itself included). */
  entries: IndexEntry[];
  /** Root-relative paths of the directories that were listed: every row at or
   *  under them is replaced by `entries`. */
  replaced: string[];
  /** Root-relative paths that no longer exist (or are never indexed): every
   *  row at or under them is stale. */
  removed: string[];
  /** Absolute paths that could not be read (EPERM/EACCES…). Rows under them
   *  are left exactly as stored, as with an incomplete full walk. */
  unreadable: string[];
}

/** True for "it really is gone" — any other error may be transient. */
function isVanished(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

/** What one directory listing filled for a walk in progress. */
interface WalkContext {
  rootPath: string;
  entries: IndexEntry[];
  unreadable: string[];
  onProgress?: (scanned: number) => void;
}

/**
 * Lists `dir` into `ctx` and recurses into its subdirectories.
 *
 * `vanished`: `dir` itself was gone by the time it was listed — whatever is
 * stored for it is stale. `unreadable`: any other failure on `dir`, or an
 * ENOENT on the location root (a root that is temporarily unreachable must
 * not read as "everything deleted"; its rows are kept instead). Failures
 * deeper in the tree are recorded in `ctx.unreadable` and the walk goes on.
 */
async function walkDir(ctx: WalkContext, dir: string, isRoot: boolean): Promise<'walked' | 'vanished' | 'unreadable'> {
  let names: string[];
  try {
    names = await fsp.readdir(dir);
  } catch (error) {
    if (isRoot || !isVanished(error)) {
      ctx.unreadable.push(dir);
      return 'unreadable';
    }
    return 'vanished';
  }
  // Stat with bounded concurrency, then split files / dirs so the directory's
  // sidecars can be read once (wsd.json is a single aggregated file).
  const stats = await mapWithConcurrency(names, 16, async (name) => {
    const full = path.join(dir, name);
    try {
      const link = await fsp.lstat(full);
      if (link.isSymbolicLink()) {
        // Follow symlinked files (cheap, cannot recurse) but never a
        // symlinked directory: a Windows junction can point back up the
        // tree, turning this walk into unbounded recursion (ENAMETOOLONG)
        // and latching `complete:false`, which disables the delete pass for
        // the whole root. dir-watcher already refuses the same descent.
        const target = await fsp.stat(full);
        if (target.isDirectory()) return null;
        return { name, full, stat: target };
      }
      return { name, full, stat: link };
    } catch (error) {
      if (!isVanished(error)) ctx.unreadable.push(full);
      return null;
    }
  });
  const dirs: { name: string; full: string; stat: Stats }[] = [];
  const files: { name: string; full: string; stat: Stats }[] = [];
  for (const s of stats) {
    if (!s) continue;
    if (s.stat.isDirectory()) {
      if (!IGNORE_DIRS.has(s.name)) dirs.push(s);
    } else if (s.stat.isFile()) {
      files.push(s);
    }
  }

  for (const { name, full, stat } of dirs) {
    ctx.entries.push(
      makeEntry(ctx.rootPath, full, name, true, stat.mtime.getTime(), 0, [])
    );
  }

  if (files.length) {
    let sidecars: Awaited<ReturnType<typeof readSidecars>> = {};
    let tagsUnreadable = false;
    try {
      sidecars = await readSidecars(dir, files.map((f) => f.name));
    } catch (error) {
      // A corrupt/unreadable wsd.json must not abort the whole location scan.
      // Keep the error visible and index this directory without stored tags;
      // write APIs still reject so the damaged metadata is never overwritten.
      // `tagsUnreadable` tells the ingester to keep the tags already stored
      // for these rows — a transient read failure must not erase the tag
      // index (the sidecar itself is still intact on disk).
      tagsUnreadable = true;
      console.warn('[indexer] Sidecar read failed; indexing without stored tags:', dir, error);
    }
    for (const { name, full, stat } of files) {
      const tags = mergeTags(name, sidecars[name]?.tags ?? []);
      ctx.entries.push(
        makeEntry(
          ctx.rootPath,
          full,
          name,
          false,
          stat.mtime.getTime(),
          stat.size,
          tags,
          tagsUnreadable
        )
      );
    }
  }

  // Recurse into subdirs with bounded concurrency (was a serial
  // `for ... await`), so a wide location (many top-level subdirs) doesn't
  // walk depth-first with zero parallelism. `entries.push` is synchronous,
  // so concurrent walks share it safely — JS async only interleaves at await
  // boundaries, never mid-statement. Insertion order becomes non-deterministic,
  // which is fine: the SQLite index is order-independent and queries re-sort.
  await mapWithConcurrency(dirs, 8, ({ full }) => walkDir(ctx, full, false));

  // docs/04 §10 progress (scan phase): report after each directory; the
  // worker throttles the actual events.
  ctx.onProgress?.(ctx.entries.length);
  return 'walked';
}

/**
 * Recursively walks `rootPath`, returning the entries plus a completeness flag.
 * `complete: false` makes `index-db.ingestFiles` keep the stored rows for
 * paths it did not see, instead of deleting a subtree that was merely
 * unreadable (e.g. a transient EACCES on a network share).
 */
export async function buildIndexReport(
  rootPath: string,
  onProgress?: (scanned: number) => void
): Promise<WalkReport> {
  const ctx: WalkContext = { rootPath, entries: [], unreadable: [], onProgress };
  await walkDir(ctx, rootPath, true);
  return {
    entries: ctx.entries,
    complete: ctx.unreadable.length === 0,
    unreadable: ctx.unreadable,
  };
}

/** Recursively walks `rootPath`, returning a flat list of IndexEntry. */
export async function buildIndex(
  rootPath: string,
  onProgress?: (scanned: number) => void
): Promise<IndexEntry[]> {
  return (await buildIndexReport(rootPath, onProgress)).entries;
}

/**
 * True when a folder between the root and `rel` (its last component excluded)
 * is a symbolic link or junction. A targeted walk lists a directory
 * recursively and lstats only the final component, so `link/sub` — with `link`
 * pointing to a tree outside the location — would otherwise index that whole
 * outside subtree. The full walk never descends into a linked folder, so the
 * targeted one stops at it too.
 *
 * A component that no longer exists ends the check: nothing below it can exist
 * either, and the caller still needs the "removed" answer for that path.
 * `checked` memoizes one call's ancestors (a watcher burst shares directories).
 */
async function passesThroughLink(
  root: string,
  rel: string,
  checked: Map<string, boolean>
): Promise<boolean> {
  const parts = rel.split('/');
  let current = root;
  for (const part of parts.slice(0, -1)) {
    current = path.join(current, part);
    let isLink = checked.get(current);
    if (isLink === undefined) {
      try {
        isLink = (await fsp.lstat(current)).isSymbolicLink();
      } catch {
        return false;
      }
      checked.set(current, isLink);
    }
    if (isLink) return true;
  }
  return false;
}

/**
 * Re-checks only `relPaths` — root-relative, forward-slash paths, exactly what
 * the directory watcher flushes — instead of walking the whole location again.
 *
 * A path that is gone lands in `removed`; a directory is listed like the full
 * walk does (its whole subtree) and lands in `replaced`; a file yields one
 * entry. Links are treated as in the full walk: a linked file is indexed
 * through its target, a linked directory is never followed (so its stored
 * rows go, exactly as they would after a full walk), and neither is any path
 * that sits under a linked folder (reported as unreadable). Paths under an
 * ignored directory (`.whale`, `node_modules`, `.git`) and outside the root
 * are not touched; the latter are reported as unreadable so nothing is
 * dropped silently.
 */
export async function buildTouchReport(
  rootPath: string,
  relPaths: readonly string[]
): Promise<TouchReport> {
  const report: TouchReport = { entries: [], replaced: [], removed: [], unreadable: [] };
  const ctx: WalkContext = { rootPath, entries: report.entries, unreadable: report.unreadable };
  const root = path.resolve(rootPath);
  const linkChecked = new Map<string, boolean>();
  const pendingFiles: { entry: IndexEntry; full: string; name: string }[] = [];

  for (const spelled of relPaths) {
    const full = path.resolve(root, spelled);
    if (!isSameOrDescendantPath(root, full) || full === root) {
      report.unreadable.push(full);
      continue;
    }
    const rel = toRel(root, full);
    if (rel.split('/').some((segment) => IGNORE_DIRS.has(segment))) continue;
    // Never through a linked folder: it may lead out of the location.
    if (await passesThroughLink(root, rel, linkChecked)) {
      report.unreadable.push(full);
      continue;
    }

    let stat: Stats;
    try {
      const link = await fsp.lstat(full);
      if (link.isSymbolicLink()) {
        const target = await fsp.stat(full);
        if (target.isDirectory()) {
          report.removed.push(rel);
          continue;
        }
        stat = target;
      } else {
        stat = link;
      }
    } catch (error) {
      if (isVanished(error)) report.removed.push(rel);
      else report.unreadable.push(full);
      continue;
    }

    if (stat.isDirectory()) {
      const outcome = await walkDir(ctx, full, false);
      if (outcome === 'walked') {
        // The directory's own row too: a full walk gets it from the parent's
        // listing, and `replaced` drops the stored one with its subtree.
        ctx.entries.push(
          makeEntry(rootPath, full, path.basename(full), true, stat.mtime.getTime(), 0, [])
        );
        report.replaced.push(rel);
      } else if (outcome === 'vanished') report.removed.push(rel);
    } else if (stat.isFile()) {
      const name = path.basename(full);
      const entry = makeEntry(
        rootPath,
        full,
        name,
        false,
        stat.mtime.getTime(),
        stat.size,
        []
      );
      report.entries.push(entry);
      pendingFiles.push({ entry, full, name });
    } else {
      // Sockets, FIFOs… are never indexed; a row stored for that path is stale.
      report.removed.push(rel);
    }
  }

  // A watcher burst often contains many files from one directory. Read that
  // directory's aggregate sidecar once, then apply it to each pending entry in
  // its original position (walked directories keep their existing behaviour).
  const filesByDir = new Map<string, typeof pendingFiles>();
  for (const pending of pendingFiles) {
    const dir = path.dirname(pending.full);
    const siblings = filesByDir.get(dir);
    if (siblings) siblings.push(pending);
    else filesByDir.set(dir, [pending]);
  }
  for (const [dir, files] of filesByDir) {
    try {
      const sidecars = await readSidecars(dir, files.map((file) => file.name));
      for (const file of files) {
        file.entry.tags = mergeTags(file.name, sidecars[file.name]?.tags ?? []);
      }
    } catch (error) {
      // Same degradation as a full walk: keep every stored tag on this batch.
      console.warn('[indexer] Sidecar read failed; indexing without stored tags:', dir, error);
      for (const file of files) file.entry.tagsUnreadable = true;
    }
  }
  return report;
}
