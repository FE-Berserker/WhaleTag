import type { DirEntry } from '../../shared/ipc-types';
import { entryFromName, type DirectoryProgress } from '../../shared/directory-stream';

/** One private work array per load. Published arrays are shallow snapshots.
 * Replace pending rows without mutating a previously rendered object. */
export function createDirectoryStream() {
  let rows: DirEntry[] | undefined;
  let offset = 0;
  let invalid = false;

  return {
    accept(message: DirectoryProgress): boolean {
      if (invalid) return false;
      if ('head' in message) {
        if (rows) {
          invalid = true;
          return false;
        }
        const { head, names, prefix, directoryCount } = message;
        rows = head.slice();
        offset = rows.length;
        for (const [index, name] of names.entries()) {
          const entry = entryFromName(prefix, name);
          if (index < directoryCount) {
            entry.isFile = false;
            entry.isDirectory = true;
            entry.extension = '';
          }
          entry.metadataPending = true;
          rows.push(entry);
        }
        return true;
      }
      const { sizes, modified } = message;
      if (!rows || message.offset !== offset || sizes.length !== modified.length ||
          offset + sizes.length > rows.length) {
        invalid = true;
        return false;
      }
      for (let i = 0; i < sizes.length; i++, offset++) {
        const old = rows[offset];
        rows[offset] = {
          path: old.path, name: old.name, extension: old.extension,
          isDirectory: old.isDirectory, isFile: old.isFile,
          size: sizes[i], modified: modified[i],
        };
      }
      return true;
    },
    snapshot(limit: number) {
      return rows?.slice(0, limit);
    },
    finish(count: number) {
      return !invalid && rows?.length === count && offset === count ? rows : undefined;
    },
  };
}
