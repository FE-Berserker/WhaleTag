import { useCallback } from 'react';
import type { Dispatch, SetStateAction } from 'react';

import type { DirEntry } from '../../../shared/ipc-types';
import type { TagMetaContextValue } from '-/hooks/TagMetaContextProvider';

/** A right-click on a list row (`entry`) or on blank space (`entry === null`). */
export interface EntryContextMenuState {
  x: number;
  y: number;
  entry: DirEntry | null;
}

/** A right-click on one tag chip of a list row. */
export interface TagContextMenuState {
  x: number;
  y: number;
  entry: DirEntry;
  tag: string;
}

/** A create-folder / create-file request that pre-selects a tag. */
export interface CreateWithTagState {
  kind: 'folder' | 'file';
  tag: string;
}

export interface UseFileListCellActionsOptions {
  activeTag: TagMetaContextValue['activeTag'];
  setActiveTag: TagMetaContextValue['setActiveTag'];
  setTagCtx: Dispatch<SetStateAction<TagContextMenuState | null>>;
  setCtxMenu: Dispatch<SetStateAction<EntryContextMenuState | null>>;
  setCreateWithTag: Dispatch<SetStateAction<CreateWithTagState | null>>;
}

/**
 * The small UI sinks every list row / grid cell gets through `cellData`
 * (P2 FileList split — moved verbatim out of `FileList.tsx`): they only set
 * FileList-owned state, which is what keeps them reference-stable.
 */
export type FileListCellActions = ReturnType<typeof useFileListCellActions>;

export function useFileListCellActions({
  activeTag,
  setActiveTag,
  setTagCtx,
  setCtxMenu,
  setCreateWithTag,
}: UseFileListCellActionsOptions) {
  // P0-2: stable-ify the four set-state arrows so they don't change identity
  // whenever `cellData` is rebuilt. Together with the commands handlers (which
  // are reference-stable via `useListCommands` memo) and `isSelected` (keyed
  // on `selectedTick`), this is what lets react-window v2's built-in per-row
  // shallow memo short-circuit unrelated parent rerenders. The three setters
  // arrive as options (they are `useState` setters of the file list, so
  // reference-stable); they are listed in the dependency arrays because the
  // rule cannot see that through a parameter.
  const onClickTag = useCallback(
    (tag: string) => setActiveTag(activeTag === tag ? null : tag),
    [activeTag, setActiveTag]
  );
  const onTagContextMenu = useCallback(
    (entry: DirEntry, tag: string, x: number, y: number) =>
      setTagCtx({ entry, tag, x, y }),
    [setTagCtx]
  );
  const onContextEntry = useCallback(
    (entry: DirEntry, x: number, y: number) => setCtxMenu({ x, y, entry }),
    [setCtxMenu]
  );
  const onCreateTagged = useCallback(
    (kind: 'folder' | 'file', tag: string) =>
      setCreateWithTag({ kind, tag }),
    [setCreateWithTag]
  );
  const handleMoreFileActions = useCallback(
    (entry: DirEntry, x: number, y: number) => onContextEntry(entry, x, y),
    [onContextEntry]
  );

  return {
    onClickTag,
    onTagContextMenu,
    onContextEntry,
    onCreateTagged,
    onMoreFileActions: handleMoreFileActions,
  };
}
