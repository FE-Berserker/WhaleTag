import type { DirEntry } from '../../shared/ipc-types';
import {
  CASE_INSENSITIVE_FS,
  isSameOrDescendant,
  joinPath,
  parentDir,
} from '-/services/path-util';

/**
 * Pure helpers behind the directory tree's "stay in sync" logic (docs/10):
 * which loaded folders a watcher flush must reload, and how cached paths move
 * when a folder is renamed. No React, no IO — unit-tested next to this file.
 */

/**
 * Normalizes separators + trailing slash so two spellings of a path compare
 * equal. Case is deliberately NOT folded here — see `foldDirKey`.
 */
export function normPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '');
}

/**
 * Comparison key for tree-cache lookups: separators unified and — only on
 * case-insensitive filesystems (Windows / macOS) — case folded.
 *
 * The tree cache is keyed by whatever spelling the cache was built with
 * (`path.join` output from the main process: backslashes on Windows), while
 * refresh requests arrive with other spellings: watcher events join a native
 * root with a forward-slash relative path (`C:\Data\a/x.txt`), and dialog or
 * navigation paths may differ in case. Comparing through this key is what
 * makes those resolve to the cached folder instead of silently missing.
 */
export function foldDirKey(
  p: string,
  caseInsensitive: boolean = CASE_INSENSITIVE_FS
): string {
  const slashed = normPath(p);
  return caseInsensitive ? slashed.toLowerCase() : slashed;
}

/**
 * The key under which `target` is cached, or `undefined` when it is not.
 * `loadedDirs` are the cache's own keys; the matching KEY is returned (not
 * the target spelling) so callers update the entry the tree renders from.
 */
export function findLoadedDirKey(
  loadedDirs: Iterable<string>,
  target: string,
  caseInsensitive: boolean = CASE_INSENSITIVE_FS
): string | undefined {
  const want = foldDirKey(target, caseInsensitive);
  for (const key of loadedDirs) {
    if (foldDirKey(key, caseInsensitive) === want) return key;
  }
  return undefined;
}

/** The sub-folder entry of `children` that is `target`, by folded path. */
export function findListedDir(
  children: readonly DirEntry[] | undefined,
  target: string,
  caseInsensitive: boolean = CASE_INSENSITIVE_FS
): DirEntry | undefined {
  if (!children) return undefined;
  const want = foldDirKey(target, caseInsensitive);
  return children.find(
    (k) => k.isDirectory && foldDirKey(k.path, caseInsensitive) === want
  );
}

/** True when `children` (one folder's cached listing) contains directory `target`. */
export function listingHasDir(
  children: readonly DirEntry[] | undefined,
  target: string,
  caseInsensitive: boolean = CASE_INSENSITIVE_FS
): boolean {
  return findListedDir(children, target, caseInsensitive) !== undefined;
}

/**
 * Which currently-LOADED tree folders to reload after an fs.watch flush
 * (docs/04 §10). A change alters its PARENT directory's children listing;
 * folders the tree hasn't loaded yet are skipped — they load lazily on
 * expand anyway, so reloading them would be pure waste.
 *
 * `overflow: true` (the watcher's filename buffer overflowed, or a blanket
 * "something changed" marker) degrades to "reload every loaded folder" —
 * conservative but correct, and rare.
 *
 * The returned paths are the cache's own keys: a watcher path is joined as
 * `${rootPath}/${rel}` and may mix separators with the cached keys
 * (`C:\Data\a/x.txt` vs `C:\Data\a`), so parents are matched through
 * `foldDirKey` rather than by exact string.
 */
export function changedParentsToReload(
  changedFullPaths: readonly string[],
  loadedDirs: ReadonlySet<string>,
  overflow: boolean,
  caseInsensitive: boolean = CASE_INSENSITIVE_FS
): string[] {
  if (overflow) return [...loadedDirs];
  const keyByFold = new Map<string, string>();
  for (const key of loadedDirs) {
    const folded = foldDirKey(key, caseInsensitive);
    if (!keyByFold.has(folded)) keyByFold.set(folded, key);
  }
  const out = new Set<string>();
  for (const p of changedFullPaths) {
    const key = keyByFold.get(foldDirKey(parentDir(p), caseInsensitive));
    if (key !== undefined) out.add(key);
  }
  return [...out];
}

/**
 * `p` rewritten to live under `to` when it is `from` or lies below it,
 * else `null`. Used when a folder is renamed: the tree keeps the folder's
 * expansion state under the new path and drops the (now dead) cache below
 * the old one. The result follows `p`'s separator style.
 */
export function relocatedPath(
  p: string,
  from: string,
  to: string,
  caseInsensitive: boolean = CASE_INSENSITIVE_FS
): string | null {
  if (!isSameOrDescendant(from, p, caseInsensitive)) return null;
  const rest = normPath(p)
    .slice(normPath(from).length)
    .replace(/^\/+/, '');
  return rest ? joinPath(to, rest) : to;
}
