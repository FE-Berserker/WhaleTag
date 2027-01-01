import { useState } from 'react';
import type { TFunction } from 'i18next';

import type { WhaleLocation } from '../../../shared/ipc-types';
import type { ConfirmRequest } from '-/components/ConfirmDialogProvider';
import type { IOActionOptions } from '-/hooks/IOActionsContextProvider';
import { ipcApi } from '-/services/ipc-api';
import { notifyTransferResult } from '-/services/transfer-notice';
import {
  basename,
  isSameOrDescendant,
  joinPath,
  parentDir,
} from '-/services/path-util';
import { normPath } from '../directory-tree-refresh';

/** What the "New folder" / "New file" prompt is about to create, and where. */
export interface CreateRequest {
  kind: 'folder' | 'file';
  parent: string;
}

export interface TreeNoticeState {
  kind: 'success' | 'error';
  msg: string;
}

export interface DirectoryTreeActionsOptions {
  t: TFunction;
  currentLocation: WhaleLocation | null;
  currentDirectoryPath: string;
  navigateTo: (dirPath: string) => void;
  createFolder: (name: string, parentDir?: string) => Promise<void>;
  createFile: (
    name: string,
    content?: string,
    parentDir?: string
  ) => Promise<void>;
  deleteEntry: (targetPath: string, options?: IOActionOptions) => Promise<unknown>;
  deleteToTrash: boolean;
  refresh: () => Promise<void>;
  reloadChildren: (dirPath: string) => void;
  relocate: (from: string, to: string) => void;
  confirm: (req: ConfirmRequest) => Promise<boolean>;
  createKind: CreateRequest | null;
  setCreateKind: (next: CreateRequest | null) => void;
  renameTarget: string | null;
  setRenameTarget: (next: string | null) => void;
  /** Closes the per-entry menu. `handleCopyPath` runs from one of its items,
   *  and every item closes the menu when it is chosen. */
  closeEntryMenu: () => void;
}

/** The entry actions behind the tree's context menus and prompts, plus the
 *  transient notice they report through. Each handler closes its menu / prompt
 *  first, then reports a failure through `notice` instead of throwing. */
export function useDirectoryTreeActions({
  t,
  currentLocation,
  currentDirectoryPath,
  navigateTo,
  createFolder,
  createFile,
  deleteEntry,
  deleteToTrash,
  refresh,
  reloadChildren,
  relocate,
  confirm,
  createKind,
  setCreateKind,
  renameTarget,
  setRenameTarget,
  closeEntryMenu,
}: DirectoryTreeActionsOptions) {
  // Local transient notice for the copy-path action — DirectoryTree previously
  // had no notice surface (see the create-failure comment in handleCreate), so
  // we attach a small Snackbar at the tree root, scoped strictly to success /
  // failure of `handleCopyPath`.
  const [notice, setNotice] = useState<TreeNoticeState | null>(null);

  // Copy the entry's absolute path to the OS clipboard via
  // `navigator.clipboard.writeText`. Mirrors H.23 P1-7's FileList handler; we
  // wrap the promise so the local Snackbar can show success vs. failure on
  // the same render path. `ctxMenu.path` is always an OS-native absolute path
  // (e.g. `C:\Users\foo\bar.md` or `/home/foo/bar.md`), so paste-into-Finder /
  // paste-into-Terminal works directly.
  const handleCopyPath = (path: string) => {
    closeEntryMenu();
    if (!navigator.clipboard) {
      setNotice({ kind: 'error', msg: t('clipboardUnavailable') });
      return;
    }
    navigator.clipboard.writeText(path).then(
      () => setNotice({ kind: 'success', msg: t('copyPathDone') }),
      () => setNotice({ kind: 'error', msg: t('clipboardUnavailable') })
    );
  };

  // Package a folder into a sibling `<dir>.zip`, then refresh the file list AND
  // the tree so the new archive shows up in place at once (no jump to the OS
  // file manager, no waiting for the fs.watch echo). The zip lands next to the
  // folder, i.e. in its parent — visible when that parent is the directory
  // currently open in the file list.
  const handlePackage = async (dirPath: string) => {
    try {
      await ipcApi.zipDirectory(dirPath);
      reloadChildren(parentDir(dirPath));
      await refresh();
    } catch (e) {
      setNotice({
        kind: 'error',
        msg: e instanceof Error ? e.message : String(e),
      });
    }
  };

  // Delete a folder from the tree (to trash by default). Blocked for the
  // location root itself (remove the whole location via the sidebar instead),
  // and confirmed since deleting a folder is destructive. After trashing we
  // reload the parent's children so the node disappears from the tree.
  const handleDelete = async (dirPath: string) => {
    if (!currentLocation) return;
    if (normPath(dirPath) === normPath(currentLocation.path)) return;
    const name = basename(dirPath);
    // The confirm must match what `deleteEntry` will actually do (trash by
    // default). A permanent delete is confirmed in main's NATIVE dialog — it
    // registers the consent the delete consumes, and no renderer code can
    // erase a folder unattended; a trash move uses the in-app confirm.
    const canTrash = deleteToTrash && (await ipcApi.trashAvailable([dirPath]));
    if (canTrash) {
      if (
        !(await confirm({
          message: t('confirmDeleteTrash', { name }),
          confirmLabel: t('delete'),
          danger: true,
        }))
      )
        return;
    } else if (!(await ipcApi.confirmPermanentDelete([dirPath]))) {
      return;
    }
    try {
      // Resolve the parent via IPC (canonical) — `childrenByPath` is keyed by
      // the exact canonical path, so `joinPath(dir, '..')` (a literal `..`)
      // would reload under the wrong key and the node wouldn't update.
      const parent = await ipcApi.parentDir(dirPath);
      // Deleting the folder the file list is standing in (or one above it)
      // would leave the main area on a dead path — move it up to the parent
      // first, so the refresh that follows the delete lists a live folder.
      if (
        currentDirectoryPath &&
        isSameOrDescendant(dirPath, currentDirectoryPath)
      ) {
        navigateTo(parent);
      }
      await deleteEntry(dirPath, { permanent: !canTrash });
      reloadChildren(parent);
    } catch (e) {
      setNotice({
        kind: 'error',
        msg: e instanceof Error ? e.message : String(e),
      });
    }
  };

  // Rename a folder from the tree. Builds the new path in the folder's OWN
  // parent (not the file-list's current dir), renames via raw IPC, then reloads
  // the parent so the node shows its new name. Blocks the location root.
  const handleRenameConfirm = async (newName: string) => {
    const dirPath = renameTarget;
    setRenameTarget(null);
    if (!dirPath || !currentLocation) return;
    if (normPath(dirPath) === normPath(currentLocation.path)) return;
    if (newName === basename(dirPath)) return;
    try {
      const parent = await ipcApi.parentDir(dirPath);
      const newPath = joinPath(parent, newName);
      const result = await ipcApi.rename(dirPath, newPath);
      notifyTransferResult(result, newName, t);
      // Renaming the folder the file list is standing in (or one above it)
      // must not leave the main area on the dead path: follow the rename.
      if (
        currentDirectoryPath &&
        isSameOrDescendant(dirPath, currentDirectoryPath)
      ) {
        const rest = normPath(currentDirectoryPath)
          .slice(normPath(dirPath).length)
          .replace(/^\/+/, '');
        navigateTo(rest ? joinPath(newPath, rest) : newPath);
      }
      // Expansion state follows the folder to its new path; the cache below
      // the old name is stale (its entry paths died with the old name) and is
      // re-read wherever the folder is still expanded.
      relocate(dirPath, newPath);
      reloadChildren(parent);
    } catch (e) {
      setNotice({
        kind: 'error',
        msg: e instanceof Error ? e.message : String(e),
      });
    }
  };

  // New folder/file from the tree's context menu, created inside `parent`.
  // The tree lists files too, and IOActionsContextProvider asks it to re-read
  // the parent after EITHER kind, so the new node shows up at once.
  const handleCreate = async (name: string) => {
    const target = createKind;
    setCreateKind(null);
    if (!target || !name) return;
    try {
      if (target.kind === 'folder') await createFolder(name, target.parent);
      else await createFile(name, '', target.parent);
    } catch (e) {
      setNotice({
        kind: 'error',
        msg: e instanceof Error ? e.message : String(e),
      });
    }
  };

  return {
    notice,
    setNotice,
    handleCopyPath,
    handlePackage,
    handleDelete,
    handleRenameConfirm,
    handleCreate,
  };
}
