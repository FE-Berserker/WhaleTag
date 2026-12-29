import type { DirEntry } from './ipc-types';

/** A flat scan has one parent and a sorted tail of ordinary directories,
 * then ordinary files. Special files / links use the full-snapshot path. */
export interface DirectoryNames {
  prefix: string;
  names: string[];
  directoryCount: number;
}

export interface DirectoryPreview extends DirectoryNames {
  head: DirEntry[];
}

export interface DirectoryAttributes {
  offset: number;
  sizes: number[];
  modified: string[];
}

export type DirectoryProgress = DirectoryPreview | DirectoryAttributes;

/** The invoke result acknowledges a complete stream, or replaces it with
 * a full array when a child disappears or switches type during the scan. */
export interface DirectoryEnd {
  complete: number;
  messages: number;
}

/** A complete, non-progressive listing of ordinary entries in display order. */
export interface CompactDirectory extends DirectoryNames {
  sizes: number[];
  modified: string[];
}

export type DirectoryResult = DirEntry[] | DirectoryEnd | CompactDirectory;

export function entryFromName(prefix: string, name: string): DirEntry {
  return {
    name,
    path: prefix + name,
    isDirectory: false,
    isFile: true,
    size: 0,
    modified: '',
    extension: name.includes('.')
      ? name.slice(name.lastIndexOf('.') + 1).toLowerCase()
      : '',
  };
}

export function expandDirectory(snapshot: CompactDirectory): DirEntry[] {
  const { prefix, names, directoryCount, sizes, modified } = snapshot;
  if (typeof prefix !== 'string' || !Array.isArray(names) || !Array.isArray(sizes) ||
      !Array.isArray(modified) || sizes.length !== names.length || modified.length !== names.length ||
      !Number.isInteger(directoryCount) || directoryCount < 0 || directoryCount > names.length) {
    throw new Error('Invalid directory snapshot');
  }
  return names.map((name, i) => {
    if (typeof name !== 'string' || !Number.isSafeInteger(sizes[i]) || sizes[i] < 0 ||
        typeof modified[i] !== 'string') throw new Error('Invalid directory entry');
    const entry = entryFromName(prefix, name);
    if (i < directoryCount) {
      entry.isDirectory = true;
      entry.isFile = false;
      entry.extension = '';
    }
    entry.size = sizes[i];
    entry.modified = modified[i];
    return entry;
  });
}

/** The tree has no display cap. Send the parent only once for large
 * ordinary directories. Preserve readdir order for the tree's own sort. */
export interface TreeNames {
  prefix: string;
  names: string[];
  directories: number[];
}

export function expandTree(snapshot: TreeNames | DirEntry[]): DirEntry[] {
  if (Array.isArray(snapshot)) return snapshot;
  const entries = snapshot.names.map((name) => entryFromName(snapshot.prefix, name));
  for (const index of snapshot.directories) {
    const item = entries[index];
    item.isDirectory = true;
    item.isFile = false;
    item.extension = '';
  }
  return entries;
}
