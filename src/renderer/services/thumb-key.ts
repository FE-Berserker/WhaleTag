import type { DirEntry } from '../../shared/ipc-types';

/** File replacements can preserve their modification time. */
export function thumbKey(entry: DirEntry): string {
  return `${entry.path}|${entry.modified}|${entry.size}`;
}
