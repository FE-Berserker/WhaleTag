import path from 'path';
import { promises as fsp, stat, type Dirent, type Stats } from 'fs';
import { DirEntry } from '../../shared/ipc-types';
import { entryFromName, expandTree, type DirectoryProgress, type TreeNames } from '../../shared/directory-stream';
import { compareNames } from '../../shared/name-collator';
import { MAX_DIRECTORY_CHANGES, MAX_RECURSIVE_ENTRIES } from '../../shared/recursive-limits';
import { compactTree, directorySelection, invalidateSelection, takeTree, visibleChild } from './directory-selection';
import { mapWithConcurrency } from '../concurrency';
import { foldPath } from '../path-fold';
import { decodeTextBuffer } from '../text-decode';

/**
 * Read-side file operations shared by every transport: the `fs:*` IPC
 * handlers (src/main/ipc/fs-read.ts), the MCP tools
 * (src/main/mcp/mcp-tools.ts) and the recursive-scan cache. Nothing here
 * knows about `ipcMain` or the renderer event.
 *
 * Unlike the write side (src/main/services/fs-write.ts) these functions do
 * NOT check the allowed roots themselves: listing a directory is a pure
 * read, so each transport applies its own confinement right before the call
 * (`assertWithinAllowedRoot` for desktop IPC and MCP). A transport that
 * forgets it reads outside the locations — see docs/13 §10.
 */

// Only for direct child names returned by readdir (never arbitrary input).
// Normalize the parent once, preserving drive-relative paths and UNC roots.
function childPrefix(dirPath: string): string {
  return path.join(dirPath, '_').slice(0, -1);
}

function fromDirent(prefix: string, child: Dirent): DirEntry {
  const entry = entryFromName(prefix, child.name);
  entry.isDirectory = child.isDirectory();
  entry.isFile = child.isFile();
  if (entry.isDirectory) entry.extension = '';
  return entry;
}

/** Keep broken links via lstat. Skip an entry that can no longer be read. */
async function fallbackEntry(entry: DirEntry): Promise<DirEntry | null> {
  try {
    const link = await fsp.lstat(entry.path);
    entry.isDirectory = link.isDirectory();
    entry.isFile = link.isFile();
    return entry;
  } catch {
    return null;
  }
}

function applyStat(entry: DirEntry, info: Stats): DirEntry {
  entry.isDirectory = info.isDirectory();
  entry.isFile = info.isFile();
  entry.size = entry.isFile ? info.size : 0;
  entry.modified = info.mtime.toISOString();
  if (entry.isDirectory) entry.extension = '';
  return entry;
}

async function buildEntry(prefix: string, name: string): Promise<DirEntry | null> {
  const entry = entryFromName(prefix, name);
  try {
    return applyStat(entry, await fsp.stat(entry.path));
  } catch {
    return fallbackEntry(entry);
  }
}

const STAT_CONCURRENCY = 16;

/** Worker-only optional bulk reader. A directory is represented by size -1.
 * Reject the whole batch on a missing name, an unsupported entry or a race
 * that changes a type. The ordinary stat/lstat reader is authoritative. */
export type ReadAttributes = (prefix: string, names: string[]) => Float64Array | null;

function batchEntries(prefix: string, children: Dirent[], read?: ReadAttributes): DirEntry[] | null {
  if (!read || children.length < 256 || !children.every((d) => d.isFile() || d.isDirectory())) return null;
  const pairs = read(prefix, children.map((d) => d.name));
  if (!pairs || pairs.length !== children.length * 2) return null;
  const entries: DirEntry[] = [];
  for (let i = 0; i < children.length; i++) {
    const size = pairs[2 * i];
    const modified = new Date(pairs[2 * i + 1]);
    if (!Number.isSafeInteger(size) || size < -1 || (size === -1) !== children[i].isDirectory() ||
        !Number.isFinite(modified.getTime())) return null;
    const entry = fromDirent(prefix, children[i]);
    entry.size = size === -1 ? 0 : size;
    entry.modified = modified.toISOString();
    entries.push(entry);
  }
  return entries;
}

// A large flat scan would otherwise allocate a Promise chain (and resume
// multiple microtasks) for every successful stat. Each lane holds one slot
// until its result, including a possible broken-link fallback, is complete.
function statChildren(prefix: string, children: Dirent[]): Promise<(DirEntry | null)[]> {
  if (children.length < 256) {
    return mapWithConcurrency(children, STAT_CONCURRENCY, (d) => buildEntry(prefix, d.name));
  }
  const results = new Array<DirEntry | null>(children.length);
  let next = 0;
  return new Promise((resolve, reject) => {
    let remaining = children.length;
    function schedule(): void {
      if (next >= children.length) return;
      const index = next++;
      const entry = entryFromName(prefix, children[index].name);
      const finish = (value: DirEntry | null) => {
        results[index] = value;
        if (--remaining === 0) resolve(results);
        else schedule();
      };
      try {
        stat(entry.path, (error, info) => {
          if (error || !Number.isFinite(info.mtime.getTime())) {
            void fallbackEntry(entry).then(finish).catch(reject);
          } else {
            finish(applyStat(entry, info));
          }
        });
      } catch (error) {
        reject(error);
      }
    }
    for (let i = 0; i < STAT_CONCURRENCY; i++) schedule();
  });
}

/** Resolves metadata for every direct child of `dirPath`. */
export async function listDirectory(dirPath: string): Promise<DirEntry[]> {
  const names = (await fsp.readdir(dirPath)).filter((n) => visibleChild(n));
  const prefix = childPrefix(dirPath);
  // Stat entries with bounded concurrency — a 10k-file directory would
  // otherwise fan out 10k simultaneous stat syscalls.
  const entries = await mapWithConcurrency(names, STAT_CONCURRENCY, (name) =>
    buildEntry(prefix, name)
  );
  const results = entries.filter((e): e is DirEntry => e !== null);

  // Folders first, then files, both alphabetical (case-insensitive).
  results.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) {
      return a.isDirectory ? -1 : 1;
    }
    return compareNames(a.name, b.name);
  });

  return results;
}

/** Tree rows only need identity, type and extension. Resolve links just as
 * the main list does, without stat-ing every ordinary file in a huge folder. */
export async function listDirectoryForTree(dirPath: string): Promise<DirEntry[]> {
  return expandTree(await treeSnapshot(dirPath));
}

export async function treeSnapshot(dirPath: string): Promise<TreeNames | DirEntry[]> {
  const shared = await takeTree(dirPath);
  if (shared) return shared;
  const children = await fsp.readdir(dirPath, { withFileTypes: true });
  const prefix = childPrefix(dirPath);
  if (children.length >= 512) {
    const snapshot = compactTree(prefix, children);
    if (snapshot) return snapshot;
  }
  const entries: DirEntry[] = [];
  const links: string[] = [];
  for (const child of children) {
    if (!visibleChild(child.name, true)) continue;
    if (child.isSymbolicLink()) {
      links.push(child.name);
      continue;
    }
    entries.push(fromDirent(prefix, child));
  }
  for (const link of await mapWithConcurrency(links, STAT_CONCURRENCY, (name) => buildEntry(prefix, name))) {
    if (link) entries.push(link);
  }
  // The tree reducer sorts once, after the complete listing arrives.
  return entries;
}

/** Reconcile against the spelling actually on disk, including case-only
 * renames. Never join a watcher or IPC-supplied string to a filesystem path. */
export async function listDirectoryChanges(
  dirPath: string, names: string[], showHiddenFiles: boolean
): Promise<{ entries: DirEntry[]; total: number }> {
  if (!Array.isArray(names) || !names.length || names.length > MAX_DIRECTORY_CHANGES ||
    names.some((n) => typeof n !== 'string' || !n || n === '.' || n === '..' ||
      n.includes('\0') || /[\\/]/.test(n))) {
    throw new Error('Invalid directory change names');
  }
  const wanted = new Set(names.map((name) => foldPath(name)));
  invalidateSelection(dirPath);
  const children = (await fsp.readdir(dirPath, { withFileTypes: true }))
    .filter((d) => visibleChild(d.name, showHiddenFiles));
  const changed = children.filter((d) => wanted.has(foldPath(d.name)));
  const entries = await statChildren(childPrefix(dirPath), changed);
  return { entries: entries.filter((e): e is DirEntry => !!e), total: children.length };
}

/**
 * `listDirectory` for callers that only show the first `limit` entries: it
 * stats those and nothing else, so a directory holding 100k files costs one
 * `readdir` plus `limit` stats instead of 100k stats.
 *
 * `total` is the directory's real entry count (hidden noise excluded), so a
 * caller can report "the directory may hold more" without having listed it.
 *
 * The two sorts are not redundant: names are pre-ordered by the cheap Dirent
 * type to choose *which* entries survive the limit, then re-sorted by the
 * authoritative `stat` result (a symlink to a directory reports
 * `isDirectory() === false` from `readdir`).
 */
export async function listDirectoryLimited(
  dirPath: string,
  rawLimit: number,
  // Desktop filters before spending the budget. Omitted for the MCP listing.
  showHiddenFiles?: boolean,
  progress?: (message: DirectoryProgress) => void,
  readAttributes?: ReadAttributes
): Promise<{ entries: DirEntry[]; total: number; streamed?: boolean }> {
  // `limit` arrives over IPC from the renderer (or from an MCP caller), so
  // it is untrusted: a NaN / negative / fractional value would make `slice`
  // return nothing or an odd count and silently hide the whole directory.
  if (!Number.isFinite(rawLimit)) {
    throw new Error(`listDirectoryLimited: invalid limit ${String(rawLimit)}`);
  }
  const limit = Math.max(1, Math.floor(rawLimit));
  const { selected, total } = await directorySelection(dirPath, limit, showHiddenFiles, !!progress);
  const prefix = childPrefix(dirPath);
  // Publish all names so the scrollbar and select-all already cover the
  // directory. Read the first screens once, then spend the same bounded
  // stat budget on the rest. Links need real types before we can order them.
  let built: (DirEntry | null)[];
  let streamed = false;
  if (progress && selected.length >= 512 && selected.every((d) => d.isFile() || d.isDirectory())) {
    built = await statChildren(prefix, selected.slice(0, 96));
    const head = built.filter((e): e is DirEntry => !!e);
    const tail = selected.slice(built.length);
    streamed = head.length === built.length &&
      head.every((e, i) => e.isDirectory === selected[i].isDirectory() && e.isFile === selected[i].isFile());
    if (streamed) {
      const firstFile = tail.findIndex((d) => d.isFile());
      progress({ head, prefix, names: tail.map((d) => d.name),
        directoryCount: firstFile < 0 ? tail.length : firstFile });
    }
    // Try one bulk lookup for the remaining positions. The portable path
    // keeps the original concurrency. Both use the same bounded messages.
    const batchSize = 2048;
    const attributes = batchEntries(prefix, tail, readAttributes);
    const tailOffset = built.length;
    for (let offset = tailOffset; offset < selected.length; offset += batchSize) {
      const start = offset - tailOffset;
      const batch = attributes
        ? attributes.slice(start, start + batchSize)
        : await statChildren(prefix, selected.slice(offset, offset + batchSize));
      built.push(...batch);
      if (!streamed) continue;
      const sizes: number[] = [];
      const modified: string[] = [];
      for (const [i, item] of batch.entries()) {
        const expected = selected[offset + i];
        if (!item || item.isFile !== expected.isFile() || item.isDirectory !== expected.isDirectory()) {
          streamed = false;
          break;
        }
        sizes.push(item.size);
        modified.push(item.modified);
      }
      if (streamed) progress({ offset, sizes, modified });
    }
  } else {
    built = batchEntries(prefix, selected, readAttributes) ?? await statChildren(prefix, selected);
  }
  if (progress && selected.length >= 512 && !streamed) invalidateSelection(dirPath);
  const entries = built.filter((e): e is DirEntry => e !== null);
  if (built.some((e, i) => e && e.isDirectory !== selected[i].isDirectory())) {
    entries.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return compareNames(a.name, b.name);
    });
  }

  return streamed ? { entries, total, streamed } : { entries, total };
}

/**
 * `MAX_RECURSIVE_ENTRIES` (src/shared/recursive-limits.ts) is the default
 * `cap` of `listDirectoryRecursive`. It lives in `shared` so the renderer can
 * read the same number when it decides whether to show the
 * `recursiveEntriesTruncated` banner. Plan §H.24 R7: the cap is enforced on
 * the main side so a pathological tree (e.g. a 5-deep `node_modules`) can
 * never push a 100k-entry IPC payload that freezes the renderer.
 */

/**
 * Recursively lists entries under `dirPath` up to `remainingDepth` levels deep.
 * The metadata folder `.whale` is excluded. Returns a flat list of DirEntry
 * objects with absolute paths, suitable for building a visualization tree.
 */
export async function listDirectoryRecursive(
  dirPath: string,
  remainingDepth: number,
  cap = MAX_RECURSIVE_ENTRIES,
  showHiddenFiles = true
): Promise<DirEntry[]> {
  // One budget, in display order: direct entries first, then each subtree.
  // Only one 16-wide stat pool is active, including at depth 5.
  const all: DirEntry[] = [];
  async function visit(dir: string, depth: number): Promise<void> {
    if (all.length >= cap) return;
    const { entries } = await listDirectoryLimited(dir, cap - all.length, showHiddenFiles);
    all.push(...entries);
    if (depth <= 1) return;
    for (const entry of entries) {
      if (all.length >= cap) break;
      if (entry.isDirectory) await visit(entry.path, depth - 1);
    }
  }
  await visit(dirPath, remainingDepth);
  return all;
}

/**
 * Reads a text file and returns it as UTF-8, auto-detecting non-UTF-8 encodings.
 * Shares `decodeTextBuffer` with the full-text indexer so a document is decoded
 * the same way for display and for search (`src/main/text-decode.ts`).
 */
export async function readTextFile(filePath: string): Promise<string> {
  return decodeTextBuffer(await fsp.readFile(filePath));
}
