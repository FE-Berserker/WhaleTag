import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';
import { List as VirtualTreeList } from 'react-window';
import { Box, Typography } from '@mui/material';

import { RootState } from '-/reducers';
import { useCurrentLocationContext } from '-/hooks/CurrentLocationContextProvider';
import { useDirectoryUI } from '-/hooks/DirectoryContentContextProvider';
import { useIOActionsContext } from '-/hooks/IOActionsContextProvider';
import { useExtensionContext } from '-/hooks/ExtensionContextProvider';
import { useConfirm } from '-/components/ConfirmDialogProvider';
import { COLUMN_HEADER_HEIGHT } from '-/theme';
import {
  buildTreeRows,
  type TreeErrorNode,
  type TreeFileNode,
  type TreeFolderNode,
  type TreeNode,
} from '-/domain/directory-tree-rows';
import { normPath } from './directory-tree-refresh';
import { useDirectoryTreeModel } from './useDirectoryTreeModel';
import { TREE_ROW_HEIGHT, TreeRow } from './directory-tree/TreeRow';
import {
  TreeErrorRow,
  TreeFileRow,
  TreeFolderRow,
} from './directory-tree/TreeRows';
import { TreeDialogs } from './directory-tree/TreeDialogs';
import {
  TreeEmptyAreaMenu,
  TreeEntryMenu,
} from './directory-tree/TreeMenus';
import { TreeNotice } from './directory-tree/TreeNotice';
import { useDirectoryTreeActions } from './directory-tree/useDirectoryTreeActions';
import { useTreeContextMenus } from './directory-tree/useTreeContextMenus';

// The tree is assembled from co-located modules under ./directory-tree/: the
// row components, the two context menus, the prompts and the notice, and the
// entry actions behind them. This file keeps the model wiring, the flattened
// row list and the layout.

/**
 * Lazy folder tree for the active location. Folders load their children on
 * first expand; navigating elsewhere (file list, breadcrumb, back/forward)
 * auto-expands the ancestor chain so the current directory stays visible.
 * Expansion state, cached listings and everything that keeps them in sync
 * with the file list live in `useDirectoryTreeModel`.
 */
export default function DirectoryTree({ embedded = false }: { embedded?: boolean } = {}) {
  const { t } = useTranslation();
  const { currentLocation, currentDirectoryPath, navigateTo } =
    useCurrentLocationContext();
  const { createFolder, createFile, deleteEntry } = useIOActionsContext();
  const { refresh } = useDirectoryUI();
  const { openEntryInTab, activeView } = useExtensionContext();
  const confirm = useConfirm();
  // Always list files in the tree so they can be double-clicked to open (and
  // dragged into an editor). The tree is virtualized, so a directory full of
  // files stays cheap to render.
  const showFiles = true;
  const showHiddenFiles = useSelector(
    (s: RootState) => s.settings?.showHiddenFiles ?? false
  );
  const deleteToTrash = useSelector(
    (s: RootState) => s.settings?.deleteToTrash ?? true
  );

  const {
    expanded,
    childrenByPath,
    childrenError,
    loading,
    toggle,
    reloadChildren,
    relocate,
  } = useDirectoryTreeModel({
    locationId: currentLocation?.id,
    rootPath: currentLocation?.path,
    currentDirectoryPath,
  });
  const { rootRef, ctxMenu, setCtxMenu, emptyCtxMenu, setEmptyCtxMenu } =
    useTreeContextMenus();
  const [createKind, setCreateKind] = useState<{
    kind: 'folder' | 'file';
    parent: string;
  } | null>(null);
  // Rename target (right-click a folder → Rename). Holds the path being renamed.
  const [renameTarget, setRenameTarget] = useState<string | null>(null);
  const {
    notice,
    setNotice,
    handleCopyPath,
    handlePackage,
    handleDelete,
    handleRenameConfirm,
    handleCreate,
  } = useDirectoryTreeActions({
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
    closeEntryMenu: () => setCtxMenu(null),
  });

  // L12: flatten the expanded tree (depth-first) into a visible-node list so it
  // can be rendered by a virtualized List — a fully-expanded big subtree used
  // to mount a ListItemButton per node (thousands for a repo's node_modules).
  // The row-shape rules live in `-/domain/directory-tree-rows` so they can be
  // unit-tested without mounting the tree.
  //
  // Declared before the `!currentLocation` early return: a hook after a
  // conditional return violates the Rules of Hooks and crashes when the last
  // location is removed (hooks count changes between renders).
  const visibleNodes = useMemo(() => {
    if (!currentLocation) return [] as TreeNode[];
    return buildTreeRows({
      rootName: currentLocation.name,
      rootPath: currentLocation.path,
      expanded,
      childrenByPath,
      childrenError,
      showFiles,
      showHiddenFiles,
    });
  }, [
    currentLocation,
    expanded,
    childrenByPath,
    childrenError,
    showFiles,
    showHiddenFiles,
  ]);

  if (!currentLocation) return null;

  // Right-click on a row: the empty-area menu gives way to the entry menu.
  const openEntryMenu = (
    x: number,
    y: number,
    path: string,
    isDirectory: boolean
  ) => {
    setEmptyCtxMenu(null);
    setCtxMenu({ x, y, path, isDirectory });
  };

  return (
    <Box
      ref={rootRef}
      sx={{
        width: embedded ? '100%' : 240,
        flexShrink: 0,
        borderRight: embedded ? 0 : 1,
        borderColor: 'divider',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        ...(embedded ? { height: '100%' } : {}),
      }}
    >
      {embedded ? null : (
        <Box
          sx={{
            minHeight: COLUMN_HEADER_HEIGHT,
            px: 1.5,
            py: 0,
            flexShrink: 0,
            borderBottom: 1,
            borderColor: 'divider',
            display: 'flex',
            alignItems: 'center',
          }}
        >
          <Typography variant="overline" color="text.secondary">
            {t('folders')}
          </Typography>
        </Box>
      )}
      <Box
        sx={{ flex: 1, overflow: 'hidden', py: 0.5 }}
        onContextMenu={(e) => {
          // Only fire on the empty area, not when the right-click lands on a
          // folder row (rows have their own context menu).
          if ((e.target as HTMLElement).closest('[data-tree-row]')) return;
          e.preventDefault();
          setCtxMenu(null); // close the per-folder menu if open
          setEmptyCtxMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        {currentLocation ? (
          <VirtualTreeList
            rowCount={visibleNodes.length}
            rowHeight={TREE_ROW_HEIGHT}
            rowComponent={TreeRow}
            // react-window v2's `rowProps` type is derived from the row
            // component's full props and then demands the reserved `index`/
            // `style` it actually injects itself — so the bag we pass (the
            // remaining, non-reserved props) needs this cast. The contents
            // are typed: nodes is TreeNode[], the renderers take the typed
            // node variants.
            rowProps={
              /* eslint-disable @typescript-eslint/no-explicit-any -- react-window v2 derives `rowProps` from the row component's FULL props and then demands the reserved `index`/`style` it injects itself; the bag we pass is everything else (see the comment above) */
              {
                nodes: visibleNodes,
                renderFolder: (n: TreeFolderNode) => (
                  <TreeFolderRow
                    key={n.path}
                    name={n.name}
                    path={n.path}
                    depth={n.depth}
                    isExpanded={expanded.has(n.path)}
                    isCurrent={
                      normPath(n.path) === normPath(currentDirectoryPath)
                    }
                    isLoading={
                      loading.has(n.path) &&
                      childrenByPath.get(n.path) === undefined
                    }
                    entries={childrenByPath.get(n.path)}
                    showFiles={showFiles}
                    showHiddenFiles={showHiddenFiles}
                    // File rows always exist now (double-click to open), so the
                    // "drag into editor" hint applies whenever an editor is open.
                    title={activeView ? t('dragIntoEditor') : undefined}
                    onOpen={() => {
                      // The row toggles itself when it is collapsed.
                      navigateTo(n.path);
                    }}
                    onToggle={() => toggle(n.path)}
                    onContextMenu={(x, y) => openEntryMenu(x, y, n.path, true)}
                  />
                ),
                renderFile: (n: TreeFileNode) => (
                  <TreeFileRow
                    key={n.entry.path}
                    entry={n.entry}
                    depth={n.depth}
                    title={t('dragIntoEditor')}
                    onOpen={(entry) => {
                      void openEntryInTab(entry);
                    }}
                    onContextMenu={(x, y) =>
                      openEntryMenu(x, y, n.entry.path, false)
                    }
                  />
                ),
                renderError: (n: TreeErrorNode) => (
                  <TreeErrorRow
                    key={`error:${n.path}`}
                    node={n}
                    onRetry={reloadChildren}
                  />
                ),
              } as any
              /* eslint-enable @typescript-eslint/no-explicit-any */
            }
            style={{ height: '100%' }}
          />
        ) : null}
      </Box>

      <TreeEntryMenu
        menu={ctxMenu}
        onClose={() => setCtxMenu(null)}
        t={t}
        currentLocation={currentLocation}
        navigateTo={navigateTo}
        openEntryInTab={openEntryInTab}
        onCopyPath={handleCopyPath}
        onCreate={setCreateKind}
        onPackage={(dirPath) => {
          void handlePackage(dirPath);
        }}
        onRename={setRenameTarget}
        onDelete={(dirPath) => {
          void handleDelete(dirPath);
        }}
      />

      <TreeEmptyAreaMenu
        menu={emptyCtxMenu}
        onClose={() => setEmptyCtxMenu(null)}
        t={t}
        currentLocation={currentLocation}
        currentDirectoryPath={currentDirectoryPath}
        onCreate={setCreateKind}
      />

      <TreeDialogs
        t={t}
        createKind={createKind}
        renameTarget={renameTarget}
        onConfirmCreate={handleCreate}
        onCreateClose={() => setCreateKind(null)}
        onConfirmRename={handleRenameConfirm}
        onRenameClose={() => setRenameTarget(null)}
      />

      <TreeNotice notice={notice} onClose={() => setNotice(null)} />
    </Box>
  );
}
