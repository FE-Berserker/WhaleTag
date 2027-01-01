import { useCallback, useState } from 'react';
import type { TFunction } from 'i18next';
import type { DirEntry } from '../../../shared/ipc-types';
import type { ExtensionManifest } from '../../../shared/extension-types';
import { ipcApi } from '-/services/ipc-api';
import { notifyTransferResult } from '-/services/transfer-notice';
import { notifyApp } from '-/services/app-notice';
import { errorMessage } from '-/services/errors';
import { basename } from '-/services/path-util';

export interface ExtensionRenameInputs {
  t: TFunction;
  tabId: string;
  filePath: string;
  dirty: boolean;
  manifest: ExtensionManifest;
  closeTab: (tabId: string) => Promise<'closed' | 'cancelled'>;
  openWithExtension: (
    entry: DirEntry,
    manifest: ExtensionManifest
  ) => Promise<void>;
  refresh: () => Promise<void>;
  refreshTree: (dirPath?: string) => void;
}

/**
 * The toolbar "Rename" flow of an open extension tab (prompt open state plus
 * `handleRename`).
 */
export function useExtensionRename({
  t,
  tabId,
  filePath,
  dirty,
  manifest,
  closeTab,
  openWithExtension,
  refresh,
  refreshTree,
}: ExtensionRenameInputs) {
  const [renameOpen, setRenameOpen] = useState(false);

  // Rename the open file: rename on disk, then reopen under the new path so the
  // editor, toolbar title, and subsequent saves all use it. Blocked while dirty
  // (reopening reloads from disk, which would drop unsaved edits). Both the
  // refusal and a failed rename are notices on the same channel as the save
  // failures: this host owns them, not a blocking alert.
  const handleRename = useCallback(
    async (rawName: string) => {
      setRenameOpen(false);
      const newName = rawName.trim();
      if (!newName || newName === basename(filePath)) return;
      if (dirty) {
        notifyApp(t('saveBeforeRename'), 'warning');
        return;
      }
      const sep = Math.max(
        filePath.lastIndexOf('/'),
        filePath.lastIndexOf('\\')
      );
      const dir = filePath.slice(0, sep);
      const sepChar = sep >= 0 ? filePath[sep] : '/';
      const newPath = `${dir}${sepChar}${newName}`;
      try {
        const result = await ipcApi.rename(filePath, newPath);
        notifyTransferResult(result, newName, t);
        // This tab still points at the OLD path. Close it before opening the
        // renamed file: a surviving stale tab leaves two tabs for one document
        // and its next save would hit the main process's ENOENT guard
        // (writeFileWithRevision refuses to recreate a vanished path) instead
        // of doing anything useful. Dirty was rejected above, so the close
        // path normally takes the no-confirm branch.
        await closeTab(tabId);
        const dot = newName.lastIndexOf('.');
        const entry: DirEntry = {
          name: newName,
          path: newPath,
          isDirectory: false,
          isFile: true,
          size: 0,
          modified: new Date().toISOString(),
          extension: dot > 0 ? newName.slice(dot + 1).toLowerCase() : '',
        };
        await openWithExtension(entry, manifest);
        await refresh().catch(() => undefined);
        refreshTree(dir);
      } catch (e) {
        notifyApp(t('operationFailed', { message: errorMessage(e) }));
      }
    },
    [closeTab, dirty, filePath, manifest, openWithExtension, refresh, refreshTree, tabId, t]
  );

  return { renameOpen, setRenameOpen, handleRename };
}
