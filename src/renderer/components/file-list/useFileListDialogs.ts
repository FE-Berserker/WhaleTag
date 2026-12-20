import { useCallback, useState } from 'react';

import type { DirEntry } from '../../../shared/ipc-types';
import type { IOActionsContextValue } from '-/hooks/IOActionsContextProvider';
import type { ShowNotice } from './useFileListNotice';

export interface UseFileListDialogsOptions {
  /** The two IO actions the confirm handlers call. */
  io: Pick<IOActionsContextValue, 'renameEntry' | 'copyEntry'>;
  showNotice: ShowNotice;
}

/**
 * State and confirm handlers of the rename / copy / create-with-tag /
 * package dialogs plus the H.23 P1-4 inline rename (P2 FileList split —
 * moved verbatim out of `FileList.tsx`).
 *
 * `handleCreateConfirm` is NOT here: it routes to `commands.handleCreate`,
 * which `useListCommands` only builds after these setters exist.
 */
export type FileListDialogs = ReturnType<typeof useFileListDialogs>;

export function useFileListDialogs({
  io,
  showNotice,
}: UseFileListDialogsOptions) {
  const { renameEntry, copyEntry } = io;

  const [renameTarget, setRenameTarget] = useState<DirEntry | null>(null);
  const [copyTarget, setCopyTarget] = useState<DirEntry | null>(null);
  const [packageOpen, setPackageOpen] = useState(false);
  const [createKind, setCreateKind] = useState<'folder' | 'file' | null>(null);
  // Perspective-aware creation: Kanban column / Calendar day cell pre-selects a tag.
  const [createWithTag, setCreateWithTag] = useState<{
    kind: 'folder' | 'file';
    tag: string;
  } | null>(null);

  const handleRenameConfirm = async (newName: string) => {
    const target = renameTarget;
    setRenameTarget(null);
    if (!target) return;
    try {
      await renameEntry(target.path, newName);
    } catch (e) {
      showNotice(e instanceof Error ? e.message : String(e));
    }
  };

  // H.23 P1-4 inline rename. Local state: the entry currently being
  // renamed in-place. Only one row can be in edit mode at a time across the
  // whole list — keeping it here (not per-row) prevents two rows from
  // showing TextFields simultaneously.
  const [inlineRenameEntry, setInlineRenameEntry] = useState<DirEntry | null>(
    null
  );
  const startInlineRename = useCallback(
    (entry: DirEntry) => {
      setInlineRenameEntry(entry);
    },
    []
  );
  const cancelInlineRename = useCallback(() => {
    setInlineRenameEntry(null);
  }, []);
  const commitInlineRename = useCallback(
    async (entry: DirEntry, newName: string) => {
      setInlineRenameEntry(null);
      if (!newName || newName === entry.name) return;
      try {
        await renameEntry(entry.path, newName);
      } catch (e) {
        showNotice(e instanceof Error ? e.message : String(e));
      }
    },
    [renameEntry, showNotice]
  );

  const handleCopyConfirm = async (newName: string) => {
    const target = copyTarget;
    setCopyTarget(null);
    if (!target) return;
    try {
      await copyEntry(target.path, newName);
    } catch (e) {
      showNotice(e instanceof Error ? e.message : String(e));
    }
  };

  return {
    renameTarget,
    setRenameTarget,
    copyTarget,
    setCopyTarget,
    packageOpen,
    setPackageOpen,
    createKind,
    setCreateKind,
    createWithTag,
    setCreateWithTag,
    handleRenameConfirm,
    inlineRenameEntry,
    startInlineRename,
    cancelInlineRename,
    commitInlineRename,
    handleCopyConfirm,
  };
}
