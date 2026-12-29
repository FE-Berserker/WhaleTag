import type { DirEntry } from './ipc-types';

/** A flat scan has one parent and a sorted tail of ordinary directories,
 * then ordinary files. Special files / links use the full-snapshot path. */
export interface DirectoryPreview {
  head: DirEntry[];
  prefix: string;
  names: string[];
  directoryCount: number;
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

export type DirectoryResult = DirEntry[] | DirectoryEnd;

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
