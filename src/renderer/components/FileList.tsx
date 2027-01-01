import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDispatch } from 'react-redux';
import { useShallowEqualSelector } from '-/hooks/useShallowEqualSelector';
import { Alert, Box, CircularProgress, Stack, Typography } from '@mui/material';
import type { GridImperativeAPI, ListImperativeAPI } from 'react-window';

import type { DirEntry, ImportExternalResult } from '../../shared/ipc-types';
import type { ViewMode } from '../../shared/whale-meta';
import { RootState } from '-/reducers';
import { todayKey, periodTagFromRange } from '../domain/gantt';
import { markMilestone, setTrayVisible } from '-/reducers/settings';
import { useCurrentLocationContext } from '-/hooks/CurrentLocationContextProvider';
import {
  useDirectoryContentContext,
  type SortKey,
} from '-/hooks/DirectoryContentContextProvider';
import { importOutcomeNotices, useIOActionsContext } from '-/hooks/IOActionsContextProvider';
import { useTagMetaContext } from '-/hooks/TagMetaContextProvider';
import { useShareRole } from '-/hooks/useShareRole';
import { useExtensionActions } from '-/hooks/ExtensionContextProvider';
import { lazyPanel } from './file-list/lazyPanel';
import { SidecarIssuesAlert } from './file-list/SidecarIssuesAlert';
import { createKeyDownHandler } from './file-list/keyboard';
import { useFileListSelection } from './file-list/useFileListSelection';
import { useFileListTagActions } from './file-list/useFileListTagActions';
import { useExternalFileDrop } from './file-list/useExternalFileDrop';
import { useCommandsDeps } from './file-list/useCommandsDeps';
import { useFileListCellData } from './file-list/useFileListCellData';
import { useFileListSettings } from './file-list/useFileListSettings';
import { useFileListNotice } from './file-list/useFileListNotice';
import { useFileListDialogs } from './file-list/useFileListDialogs';
import { useFileListClipboard } from './file-list/useFileListClipboard';
import { useSidecarRecovery } from './file-list/useSidecarRecovery';
import { useVisibleEntries } from './file-list/useVisibleEntries';
import { useFileListOpenEntry } from './file-list/useFileListOpenEntry';
import { useFileListCellActions } from './file-list/useFileListCellActions';
import { useFileListLayout } from './file-list/useFileListLayout';
import { useListSpace } from './file-list/useListSpace';
import { useSearchResultReveal } from './file-list/useSearchResultReveal';
import FileListView from './file-list/FileListView';
import FolderBackground from './file-list/FolderBackground';
import { shouldFocusFileListContainer } from './file-list/focus';
import FileListDialogs from './file-list/FileListDialogs';
import FileListEntryContextMenu from './file-list/FileListEntryContextMenu';
import FileListLightbox from './file-list/FileListLightbox';
import FileListNoticeSnackbar from './file-list/FileListNotice';
import FileListBanners from './file-list/FileListBanners';
import FileListTray, {
  CompactFileListTray,
  FileListTrayRevealButton,
  trayAppliesToView,
} from './file-list/FileListTray';
import FileListHeader from '-/components/FileListHeader';
import { RowColumnLabels } from '-/components/file-list-header/RowColumnLabels';
import { TagChipContextMenu } from '-/components/entry-menu/TagChipContextMenu';
import { basename } from '-/services/path-util';
import { ipcApi } from '-/services/ipc-api';
import { useNewExcalidraw } from '-/hooks/useNewExcalidraw';
import { useNewDrawio } from '-/hooks/useNewDrawio';
import {
  withSingleRating,
  withSingleQuadrant,
  withSingleFromValues,
  withSingleDateTag,
  withSinglePeriodTag,
} from '../../shared/smart-tags';
import { useListCommands } from '-/hooks/useListCommands';
import { useFolderBackground } from '-/hooks/useFolderBackground';

// Re-exported for FileListSidecarIssues.test.tsx.
export { SidecarIssuesAlert };

const ShareBoard = lazyPanel(() => import('./ShareBoard'));
const SORT_KEYS: SortKey[] = ['name', 'size', 'modified', 'extension'];

/** Edge length of a list row's thumbnail / icon area (px). Mirrored by
 *  `Row.ROW_THUMB_SIZE`; keep in sync. The list column header reserves
 *  `ROW_THUMB_SIZE + 8` px to align with the row's icon slot. */
const ROW_THUMB_SIZE = 40;

/** Grid cell-size zoom bounds + step (px). */
const MIN_ENTRY_SIZE = 96;
const MAX_ENTRY_SIZE = 280;
const ENTRY_SIZE_STEP = 32;

/**
 * The file/folder list. Features:
 * - Tags come from TagMetaContext (filename-embedded ∪ sidecar).
 * - Per-tag colors from settings.tagColors.
 * - Multi-select via checkbox for batch tagging.
 * - Single-row tag editor writes sidecar (`.whale/<file>.json`).
 *
 * This container wires the co-located modules in `./file-list/` together;
 * each one's doc comment names the block of the former inline body it holds.
 */
function FileList() {
  const { t, i18n } = useTranslation();
  const dispatch = useDispatch();
  const { navigateTo, goBack, canGoBack, currentLocation, currentDirectoryPath, reveal } =
    useCurrentLocationContext();
  const { backgroundUrl, reloadFolderBackground } = useFolderBackground(
    currentDirectoryPath
  );
  const {
    entries,
    loading,
    error,
    recursiveTruncated,
    flatTruncated = false,
    sidecarIssues = [],
    sort,
    setSort,
    refresh,
    viewMode,
    entrySize,
    setViewMode,
    setEntrySize,
    tagsByName,
    descByName,
    geoByName,
  } = useDirectoryContentContext();
  // The workbench (docs/22 §6.2) is one more perspective of the view switcher,
  // offered while the location takes part in a share. `shareRole` is
  // `undefined` until that is known, which must not touch the view yet.
  const shareRole = useShareRole(currentLocation?.path ?? null);
  const workbench = viewMode === 'workbench' && shareRole !== null;
  const {
    refreshTree,
    renameEntry,
    moveEntry,
    copyEntry,
    deleteEntry,
    createFolder,
    createFile,
    createTaggedEntry,
    importExternalFiles,
    importProgress,
    openNative,
  } = useIOActionsContext();
  // H.24 R1: tagsByName / descByName / geoByName moved to DirectoryContentContext
  // (path-keyed, single source of truth). TagMetaContext now only owns
  // activeTag / setActiveTag / save / saveMany / allTags.
  const { activeTag, setActiveTag, save, saveMany } = useTagMetaContext();
  const {
    tagColors,
    deleteToTrash,
    mapTileUrl,
    mapProvider,
    userCommands,
    trayVisible,
    trayWidth,
    listRowDensity,
    rowHeight,
    listZebra,
    listDateFormat,
    galleryShowTags,
    keybindings,
    columnWidths: preferredWidths,
    hiddenColumns: preferredHidden,
    onToggleListZebra,
    onToggleListDateFormat,
    onToggleGalleryShowTags,
    handleColumnWidth,
    handleToggleColumn,
    handleChangeListRowDensity,
    columnLabels,
  } = useFileListSettings(t);
  const viewDepth = useShallowEqualSelector((s: RootState) => s.settings?.viewDepth ?? 1);

  const groups = useShallowEqualSelector(
    (s: RootState) => s.taglibrary?.groups ?? []
  );
  const workflowStages = useShallowEqualSelector(
    (s: RootState) => s.workflow?.stages ?? []
  );
  // Workflow tag tokens (the Kanban board axis); also the mutually-exclusive set
  // enforced on save, so applying one workflow status replaces any previous one.
  const workflowValues = useMemo(
    () => workflowStages.map((s) => s.value),
    [workflowStages]
  );
  // Enforce the per-file smart-tag invariants with the CURRENT (customizable)
  // workflow set — at most one rating, one workflow status, one quadrant,
  // one date tag, one period tag. Replaces the static normalizeSmartTags so
  // user-defined stage tokens are deduped too. Date-shape exclusivity is
  // time-independent, so this memo does not need to track the wall clock.
  const normalize = useCallback(
    (tags: string[]) =>
      withSinglePeriodTag(
        withSingleDateTag(
          withSingleQuadrant(
            withSingleFromValues(withSingleRating(tags), workflowValues)
          )
        )
      ),
    [workflowValues]
  );

  // Keyboard focus must also SCROLL: `<Row>` focuses with
  // `{ preventScroll: true }` and react-window only mounts visible rows, so
  // arrowing past the viewport left focus on an unmounted index — no visible
  // caret and no scrolling. These refs drive the imperative scrolls below.
  const listRef = useRef<ListImperativeAPI | null>(null);
  const gridRef = useRef<GridImperativeAPI | null>(null);

  // NOTE: an earlier version bumped a `mapiqueVersion` counter on every
  // `geoByName` change and used it as `<MapiqueView key=...>` to force a full
  // remount. That rebuilt the Leaflet map (tiles reload, view reset) on every
  // add/remove-tag — a jarring "page refresh". The `key` prop and the counter
  // are gone; MapiqueView renders from props and drops a stale `activeEntry`
  // when the entry leaves `entries` (P2-5: it does NOT bump its own render).
  // Thumbnail data-URL cache (path|mtime -> url). Survives row unmount during
  // scroll so re-mounts don't re-read from disk; cleared on directory change
  // and bounded at the write site (`THUMB_CACHE_LIMIT` in ThumbIcon) so a long
  // photo scroll can't retain every image for the session.
  const thumbCache = useRef(new Map<string, string>());
  useEffect(() => {
    thumbCache.current.clear();
  }, [currentDirectoryPath]);
  const { notice, setNotice, showNotice } = useFileListNotice();
  const {
    renameTarget,
    setRenameTarget,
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
  } = useFileListDialogs({ io: { renameEntry }, showNotice });
  const systemClipboard = useMemo(
    () => ({
      writeFiles: ipcApi.writeClipboardFiles,
      hasFiles: ipcApi.hasClipboardFiles,
      importFiles: ipcApi.importClipboardFiles,
    }),
    []
  );
  const handleSystemClipboardError = useCallback(
    (operation: 'copy' | 'paste', error: unknown) => {
      const detail = error instanceof Error ? error.message : String(error);
      showNotice(
        t(
          operation === 'copy'
            ? 'systemClipboardCopyFailed'
            : 'systemClipboardPasteFailed',
          { error: detail }
        ),
        'warning'
      );
    },
    [showNotice, t]
  );
  const handleSystemClipboardImported = useCallback(
    async (
      destDir: string,
      outcome: {
        sourceCount: number;
        result: ImportExternalResult;
      }
    ) => {
      const { copied } = outcome.result;
      if (copied > 0) {
        refreshTree(destDir);
        await refresh();
      }
      const notices = importOutcomeNotices({ ...outcome.result, dropped: outcome.sourceCount }, t);
      if (notices.length) {
        showNotice(notices.map(({ message }) => message).join(' '), copied ? 'warning' : 'error');
      } else if (copied > 0) {
        showNotice(t('importedItems', { count: copied }), 'success');
      }
    },
    [refresh, refreshTree, showNotice, t]
  );
  const {
    clipboardEntry,
    clipboardEntries,
    hasSystemClipboardFiles,
    copyToClipboard,
    pasteFromClipboard,
    refreshSystemClipboard,
  } = useFileListClipboard({
    io: { copyEntry },
    copySuffix: t('copySuffix'),
    showNotice,
    systemClipboard,
    onSystemClipboardError: handleSystemClipboardError,
    onSystemClipboardImported: handleSystemClipboardImported,
  });
  const handleRecoverSidecar = useSidecarRecovery({ refresh, showNotice, t, workflowValues });
  // Context menu: entry === null means a right-click on blank space.
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    entry: DirEntry | null;
  } | null>(null);
  // Probe only for a visible menu; paste itself re-reads the current list in
  // main, so a later Explorer Copy can never be hidden by stale menu state.
  useEffect(() => {
    if (ctxMenu) void refreshSystemClipboard();
  }, [ctxMenu, refreshSystemClipboard]);
  // Per-tag context menu (right-click a tag chip on a row): remove that tag.
  const [tagCtx, setTagCtx] = useState<{
    x: number;
    y: number;
    entry: DirEntry;
    tag: string;
  } | null>(null);
  // The main file-list container needs to be focusable so it can receive the
  // Delete key when the user has selected entries. Child cards/rows also get
  // tabIndex={-1} so their keydown events bubble here.
  const containerRef = useRef<HTMLDivElement | null>(null);

  const { visible, resolveEntry, entryIndex, getMediaEntries } = useVisibleEntries({
    entries,
    tagsByName,
    activeTag,
    gallery: viewMode === 'gallery',
  });

  // The graph explores the current location/depth before the global tag
  // filter. Its lookup likewise includes files hidden from the list, so a
  // graph detail can still open them after an explicit list filter.
  const knowledgeGraph = useMemo(() => {
    if (visible === entries) return { entries, resolveEntry };
    let byPath: Map<string, DirEntry> | undefined;
    return { entries, resolveEntry: (path: string) => {
      if (!byPath) {
        byPath = new Map();
        for (const item of entries) byPath.set(item.path, item);
      }
      return byPath.get(path);
    } };
  }, [entries, visible, resolveEntry]);

  // Selection + keyboard focus (P0-3 / H.23 P1-1) live in
  // ./file-list/useFileListSelection: the Set is mutated in place, a tick
  // counter drives the memos, and `ensureTrayVisible` keeps selectRow's
  // identity-churn timing identical to the previous inline implementation.
  const ensureTrayVisible = useCallback(() => {
    if (!trayVisible) dispatch(setTrayVisible(true));
  }, [trayVisible, dispatch]);
  const {
    selectedPathsRef,
    bumpSelection,
    setSelected,
    isSelected,
    subscribeSelection,
    selectedEntries,
    selectAllState,
    selectAll,
    toggleSelectAll,
    clearSelection,
    selectRow,
    focusIndex,
    setFocusIndex,
    focusStore,
  } = useFileListSelection({
    visible, currentDirectoryPath, ensureTrayVisible, entryIndex,
    virtualized: viewMode === 'list' || viewMode === 'grid' || viewMode === 'gallery',
  });

  // A folder remembered as workbench whose share is gone shows its files again
  // and remembers that: `null` means the location was found to take part in no
  // share. While the answer is on its way (`undefined`) the view is kept.
  useEffect(() => {
    if (viewMode === 'workbench' && shareRole === null) setViewMode('list');
  }, [viewMode, shareRole, setViewMode]);

  // Entering the workbench drops the selection: the rows are out of sight then,
  // and the toolbar must not act on files the user cannot see.
  const changeView = useCallback(
    (mode: ViewMode) => {
      if (mode === 'workbench') clearSelection();
      setViewMode(mode);
    },
    [clearSelection, setViewMode]
  );

  const handleSelectForGallery = useCallback(
    (entry: DirEntry, mods: { shift: boolean; toggle: boolean }) => {
      // P1-1: index is resolved by path (mirrors how list/grid Rows already
      // pass their own index); the same `selectRow` that powers Row clicks
      // now also powers GalleryView tile clicks, so Shift range / Ctrl
      // toggle behave identically across perspectives. `entryIndex` is the
      // O(1) path → index map built next to `visibleByPath` in
      // ./file-list/useVisibleEntries.
      const index = entryIndex(entry.path);
      if (index >= 0) selectRow(index, mods);
    },
    [entryIndex, selectRow]
  );

  // Actions and registry only: a tab switch must not re-render the file list
  // (it stays mounted, hidden, while an extension view is open).
  const { openWithExtension, registry, userDefaults, enabledOverrides } =
    useExtensionActions();
  const newExcalidraw = useNewExcalidraw();
  const newDrawio = useNewDrawio();

  const {
    lightboxEntry,
    setLightboxEntry,
    lightboxFallbackPlaylist,
    handleOpen,
  } = useFileListOpenEntry({
    navigateTo,
    extension: { openWithExtension, registry, userDefaults, enabledOverrides },
    openNative,
    showNotice,
  });

  // Images open in the lightbox rather than an extension tab, so this is the
  // "opened a file" milestone for them (getting-started checklist, docs/10 §18).
  useEffect(() => {
    if (lightboxEntry) dispatch(markMilestone('open-file'));
  }, [dispatch, lightboxEntry]);

  // P0-1d wire-up: deps bag for `useListCommands`, assembled by
  // ./file-list/useCommandsDeps. `useStableBag` compares the bag's own fields,
  // so no hand-maintained dependency array can drift; a missing required field
  // is a type error, and unchanged fields keep `commands` reference-stable.
  const commandsDeps = useCommandsDeps({
    io: {
      moveEntry,
      deleteEntry,
      createFolder,
      createFile,
      createTaggedEntry,
    },
    tagMeta: { save, saveMany, tagsByName, descByName, normalize },
    selection: {
      selectedEntries,
      setSelected,
      clearSelection,
      selectedPathsRef,
      bumpSelection,
    },
    ui: {
      showNotice,
      setPackageOpen,
      setCreateKind,
      setCreateWithTag,
      createWithTag,
    },
    location: {
      currentLocation,
      currentDirectoryPath,
      deleteToTrash,
      refresh,
      refreshTree,
    },
    factories: { newExcalidraw, newDrawio },
  });
  const commands = useListCommands(commandsDeps);

  // handleDelete + handleMove moved to `useListCommands` (P0-1d).

  const handleCreateConfirm = (name: string) => {
    const kind = createKind;
    setCreateKind(null);
    if (!kind || !name) return;
    // H.39: in task perspective (Gantt/Kanban/Matrix), auto-tag new
    // files/folders with a today-period tag so they appear on the Gantt
    // timeline (or in the "No schedule" tray for Kanban/Matrix) without
    // requiring an extra drag step.
    if (viewMode === 'task') {
      const today = todayKey();
      const tag = periodTagFromRange({ startKey: today, endKey: today });
      void createTaggedEntry(kind, name, tag);
    } else {
      void commands.handleCreate(kind, name);
    }
  };

  // OS-file drag-and-drop lives in ./file-list/useExternalFileDrop: the
  // native FILE drop target plus the copy-into-current-directory fallback
  // (task view stamps a today-period tag so the import reaches the Gantt
  // timeline). The hook's useDrop deps match the pre-extraction array.
  const { isFileOver, nativeDropRef } = useExternalFileDrop({
    viewMode,
    currentDirectoryPath,
    readOnly: !!currentLocation?.isReadOnly,
    importExternalFiles,
    showNotice,
    t,
  });

  // Tag / geo / date sidecar writes live in
  // ./file-list/useFileListTagActions: read-only gate + failure surfacing per
  // handler, with the dependency arrays of the pre-extraction inline callbacks
  // (so cellData's reference stability is unchanged).
  const tagActions = useFileListTagActions({
    currentLocation,
    tagsByName,
    descByName,
    normalize,
    save,
    saveMany,
    showNotice,
  });
  const {
    handleMoveToColumn,
    handleGpsFound,
    handleSetGeo,
    handleClearGeo,
    handleAddTag,
    handleRemoveTag,
  } = tagActions;

  // H.23 keyboard navigation lives in ./file-list/keyboard.ts: one attachment
  // point (the outer container's `onKeyDown`), input-like targets skipped, and
  // keys resolved through the user-configurable bindings map. Shift-range stays
  // inside the navigate cases; Delete runs before the empty-list guard.
  const handleKeyDown = createKeyDownHandler({
    keybindings,
    visible,
    focusIndex,
    setFocusIndex,
    selectRow,
    clearSelection,
    selectedPathsRef,
    onOpen: handleOpen,
    onStartInlineRename: viewMode === 'gallery' ? setRenameTarget : startInlineRename,
    selectAll,
    onDeleteSelected: commands.handleDeleteSelected,
    showNotice,
    noRowToRename: t('noRowToRename'),
    canGoBack,
    goBack,
    viewMode,
    setViewMode,
    // While the lightbox is open it owns the keyboard (see isWithinDialog).
    modalOpen: lightboxEntry !== null,
  });

  // react-window v2 already wraps `rowComponent`/`cellComponent` in its OWN
  // internal `memo(...)` with a shallow comparator, keyed on the component
  // reference. Two consequences:
  //   1. We pass `Row`/`GridCell` directly (module-scope, stable refs). An
  //      earlier version wrapped them in `React.memo(...)` *inside the render
  //      body*; that minted a fresh memo type every render, which made
  //      react-window rebuild its internal memo and unmount+remount every
  //      visible row/cell on each parent render.
  //   2. Our job is therefore just to keep `cellData` field identities stable
  //      (handlers via `useCallback`, immutable maps via `useMemo`) so
  //      react-window's shallow compare short-circuits to "no change" on
  //      unrelated renders. Mounted cells subscribe to their own selection.
  const {
    onClickTag,
    onTagContextMenu,
    onContextEntry,
    onCreateTagged,
    onMoreFileActions: handleMoreFileActions,
  } = useFileListCellActions({
    activeTag,
    setActiveTag,
    setTagCtx,
    setCtxMenu,
    setCreateWithTag,
  });

  // One handler bag, shared verbatim by the list rows and the grid cells, so
  // both views behave identically (selection, tagging, context menus). After
  // P0-1d the IO-bound handlers come from `commands`; P2-10 replaces the
  // 39-entry hand-maintained `useMemo` dependency array with `useStableBag`,
  // which compares the bag's own fields (every value below is reference-stable)
  // so react-window v2's per-row shallow compare short-circuits to "no change"
  // while no real input changed — and a new field can never be forgotten.
  // P0-2 / P0-4: the shared cell bag is assembled by
  // ./file-list/useFileListCellData. Every value is reference-stable, so
  // react-window v2's per-row shallow memo short-circuits unrelated parent
  // renders; `selectedPaths` stays the live, mutated-in-place Set.
  const thumbSize = Math.min(ROW_THUMB_SIZE, Math.max(24, rowHeight - 8));
  const hasTray = selectedEntries.length > 0 && trayAppliesToView(viewMode);
  const { columnWidths, hiddenColumns, compact, maxTrayWidth } = useListSpace(
    containerRef, viewMode === 'list', {
      columnWidths: preferredWidths,
      hiddenColumns: preferredHidden,
      thumbSize, trayWidth, showTray: trayVisible && hasTray,
    }
  );
  const trayProps = {
    selectedEntries,
    thumbCache: thumbCache.current,
    readOnly: !!currentLocation?.isReadOnly,
    width: trayWidth,
    handleOpen,
    onDelete: commands.handleDelete,
    showNotice,
  };
  const cellData = useFileListCellData({
    visible,
    knowledgeGraph,
    thumbCache: thumbCache.current,
    tagsByName,
    descByName,
    activeTag,
    tagColors,
    groups,
    readOnly: !!currentLocation?.isReadOnly,
    t,
    onOpen: handleOpen,
    selection: {
      isSelected,
      subscribeSelection,
      onSelectRow: selectRow,
      selectedPaths: selectedPathsRef.current,
    },
    commands,
    tagActions,
    cellActions: {
      onClickTag,
      onTagContextMenu,
      onContextEntry,
      onCreateTagged,
      onMoreFileActions: handleMoreFileActions,
    },
    setters: {
      onCopy: (entry) =>
        copyToClipboard(
          entry,
          selectedPathsRef.current.has(entry.path) && selectedEntries.length > 1
            ? selectedEntries
            : undefined
        ),
      onRename: setRenameTarget,
    },
    lookups: { resolveEntry, entryIndex },
    layout: {
      columnWidths,
      hiddenColumns,
      recursiveRoot: viewDepth > 1 ? currentDirectoryPath : undefined,
      listZebra,
      listDateFormat,
      focusStore,
    },
    inlineRename: {
      inlineRenameEntry,
      startInlineRename,
      cancelInlineRename,
      commitInlineRename,
    },
  });

  const {
    gridContainerRef,
    gridRowHeight,
    gridColumns,
    gridColumnWidth,
    gridViewport,
    scrollToIndex,
  } = useFileListLayout({
    viewMode,
    entrySize,
    focusIndex,
    visibleCount: visible.length,
    listRef,
    gridRef,
  });

  useSearchResultReveal({
    reveal, loading, error, entries, entryIndex, viewMode, focusIndex, selectRow,
    truncated: flatTruncated || recursiveTruncated,
    scrollToIndex, containerRef, showNotice, t,
  });

  return (
    <Box
      ref={(node: HTMLDivElement | null) => {
        nativeDropRef(node);
        containerRef.current = node;
      }}
      data-testid="file-list"
      tabIndex={-1}
      onMouseDown={(event) => {
        if (!shouldFocusFileListContainer(event.target)) return;
        containerRef.current?.focus();
      }}
      onKeyDown={handleKeyDown}
      onContextMenu={(e) => {
        e.preventDefault();
        setCtxMenu({ x: e.clientX, y: e.clientY, entry: null });
      }}
      sx={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        position: 'relative',
        isolation: 'isolate',
        outline: 'none',
      }}
    >
      <FolderBackground url={backgroundUrl} />
      <FileListBanners
        isFileOver={isFileOver}
        importProgress={importProgress}
        sidecarIssues={sidecarIssues}
        readOnly={!!currentLocation?.isReadOnly}
        onNavigate={navigateTo}
        onRecover={handleRecoverSidecar}
        recursiveTruncated={recursiveTruncated}
        flatTruncated={flatTruncated}
        t={t}
        language={i18n.language}
      />

      <FileListHeader
        sort={sort}
        setSort={setSort}
        sortKeys={SORT_KEYS}
        viewMode={viewMode}
        setViewMode={changeView}
        workbench={Boolean(shareRole)}
        entrySize={entrySize}
        setEntrySize={setEntrySize}
        minEntrySize={MIN_ENTRY_SIZE}
        maxEntrySize={MAX_ENTRY_SIZE}
        entrySizeStep={ENTRY_SIZE_STEP}
        // H.23 P1-3 row-density preset (compact / normal / comfortable).
        listRowDensity={listRowDensity}
        onChangeListRowDensity={handleChangeListRowDensity}
        // Bulk commands consume selectedEntries, so the primary count must
        // describe that same visible set. Selections hidden by the active
        // filter remain intact but are called out separately, never silently
        // included in delete/move/package operations.
        selectedCount={selectedEntries.length}
        hiddenSelectedCount={Math.max(
          0,
          selectedPathsRef.current.size - selectedEntries.length
        )}
        onClearSelection={clearSelection}
        // H.23 P2-1 zebra toggle.
        listZebra={listZebra}
        onToggleListZebra={onToggleListZebra}
        // H.23 P2-3 date format toggle.
        listDateFormat={listDateFormat}
        onToggleListDateFormat={onToggleListDateFormat}
        // Gallery tag overlay toggle.
        galleryShowTags={galleryShowTags}
        onToggleGalleryShowTags={onToggleGalleryShowTags}
      />

      {workbench && currentLocation ? (
        <ShareBoard location={currentLocation} />
      ) : loading && entries.length === 0 ? (
        <Stack sx={{ py: 6, alignItems: 'center' }}>
          <CircularProgress />
        </Stack>
      ) : error ? (
        <Stack sx={{ p: 2 }}>
          <Alert severity="error">{error}</Alert>
        </Stack>
      ) : visible.length === 0 && (viewMode === 'list' || viewMode === 'grid') ? (
        <Stack sx={{ py: 6, alignItems: 'center' }}>
          <Typography color="text.secondary">
            {entries.length === 0 ? t('empty') : t('noMatchingTag')}
          </Typography>
        </Stack>
      ) : (
        <Box sx={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'row', overflow: 'hidden' }}>
          <Box ref={gridContainerRef} sx={{ flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden', position: 'relative', display: 'flex', flexDirection: 'column' }}>
            {/* List-view column header (tri-state select-all + 5 column
                captions). Mirrors the Row layout so labels align with cells.
                Rendered only when the list view is active. */}
            {viewMode === 'list' ? (
              <RowColumnLabels
                selectAllState={selectAllState}
                onToggleSelectAll={toggleSelectAll}
                disabled={visible.length === 0}
                thumbSize={thumbSize}
                preferredHidden={preferredHidden}
                endAction={compact && hasTray ? <CompactFileListTray {...trayProps} /> : null}
                // H.23 P1-2: pass `sort / setSort` down so the column header
                // is a Button-driven sort UI in addition to the auxiliary
                // `Sort` menu at the top of the toolbar.
                sort={sort}
                setSort={setSort}
                // H.23 P1-5: column-width + visibility plumbing (persisted
                // widths + hidden-column list, plus the dispatchers the resize
                // handle and right-click menu call). The bounds live in
                // `file-list-header/column-width.ts`; the persisted clamp
                // runs in `handleColumnWidth` above, not inside the strip.
                columnWidths={columnWidths}
                hiddenColumns={hiddenColumns}
                // P2-2: reuse the stable handlers + captions instead of inline
                // closures/literals; `RowColumnLabels` is memoized, so fresh
                // identities here would re-render the whole header strip on
                // every selection tick.
                setColumnWidth={handleColumnWidth}
                toggleColumn={handleToggleColumn}
                labels={columnLabels}
              />
            ) : null}
            <FileListView
              viewMode={viewMode}
              data={cellData}
              selectedPaths={selectedPathsRef.current}
              entrySize={entrySize}
              rowHeight={rowHeight}
              gridRowHeight={gridRowHeight}
              gridColumns={gridColumns}
              gridColumnWidth={gridColumnWidth}
              gridViewport={gridViewport}
              listRef={listRef}
              gridRef={gridRef}
              stages={workflowStages}
              onMoveToColumn={handleMoveToColumn}
              onSelectGallery={handleSelectForGallery}
              setFocusIndex={setFocusIndex}
              onDeleteSelected={commands.handleDeleteSelected}
              geoByName={geoByName}
              mapProvider={mapProvider}
              mapTileUrl={mapTileUrl}
              loading={loading}
              galleryShowTags={galleryShowTags}
              onGpsFound={handleGpsFound}
              onSetGeo={handleSetGeo}
              onClearGeo={handleClearGeo}
              onAddTag={handleAddTag}
              onRemoveTag={handleRemoveTag}
              onBackToList={() => setViewMode('list')}
            />

            {!compact && !trayVisible && hasTray && (
              <FileListTrayRevealButton t={t} />
            )}
          </Box>

          {!compact && trayVisible && hasTray && (
            <FileListTray {...trayProps} maxWidth={maxTrayWidth} />
          )}
        </Box>
      )}

      <FileListDialogs
        t={t}
        renameTarget={renameTarget}
        createKind={createKind}
        createWithTag={createWithTag}
        packageOpen={packageOpen}
        packageDefaultName={basename(currentDirectoryPath) || 'archive'}
        onRenameConfirm={handleRenameConfirm}
        onRenameClose={() => setRenameTarget(null)}
        onCreateConfirm={handleCreateConfirm}
        onCreateClose={() => setCreateKind(null)}
        onCreateWithTagConfirm={commands.handleCreateTagged}
        onCreateWithTagClose={() => setCreateWithTag(null)}
        onPackageConfirm={commands.handlePackageConfirm}
        onPackageClose={() => setPackageOpen(false)}
      />

      <FileListNoticeSnackbar
        notice={notice}
        onClose={() => setNotice(null)}
        showNotice={showNotice}
        t={t}
      />

      <FileListEntryContextMenu
        ctx={ctxMenu}
        onClose={() => setCtxMenu(null)}
        selectedEntries={selectedEntries}
        selectedPathsRef={selectedPathsRef}
        tagsByName={tagsByName}
        thumbCache={thumbCache}
        showNotice={showNotice}
        setCreateKind={setCreateKind}
        setPackageOpen={setPackageOpen}
          clipboardEntry={clipboardEntry}
          clipboardEntries={clipboardEntries}
          canPaste={clipboardEntry !== null || hasSystemClipboardFiles}
        copyToClipboard={copyToClipboard}
        pasteFromClipboard={pasteFromClipboard}
        setRenameTarget={setRenameTarget}
        refresh={refresh}
        visible={visible}
        commands={commands}
        handleOpen={handleOpen}
        setViewMode={setViewMode}
        onAddTag={handleAddTag}
        onRemoveTag={handleRemoveTag}
        onFolderBackgroundChange={reloadFolderBackground}
        userCommands={userCommands}
      />

      {/* Per-tag context menu: right-click a row's tag chip → remove that tag. */}
      <TagChipContextMenu
        ctx={tagCtx}
        readOnly={!!currentLocation?.isReadOnly}
        onClose={() => setTagCtx(null)}
        onRemoveTag={commands.removeTagFromEntry}
        // H.23 P2-5 bulk variant — when the right-clicked chip's row is part
        // of a multi-selection, also offer "Remove from N files". The handler
        // uses `commands.removeTagFromMany` (single saveMany round-trip).
        isInBulkContext={(e) =>
          selectedPathsRef.current.has(e.path) && selectedEntries.length > 1
        }
        selectedEntries={selectedEntries}
        onRemoveTagFromMany={(entries, tag) =>
          commands.removeTagFromMany(entries, tag)
        }
        showError={(msg) => showNotice(msg)}
      />
      {/* Full-screen media lightbox for double-clicking media in list/grid. */}
      {lightboxEntry && (
        <FileListLightbox
          entry={lightboxEntry}
          playlist={getMediaEntries()}
          fallbackPlaylist={lightboxFallbackPlaylist}
          thumbCache={thumbCache.current}
          onClose={() => setLightboxEntry(null)}
        />
      )}
    </Box>
  );
}

/**
 * `FileList` takes no props, so `memo` means exactly one thing: a re-render
 * of its parent — MainLayout re-renders on every switch of the extension
 * panel's tabs, while the list stays mounted (hidden) — no longer re-renders
 * the list. Its context and store subscriptions still update it as before.
 */
export default memo(FileList);
