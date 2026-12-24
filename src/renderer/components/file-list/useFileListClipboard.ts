import { useCallback, useRef, useState } from 'react';

import type {
  ClipboardImportResult,
  DirEntry,
} from '../../../shared/ipc-types';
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
  systemClipboard?: {
    writeFiles: (paths: string[]) => Promise<void>;
    hasFiles: () => Promise<boolean>;
    importFiles: (
      destDir: string,
      preferInternal: boolean
    ) => Promise<ClipboardImportResult>;
  };
  onSystemClipboardError?: (
    operation: 'copy' | 'paste',
    error: unknown
  ) => void;
  onSystemClipboardImported?: (
    destDir: string,
    outcome: Extract<ClipboardImportResult, { kind: 'imported' }>
  ) => void | Promise<void>;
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
 * File/folder clipboard with a session-local fallback and a real Windows
 * FileDrop bridge. The source remains available after a paste, matching
 * desktop file managers and allowing repeated copies. No source or destination
 * is ever overwritten: internal collisions receive the localized copy suffix.
 */
export function useFileListClipboard({
  io,
  copySuffix,
  showNotice,
  listDirectory,
  systemClipboard,
  onSystemClipboardError,
  onSystemClipboardImported,
}: UseFileListClipboardOptions) {
  const { copyEntry } = io;
  const [clipboardEntries, setClipboardEntries] = useState<DirEntry[]>([]);
  const clipboardEntry = clipboardEntries[0] ?? null;
  const [hasSystemClipboardFiles, setHasSystemClipboardFiles] = useState(false);
  const systemWrite = useRef<Promise<void>>(Promise.resolve());
  const copyGeneration = useRef(0);
  const clipboardStateRequest = useRef(0);
  // Serialize pastes so two quick gestures cannot choose the same available
  // name from one stale directory snapshot. Main's no-overwrite guard remains
  // the final authority if another process creates the name concurrently.
  const pasteQueue = useRef<Promise<void>>(Promise.resolve());

  const copyToClipboard = useCallback(
    (entry: DirEntry, selectedEntries?: DirEntry[]) => {
      const entries =
        selectedEntries && selectedEntries.length > 0
          ? selectedEntries
          : [entry];
      setClipboardEntries(entries);
      const generation = ++copyGeneration.current;
      // Invalidate a menu probe that may have read the previous Windows owner.
      clipboardStateRequest.current += 1;
      if (!systemClipboard) {
        setHasSystemClipboardFiles(false);
        return;
      }
      systemWrite.current = systemWrite.current
        .then(() => systemClipboard.writeFiles(entries.map((item) => item.path)))
        .then(() => {
          if (generation !== copyGeneration.current) return;
          clipboardStateRequest.current += 1;
          setHasSystemClipboardFiles(true);
        })
        .catch((error: unknown) => {
          if (generation !== copyGeneration.current) return;
          // The local entry is still a complete app-internal copy. Never turn
          // a Windows integration failure into a lost copy gesture.
          clipboardStateRequest.current += 1;
          onSystemClipboardError?.('copy', error);
        });
    },
    [onSystemClipboardError, systemClipboard]
  );

  const refreshSystemClipboard = useCallback(async () => {
    const request = ++clipboardStateRequest.current;
    if (!systemClipboard) {
      setHasSystemClipboardFiles(false);
      return;
    }
    try {
      // If Copy and menu opening happen together, probe after that write rather
      // than letting an older clipboard observation disable Paste.
      await systemWrite.current;
      const available = await systemClipboard.hasFiles();
      if (request === clipboardStateRequest.current) {
        setHasSystemClipboardFiles(available);
      }
    } catch {
      // A busy clipboard must not disable the app-local paste fallback.
      if (request === clipboardStateRequest.current) {
        setHasSystemClipboardFiles(false);
      }
    }
  }, [systemClipboard]);

  const pasteFromClipboard = useCallback(
    async (destDirPath: string) => {
      const sources = clipboardEntries;
      const source = sources[0] ?? null;
      const sourceGeneration = copyGeneration.current;
      const sourceWrite = systemWrite.current;
      if (!source && !systemClipboard) return;
      const run = async () => {
        // If another Copy superseded this gesture while it was queued, retain
        // the clicked source through the local path instead of pasting the newer
        // Windows owner. Otherwise the OS list is authoritative when present.
        const sourceWasSuperseded =
          source !== null && sourceGeneration !== copyGeneration.current;
        if (systemClipboard && !sourceWasSuperseded) {
          let outcome: ClipboardImportResult | null = null;
          try {
            // A paste immediately after Copy observes that copy, not the
            // previous Windows clipboard owner.
            await sourceWrite;
            outcome = await systemClipboard.importFiles(
              destDirPath,
              Boolean(source)
            );
          } catch (error) {
            onSystemClipboardError?.('paste', error);
          }
          if (outcome?.kind === 'cancelled') return;
          if (outcome?.kind === 'imported') {
            try {
              await onSystemClipboardImported?.(destDirPath, outcome);
            } catch (error) {
              // The files are already copied; a refresh/notice failure must
              // not trigger a second, different paste through the fallback.
              onSystemClipboardError?.('paste', error);
            }
            return;
          }
        }
        if (sources.length === 0) return;
        let destinationEntries: DirEntry[];
        try {
          destinationEntries = listDirectory
            ? await listDirectory(destDirPath)
            : await ipcApi.listDirectory(destDirPath);
        } catch (error) {
          showNotice(error instanceof Error ? error.message : String(error));
          return;
        }
        const errors: string[] = [];
        for (const item of sources) {
          try {
            const newName = nextPasteName(
              item.name,
              destinationEntries,
              copySuffix,
              samePath(parentDir(item.path), destDirPath),
              item.isDirectory
            );
            await copyEntry(item.path, newName, destDirPath);
            // Reserve the chosen name before naming the next source: a
            // recursive selection can contain equal basenames from different
            // folders, and no-overwrite must apply within this batch too.
            destinationEntries.push({ ...item, name: newName });
          } catch (error) {
            errors.push(error instanceof Error ? error.message : String(error));
          }
        }
        if (errors.length > 0) showNotice(errors.slice(0, 3).join('\n'));
      };
      const queued = pasteQueue.current.then(run, run);
      pasteQueue.current = queued;
      await queued;
    },
    [
      clipboardEntries,
      copyEntry,
      copySuffix,
      listDirectory,
      onSystemClipboardError,
      onSystemClipboardImported,
      showNotice,
      systemClipboard,
    ]
  );

  return {
    clipboardEntry,
    clipboardEntries,
    hasSystemClipboardFiles,
    copyToClipboard,
    pasteFromClipboard,
    refreshSystemClipboard,
  };
}
