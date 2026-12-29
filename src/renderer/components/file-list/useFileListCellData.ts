import { useLayoutEffect, useMemo, useRef } from 'react';
import type { TFunction } from 'i18next';

import type { DirEntry } from '../../../shared/ipc-types';
import type { FileCellData } from '-/components/file-cell';
import type { ListCommands } from '-/hooks/useListCommands';
import { useStableBag } from '-/hooks/useStableBag';
import type { TagGroup } from '../../domain/tag-library';
import type { FileListTagActions } from './useFileListTagActions';

/**
 * Builds the `FileCellData` bag shared by the list `Row`, the grid `GridCell`
 * and every perspective view (P2 FileList split).
 *
 * Two invariants are preserved from the inline literal this replaces:
 *  1. every value must already be reference-stable (`useCallback` handler,
 *     memoized map/array) — `useStableBag` compares the bag's own fields and
 *     returns the previous object when they are `Object.is`-equal, which is
 *     what lets react-window v2's per-row shallow memo short-circuit unrelated
 *     parent renders;
 *  2. `selectedPaths` is the live, mutated-in-place Set (`selectedPathsRef
 *     .current`), not a copy — `buildFileDragItem` reads it at drag-start.
 */
export interface UseFileListCellDataOptions {
  /** Current visible (post tag-filter), sorted entries. */
  visible: DirEntry[];
  knowledgeGraph: FileCellData['knowledgeGraph'];
  thumbCache: Map<string, string>;
  tagsByName: Map<string, string[]>;
  descByName: Map<string, string>;
  activeTag: string | null;
  tagColors: Record<string, string>;
  groups: TagGroup[];
  readOnly: boolean;
  t: TFunction;
  onOpen: FileCellData['onOpen'];
  selection: Pick<
    FileCellData,
    'isSelected' | 'subscribeSelection' | 'onSelectRow' | 'selectedPaths'
  >;
  /** The four IO commands the cells/tiles call directly. */
  commands: Pick<
    ListCommands,
    'handleMove' | 'handleDelete' | 'handleDropTag' | 'handleDropFiles'
  >;
  /** Sidecar tag/date/geo writers surfaced through the cell bag. */
  tagActions: Pick<
    FileListTagActions,
    | 'handleSetEntryDateTag'
    | 'handleRemoveEntryDateTag'
    | 'handleSetEntryDateTags'
    | 'handleRemoveEntryDateTags'
    | 'handleMoveToColumn'
    | 'handleAddTag'
    | 'handleRemoveTag'
  >;
  /** Stable reaction callbacks built in FileList. */
  cellActions: Pick<
    FileCellData,
    | 'onClickTag'
    | 'onTagContextMenu'
    | 'onContextEntry'
    | 'onCreateTagged'
    | 'onMoreFileActions'
  >;
  /** Copy/rename handlers open the FileList-owned prompt dialogs. */
  setters: Pick<FileCellData, 'onCopy' | 'onRename'>;
  /** O(1) path → entry / path → index lookups (P0-4 / P2-8). */
  lookups: Pick<FileCellData, 'resolveEntry' | 'entryIndex'>;
  /** Persisted list-view layout state. */
  layout: Pick<
    FileCellData,
    | 'columnWidths'
    | 'hiddenColumns'
    | 'recursiveRoot'
    | 'listZebra'
    | 'listDateFormat'
    | 'focusStore'
  >;
  /** Single-row in-place rename state (H.23 P1-4). */
  inlineRename: Pick<
    FileCellData,
    | 'inlineRenameEntry'
    | 'startInlineRename'
    | 'cancelInlineRename'
    | 'commitInlineRename'
  >;
}

export function useFileListCellData({
  visible,
  knowledgeGraph,
  thumbCache,
  tagsByName,
  descByName,
  activeTag,
  tagColors,
  groups,
  readOnly,
  t,
  onOpen,
  selection,
  commands,
  tagActions,
  cellActions,
  setters,
  lookups,
  layout,
  inlineRename,
}: UseFileListCellDataOptions): FileCellData {
  // The command bundle and copy closure capture the latest multi-selection.
  // Cells only call these from events. Forward to the last committed handlers
  // so a new selection doesn't change five props on every virtual row.
  const latest = useRef({ commands, copy: setters.onCopy });
  useLayoutEffect(() => {
    latest.current = { commands, copy: setters.onCopy };
  }, [commands, setters.onCopy]);
  const actions = useMemo(() => ({
    onCopy: (...args: Parameters<FileCellData['onCopy']>) => latest.current.copy(...args),
    onMove: (...args: Parameters<ListCommands['handleMove']>) => latest.current.commands.handleMove(...args),
    onDelete: (...args: Parameters<ListCommands['handleDelete']>) => latest.current.commands.handleDelete(...args),
    onDropTag: (...args: Parameters<ListCommands['handleDropTag']>) => latest.current.commands.handleDropTag(...args),
    onDropFiles: (...args: Parameters<ListCommands['handleDropFiles']>) => latest.current.commands.handleDropFiles(...args),
  }), []);
  return useStableBag<FileCellData>({
    entries: visible,
    knowledgeGraph,
    thumbCache,
    tagsByName,
    descByName,
    activeTag,
    tagColors,
    groups,
    readOnly,
    t,
    isSelected: selection.isSelected,
    subscribeSelection: selection.subscribeSelection,
    selectedPaths: selection.selectedPaths,
    onSelectRow: selection.onSelectRow,
    onOpen,
    ...cellActions,
    ...actions,
    onRename: setters.onRename,
    onSetEntryDateTag: tagActions.handleSetEntryDateTag,
    onRemoveEntryDateTag: tagActions.handleRemoveEntryDateTag,
    onSetEntryDateTags: tagActions.handleSetEntryDateTags,
    onRemoveEntryDateTags: tagActions.handleRemoveEntryDateTags,
    onMoveToColumn: tagActions.handleMoveToColumn,
    onAddTag: tagActions.handleAddTag,
    onRemoveTag: tagActions.handleRemoveTag,
    ...lookups,
    ...layout,
    ...inlineRename,
  });
}
