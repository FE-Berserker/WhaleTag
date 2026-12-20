import path from 'path';
import { promises as fsp } from 'fs';
import { DirEntry } from '../../shared/ipc-types';
import { compareNames } from '../../shared/name-collator';
import { MAX_RECURSIVE_ENTRIES } from '../../shared/recursive-limits';
import { mapWithConcurrency } from '../concurrency';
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
 * forgets it reads outside the locations — see docs/13 §10, §13.
 */

/** Names of entries that are never useful to show in a file browser. */
const HIDDEN = new Set(['.DS_Store', 'Thumbs.db', 'ehthumbs.db']);

function entryFromName(dirPath: string, name: string): DirEntry {
  const fullPath = path.join(dirPath, name);
  return {
    name,
    path: fullPath,
    isDirectory: false,
    isFile: true,
    size: 0,
    modified: '',
    extension: name.includes('.')
      ? name.slice(name.lastIndexOf('.') + 1).toLowerCase()
      : '',
  };
}

/**
 * Stats one directory entry (falling back to lstat for broken symlinks).
 * Returns null when the entry can't be read at all, so the caller can skip it.
 */
async function buildEntry(dirPath: string, name: string): Promise<DirEntry | null> {
  const entry = entryFromName(dirPath, name);
  try {
    const stat = await fsp.stat(entry.path);
    entry.isDirectory = stat.isDirectory();
    entry.isFile = stat.isFile();
    entry.size = stat.isFile() ? stat.size : 0;
    entry.modified = stat.mtime.toISOString();
    if (entry.isDirectory) entry.extension = '';
  } catch {
    // Broken symlink / unreadable entry: fall back to lstat, skip if still bad.
    try {
      const lstat = await fsp.lstat(entry.path);
      entry.isDirectory = lstat.isDirectory();
      entry.isFile = lstat.isFile();
    } catch {
      return null;
    }
  }
  return entry;
}

/** Resolves metadata for every direct child of `dirPath`. */
export async function listDirectory(dirPath: string): Promise<DirEntry[]> {
  const names = (await fsp.readdir(dirPath)).filter((n) => !HIDDEN.has(n));
  // Stat entries with bounded concurrency — a 10k-file directory would
  // otherwise fan out 10k simultaneous stat syscalls.
  const entries = await mapWithConcurrency(names, 16, (name) =>
    buildEntry(dirPath, name)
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
  rawLimit: number
): Promise<{ entries: DirEntry[]; total: number }> {
  // `limit` arrives over IPC from the renderer (or from an MCP caller), so
  // it is untrusted: a NaN / negative / fractional value would make `slice`
  // return nothing or an odd count and silently hide the whole directory.
  if (!Number.isFinite(rawLimit)) {
    throw new Error(`listDirectoryLimited: invalid limit ${String(rawLimit)}`);
  }
  const limit = Math.max(1, Math.floor(rawLimit));
  const dirents = (await fsp.readdir(dirPath, { withFileTypes: true })).filter(
    (d) => !HIDDEN.has(d.name)
  );
  const total = dirents.length;
  dirents.sort((a, b) => {
    const aDir = a.isDirectory();
    const bDir = b.isDirectory();
    if (aDir !== bDir) return aDir ? -1 : 1;
    return compareNames(a.name, b.name);
  });

  const selected = dirents.slice(0, limit).map((d) => d.name);
  const built = await mapWithConcurrency(selected, 16, (name) =>
    buildEntry(dirPath, name)
  );
  const entries = built.filter((e): e is DirEntry => e !== null);
  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) {
      return a.isDirectory ? -1 : 1;
    }
    return compareNames(a.name, b.name);
  });

  return { entries, total };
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
  // Remaining entry budget for this subtree; the top-level caller uses the
  // full cap and each recursion spends what it collected so a runaway branch
  // is bounded by the original limit, not by per-call limits.
  cap = MAX_RECURSIVE_ENTRIES
): Promise<DirEntry[]> {
  const direct = (await listDirectory(dirPath)).filter(
    (e) => e.name !== '.whale'
  );
  if (direct.length >= cap) return direct.slice(0, cap);
  const all: DirEntry[] = [...direct];
  if (remainingDepth <= 1) return all;

  const dirs = direct.filter((e) => e.isDirectory);
  const nested = await mapWithConcurrency(dirs, 16, (d) =>
    listDirectoryRecursive(d.path, remainingDepth - 1, cap - all.length)
  );
  for (const children of nested) {
    all.push(...children);
    if (all.length >= cap) return all.slice(0, cap);
  }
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
