import path from 'path';
import { promises as fsp } from 'fs';
import { mergeTags } from '../shared/tags';
import type { IndexEntry } from '../shared/ipc-types';
import { readCollectionSidecars, readSidecars } from './sidecar';
import { identityFromStat, isSafeSidecarName } from './sidecar-identity';
import { mapWithConcurrency } from './concurrency';
import { foldPath, isSameOrDescendantPath } from './path-fold';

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

// Get the full NTFS file ID and metadata in one snapshot. Linked files
// are searchable but their targets never supply an identity for editing.
async function readEntry(
  rootPath: string,
  fullPath: string,
  name: string,
  collectionDevice?: bigint
): Promise<IndexEntry | null> {
  const link = await fsp.lstat(fullPath, { bigint: true });
  if (collectionDevice !== undefined && (link.dev !== collectionDevice || link.isSymbolicLink())) return null;
  const stat = link.isSymbolicLink() ? await fsp.stat(fullPath, { bigint: true }) : link;
  const isDir = stat.isDirectory();
  // A junction can point back up the tree. Never recurse into a link.
  if (isDir ? link.isSymbolicLink() : !stat.isFile()) return null;
  const identity = identityFromStat(link);
  // BigIntStats.mtime truncates. Keep the same millisecond rounding as
  // Stats.mtime and the collection's pre-commit check.
  const mtime = Math.round(Number(stat.mtimeMs) + Number(stat.mtimeNs % 1_000_000n) / 1_000_000);
  return {
    name,
    path: toRel(rootPath, fullPath),
    isDir,
    size: isDir ? 0 : Number(stat.size),
    mtime,
    ...(identity && { identity }),
    ext: isDir ? '' : extOf(name),
    tags: [],
  };
}

/** A folder's own tags live beside its siblings in the parent wsd.json.
 * Only files also have filename-embedded tags in the search index. */
async function fillEntryTags(dir: string, entries: IndexEntry[]): Promise<void> {
  if (!entries.length) return;
  let sidecars: Awaited<ReturnType<typeof readSidecars>> = {};
  try {
    sidecars = await readSidecars(dir, entries.map((entry) => entry.name));
  } catch (error) {
    // An unreadable aggregate keeps the prior index tags. An ownership
    // conflict instead omits just the disputed metadata in a successful read:
    // the resulting empty tags must replace any approval on the old name.
    console.warn('[indexer] Sidecar read failed; indexing without stored tags:', dir, error);
    for (const entry of entries) entry.tagsUnreadable = true;
  }
  for (const entry of entries) {
    const tags = sidecars[entry.name]?.tags ?? [];
    entry.tags = entry.isDir ? tags : mergeTags(entry.name, tags);
  }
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
  /** In a watcher burst, a touched path may also occur in a touched subtree. */
  pendingTags?: Map<string, IndexEntry[]>;
}

function queueTags(pending: Map<string, IndexEntry[]>, dir: string, entry: IndexEntry): void {
  const siblings = pending.get(dir);
  if (siblings) siblings.push(entry);
  else pending.set(dir, [entry]);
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
  // Stat with bounded concurrency, then read the parent sidecar once.
  const stats = await mapWithConcurrency(names, 16, async (name) => {
    const full = path.join(dir, name);
    try {
      return await readEntry(ctx.rootPath, full, name);
    } catch (error) {
      if (!isVanished(error)) ctx.unreadable.push(full);
      return null;
    }
  });
  const dirs: string[] = [];
  const entries: IndexEntry[] = [];
  for (const entry of stats) {
    if (!entry) continue;
    if (entry.isDir) {
      if (IGNORE_DIRS.has(entry.name)) continue;
      dirs.push(path.join(dir, entry.name));
    }
    ctx.entries.push(entry);
    if (ctx.pendingTags) queueTags(ctx.pendingTags, dir, entry);
    else entries.push(entry);
  }
  if (!ctx.pendingTags) await fillEntryTags(dir, entries);

  // Recurse into subdirs with bounded concurrency (was a serial
  // `for ... await`), so a wide location (many top-level subdirs) doesn't
  // walk depth-first with zero parallelism. `entries.push` is synchronous,
  // so concurrent walks share it safely — JS async only interleaves at await
  // boundaries, never mid-statement. Insertion order becomes non-deterministic,
  // which is fine: the SQLite index is order-independent and queries re-sort.
  await mapWithConcurrency(dirs, 8, (full) => walkDir(ctx, full, false));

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
      } catch (error) {
        return !isVanished(error);
      }
      checked.set(current, isLink);
    }
    if (isLink) return true;
  }
  return false;
}

/** One page of exact rows. Never feed this report to the watcher's subtree
 * purge: a directory result here says nothing about its descendants. */
export interface CollectionReport {
  entries: IndexEntry[];
  removed: string[];
  unreadable: string[];
  conflicts: string[];
}

/** Main has checked local/writable roots and sharing policy. Recheck paths
 * from the index before sampling them, without following links, descending
 * into a selected directory or performing a sidecar migration. */
export async function buildCollectionReport(
  rootPath: string,
  paths: readonly string[]
): Promise<CollectionReport> {
  const report: CollectionReport = { entries: [], removed: [], unreadable: [], conflicts: [] };
  if (!paths.length) return report;
  const root = path.resolve(rootPath);
  const location = await fsp.lstat(root, { bigint: true });
  if (!location.isDirectory() || foldPath(await fsp.realpath(root)) !== foldPath(root)) {
    throw new Error('Refused: redirected collection location');
  }
  const checked = new Map<string, boolean>();
  const groups = new Map<string, IndexEntry[]>();
  await mapWithConcurrency(paths, 8, async (rel) => {
    if (!rel.split('/').every((name) => isSafeSidecarName(name) && !IGNORE_DIRS.has(name)) ||
        await passesThroughLink(root, rel, checked)) {
      report.unreadable.push(rel);
      return;
    }
    const full = path.join(root, rel);
    try {
      const item = await readEntry(root, full, path.basename(full), location.dev);
      // lstat can still resolve an old spelling after a case-only rename.
      if (!item?.identity || toRel(root, await fsp.realpath(full)) !== rel) {
        report.unreadable.push(rel);
        return;
      }
      queueTags(groups, path.dirname(full), item);
    } catch (error) {
      if (isVanished(error)) report.removed.push(rel);
      else report.unreadable.push(rel);
    }
  });
  await mapWithConcurrency([...groups], 4, async ([dir, siblings]) => {
    try {
      const ids = new Map(siblings.map((item) => [item.name, item.identity!]));
      const { sidecars, blocked } = await readCollectionSidecars(dir, ids);
      for (const item of siblings) {
        if (blocked.has(item.name)) {
          report.conflicts.push(item.path);
          continue;
        }
        const tags = sidecars[item.name]?.tags ?? [];
        item.tags = item.isDir ? tags : mergeTags(item.name, tags);
        report.entries.push(item);
      }
    } catch (error) {
      console.warn('[indexer] Could not verify collection sidecars:', dir, error);
      report.unreadable.push(...siblings.map((item) => item.path));
    }
  });
  return report;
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
  const pendingTags = new Map<string, IndexEntry[]>();
  const ctx: WalkContext = { rootPath, entries: report.entries, unreadable: report.unreadable, pendingTags };
  const root = path.resolve(rootPath);
  const linkChecked = new Map<string, boolean>();
  // A case-only rename can make lstat succeed for both spellings. Ask for
  // actual directory names only on such a collision. A case-sensitive
  // volume can contain both entries, so folding alone never removes one.
  const spellings = new Map<string, string>();
  const collisions = new Set<string>();
  const listings = new Map<string, Set<string>>();
  for (const spelled of relPaths) {
    const key = foldPath(spelled);
    const prior = spellings.get(key);
    if (prior !== undefined && prior !== spelled) collisions.add(key);
    spellings.set(key, spelled);
  }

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

    let entry: IndexEntry | null;
    try {
      if (collisions.has(foldPath(spelled))) {
        const parent = path.dirname(full);
        let names = listings.get(parent);
        if (!names) {
          names = new Set(await fsp.readdir(parent));
          listings.set(parent, names);
        }
        if (!names.has(path.basename(full))) {
          report.removed.push(rel);
          continue;
        }
      }
      entry = await readEntry(rootPath, full, path.basename(full));
      if (!entry) {
        // Linked directories, sockets, FIFOs… never belong in the index.
        report.removed.push(rel);
        continue;
      }
    } catch (error) {
      if (isVanished(error)) report.removed.push(rel);
      else report.unreadable.push(full);
      continue;
    }

    if (entry.isDir) {
      const outcome = await walkDir(ctx, full, false);
      if (outcome !== 'walked') {
        if (outcome === 'vanished') report.removed.push(rel);
        continue;
      }
      report.replaced.push(rel);
    }
    // Include a touched directory's own row, which a full walk derives from
    // its parent's listing. Replacing the subtree drops that stored row too.
    report.entries.push(entry);
    queueTags(pendingTags, path.dirname(full), entry);
  }

  await mapWithConcurrency([...pendingTags], 8, ([dir, entries]) => fillEntryTags(dir, entries));
  return report;
}
