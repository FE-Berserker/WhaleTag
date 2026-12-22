import { useCallback, useRef, useState } from 'react';

import type { DirEntry } from '../../../shared/ipc-types';
import { nextAvailableName } from '../../../shared/dedupe-name';
import type { IOActionsContextValue } from '-/hooks/IOActionsContextProvider';
import { ipcApi } from '-/services/ipc-api';
import {
  CASE_INSENSITIVE_FS,
  isSameOrDescendant,
  parentDir,
} from '-/services/path-util';
import { splitNameExt } from '-/services/tags';
import type { ShowNotice } from './useFileListNotice';

export interface UseFileListClipboardOptions {
  io: Pick<IOActionsContextValue, 'copyEntry'>;
  copySuffix: string;
  showNotice: ShowNotice;
  /** Test seam; production reads the destination through the preload bridge. */
  listDirectory?: (path: string) => Promise<DirEntry[]>;
}

function copyDefaultName(
  name: string,
  suffix: string,
  isDirectory: boolean
): string {
  if (isDirectory) return `${name} ${suffix}`;
  const { base, ext } = splitNameExt(name);
  return `${base} ${suffix}${ext || ''}`;
}

/** Pick a paste name without ever replacing an existing destination entry. */
export function nextPasteName(
  sourceName: string,
  destinationEntries: DirEntry[],
  copySuffix: string,
  sameDirectory: boolean,
  isDirectory = false,
  caseInsensitive = CASE_INSENSITIVE_FS
): string {
  const fold = (name: string) =>
    caseInsensitive ? name.toLowerCase() : name;
  const taken = new Set(destinationEntries.map((entry) => fold(entry.name)));
  const preferred =
    sameDirectory || taken.has(fold(sourceName))
      ? copyDefaultName(sourceName, copySuffix, isDirectory)
      : sourceName;
  // A dot in a folder name is not a file extension. Keep the whole folder
  // name intact both for the copy suffix and for any numeric de-duplication.
  if (isDirectory) {
    let candidate = preferred;
    for (let i = 1; taken.has(fold(candidate)); i += 1) {
      candidate = `${preferred} (${i})`;
    }
    return candidate;
  }
  return nextAvailableName(preferred, taken, caseInsensitive);
}

function samePath(a: string, b: string): boolean {
  return isSameOrDescendant(a, b) && isSameOrDescendant(b, a);
}

/**
 * Session-local file/folder clipboard. Copy only records the source entry;
 * Paste performs the IO into an explicitly supplied destination directory.
 * The source remains on the clipboard after a paste, matching desktop file
 * managers and allowing repeated copies. No source or destination is ever
 * overwritten: a colliding name receives the localized copy suffix.
 */
export function useFileListClipboard({
  io,
  copySuffix,
  showNotice,
  listDirectory,
}: UseFileListClipboardOptions) {
  const { copyEntry } = io;
  const [clipboardEntry, setClipboardEntry] = useState<DirEntry | null>(null);
  // Serialize pastes so two quick gestures cannot choose the same available
  // name from one stale directory snapshot. Main's no-overwrite guard remains
  // the final authority if another process creates the name concurrently.
  const pasteQueue = useRef<Promise<void>>(Promise.resolve());

  const copyToClipboard = useCallback((entry: DirEntry) => {
    setClipboardEntry(entry);
  }, []);

  const pasteFromClipboard = useCallback(
    async (destDirPath: string) => {
      const source = clipboardEntry;
      if (!source) return;
      const run = async () => {
        try {
          const destinationEntries = listDirectory
            ? await listDirectory(destDirPath)
            : await ipcApi.listDirectory(destDirPath);
          const newName = nextPasteName(
            source.name,
            destinationEntries,
            copySuffix,
            samePath(parentDir(source.path), destDirPath),
            source.isDirectory
          );
          await copyEntry(source.path, newName, destDirPath);
        } catch (error) {
          showNotice(error instanceof Error ? error.message : String(error));
        }
      };
      const queued = pasteQueue.current.then(run, run);
      pasteQueue.current = queued;
      await queued;
    },
    [clipboardEntry, copyEntry, copySuffix, listDirectory, showNotice]
  );

  return { clipboardEntry, copyToClipboard, pasteFromClipboard };
}
