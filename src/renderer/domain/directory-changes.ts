import type { DirChangedEvent, DirEntry } from '../../shared/ipc-types';
import { MAX_DIRECTORY_CHANGES, MAX_DIRECTORY_ENTRIES } from '../../shared/recursive-limits';
import { foldPath } from '../../shared/path-fold';
import { CASE_INSENSITIVE_FS, isSameOrDescendant, joinPath, pathSegments } from '../services/path-util';

/** A blanket change dominates all named changes in the same debounce window. */
export function directoryChangeBatch(dir: string, depth: number) {
  const base = pathSegments(dir).length;
  const names = new Set<string>();
  let full = false;
  return {
    add(event: DirChangedEvent): boolean {
      if (!isSameOrDescendant(event.rootPath, dir)) return false;
      if (!event.paths.length) full = true;
      for (const relative of event.paths) {
        if (full) break;
        const path = joinPath(event.rootPath, relative);
        if (!relative || isSameOrDescendant(path, dir)) {
          full = true;
        } else if (isSameOrDescendant(dir, path)) {
          const segments = pathSegments(path);
          // A direct child's own modification time can also change.
          if (segments.length > base + depth + 1) continue;
          const name = segments[base];
          if (depth !== 1 || !name || name === '.' || name === '..') full = true;
          else names.add(name);
          if (names.size > MAX_DIRECTORY_CHANGES) full = true;
        }
      }
      return full || names.size > 0;
    },
    take(): string[] | undefined {
      const result = full || !names.size ? undefined : [...names];
      names.clear();
      full = false;
      return result;
    },
  };
}

/** Replace all spellings of changed basenames. A missing notification, a
 * disappearing file during stat or a newly truncated result needs a rescan. */
export function mergeDirectoryChanges(
  previous: DirEntry[],
  names: string[],
  update: { entries: DirEntry[]; total: number }
): { entries: DirEntry[]; removed: string[] } | null {
  if (update.total > MAX_DIRECTORY_ENTRIES) return null;
  const wanted = new Set(names.map((name) => foldPath(name, CASE_INSENSITIVE_FS)));
  const removed: string[] = [];
  const entries = previous.filter((entry) => {
    if (!wanted.has(foldPath(entry.name, CASE_INSENSITIVE_FS))) return true;
    removed.push(entry.path);
    return false;
  });
  entries.push(...update.entries);
  return entries.length === update.total ? { entries, removed } : null;
}
