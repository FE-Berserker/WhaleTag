import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Backdrop,
  Box,
  Button,
  CircularProgress,
  Snackbar,
  Typography,
  useTheme,
} from '@mui/material';
import ReactECharts from 'echarts-for-react';
// On-demand echarts instance (Treemap + Sunburst + 5 components + Canvas +
// SVG renderers). Replaces `import * as echarts from 'echarts'` which
// pulled the full UMD distribution (~1 MB).
import { echarts } from '../services/echarts-setup';

import { buildTree, type FilterMode } from '../domain/folderviz';
import { useCurrentLocationContext } from '-/hooks/CurrentLocationContextProvider';
import {
  useDirectoryContent,
  useDirectoryUI,
} from '-/hooks/DirectoryContentContextProvider';
import { useSelector } from 'react-redux';
import type { RootState } from '-/reducers';
import type { FileCellData } from '-/components/file-cell';
import FolderVizNodeMenu from './folder-viz/FolderVizNodeMenu';
import FolderVizToolbar from './folder-viz/FolderVizToolbar';
import { buildChartOption } from './folder-viz/chart-option';
import { buildEchartsData, collectSearchHits } from './folder-viz/chart-data';
import { useFolderVizExport } from './folder-viz/useFolderVizExport';
import { useFolderVizNodeActions } from './folder-viz/useFolderVizNodeActions';
import { useFolderVizPrefs } from './folder-viz/useFolderVizPrefs';
import { useHiddenFilesInFolders } from './folder-viz/useHiddenFilesInFolders';

interface FolderVizViewProps {
  /** The shared per-cell handler bag from FileList. */
  data: FileCellData;
}

/**
 * FolderViz perspective: visualize the directory structure of the current
 * location using ECharts tree/radial/treemap/sunburst charts.
 *
 * This file owns the state and the wiring only; the pieces live in
 * [folder-viz/](./folder-viz/): per-location prefs, tree → series data →
 * option projection, the per-folder hidden-files set, node actions, export,
 * and the toolbar / node-menu components.
 */
export default function FolderVizView({ data }: FolderVizViewProps) {
  const { onOpen, t, readOnly } = data;
  const { currentDirectoryPath, currentLocation, navigateTo } =
    useCurrentLocationContext();
  const theme = useTheme();
  const chartRef = useRef<ReactECharts>(null);

  const [vizType, setVizType] = useFolderVizPrefs(currentLocation?.id);
  // H.24 R4: depth comes from the global `viewDepth` setting. `maxDepth` is
  // debounced so both the Provider scan and chart projection settle together.
  const viewDepth = useSelector((s: RootState) => s.settings?.viewDepth ?? 1);
  const [maxDepth, setMaxDepth] = useState(viewDepth);
  // DirectoryContentProvider already owns this recursive scan (including depth
  // debounce, loading/error and refresh). Reuse it instead of issuing a second
  // IPC scan for every filter toggle.
  const { entries } = useDirectoryContent();
  const { loading, error, refresh } = useDirectoryUI();
  // In-tree search box (plan §H.20 B). Raw input drives the TextField;
  // `deferredQuery` feeds the option-decorating useMemo so a fast typist
  // doesn't stall the chart at every keystroke.
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  // Mode filter (plan §H.20 F): 'all' | 'dir' | 'file'. This is now a pure
  // projection of Provider entries, never another filesystem request.
  const [filterMode, setFilterMode] = useState<FilterMode>('all');

  const tree = useMemo(
    () =>
      currentDirectoryPath
        ? buildTree(currentDirectoryPath, entries, {
            maxDepth,
            filter: filterMode,
          })
        : null,
    [currentDirectoryPath, entries, maxDepth, filterMode]
  );
  const entriesByPath = useMemo(
    () => new Map(entries.map((entry) => [entry.path, entry])),
    [entries]
  );
  const { hiddenFilesInFolders, toggleFolderFiles, expandAllFiles, collapseAllFiles } =
    useHiddenFilesInFolders(tree);

  // H.24 R4: debounce the global `viewDepth` into `maxDepth` so the recursive
  // `listDirectoryRecursive` IPC fires once per settled value, not per tick.
  useEffect(() => {
    if (viewDepth === maxDepth) return;
    const t = setTimeout(() => setMaxDepth(viewDepth), 200);
    return () => clearTimeout(t);
  }, [viewDepth, maxDepth]);

  const searchHits = useMemo(
    () => collectSearchHits(tree, deferredQuery),
    [tree, deferredQuery]
  );

  const echartsData = useMemo(
    () =>
      buildEchartsData({
        tree,
        vizType,
        searchHits,
        primaryColor: theme.palette.primary.main,
        hiddenFilesInFolders,
      }),
    [tree, vizType, searchHits, theme, hiddenFilesInFolders]
  );

  const option = useMemo(
    () =>
      buildChartOption({
        echartsData,
        vizType,
        maxDepth,
        t,
        textPrimary: theme.palette.text.primary,
        textSecondary: theme.palette.text.secondary,
      }),
    [echartsData, vizType, maxDepth, t, theme]
  );

  const {
    saving,
    exportError,
    handleSave,
    handleSaveAs,
    onCopyToClipboard,
    notice,
    setNotice,
  } = useFolderVizExport({
    chartRef,
    t,
    paperBackground: theme.palette.background.paper,
  });

  const {
    nodeCtx,
    closeNodeMenu,
    handleChartClick,
    handleNodeContextMenu,
    handleEnterDir,
    handleReveal,
    handleSetThumb,
    handleToggleFolderFiles,
    handleOpenFile,
    handleOpenWithDefaultApp,
  } = useFolderVizNodeActions({
    navigateTo,
    onOpen,
    entriesByPath,
    toggleFolderFiles,
    notify: setNotice,
  });

  const onEvents = useMemo(
    () => ({
      click: handleChartClick,
      contextmenu: handleNodeContextMenu,
    }),
    [handleChartClick, handleNodeContextMenu]
  );

  if (!currentDirectoryPath) {
    return (
      <Box
        data-testid="folderviz-view"
        sx={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      >
        <Typography color="text.secondary">{t('folderVizEmpty')}</Typography>
      </Box>
    );
  }

  return (
    <Box
      data-testid="folderviz-view"
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      sx={{
        height: '100%',
        width: '100%',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: 1,
        p: 1.5,
        overflow: 'hidden',
      }}
    >
      <FolderVizToolbar
        t={t}
        vizType={vizType}
        onVizTypeChange={setVizType}
        filterMode={filterMode}
        onFilterModeChange={setFilterMode}
        query={query}
        onQueryChange={setQuery}
        loading={loading}
        hasTree={tree !== null}
        hiddenCount={hiddenFilesInFolders.size}
        saving={saving}
        readOnly={readOnly}
        onExpandAllFiles={expandAllFiles}
        onCollapseAllFiles={collapseAllFiles}
        onRefresh={() => void refresh()}
        onCopyToClipboard={onCopyToClipboard}
        onSave={handleSave}
        onSaveAs={handleSaveAs}
      />

      {error ? (
        // Data-load failure: nothing to chart — show the error with a retry
        // (transient right-click errors go to the Snackbar instead and never
        // reach this branch).
        <Alert
          severity="error"
          sx={{ m: 2 }}
          action={
            <Button color="inherit" size="small" onClick={() => void refresh()}>
              {t('extRetry')}
            </Button>
          }
        >
          {error}
        </Alert>
      ) : (
        <Box tabIndex={-1} sx={{ flex: 1, minHeight: 0, position: 'relative' }}>
          <ReactECharts
            ref={chartRef}
            echarts={echarts}
            option={option}
            onEvents={onEvents}
            style={{ height: '100%', width: '100%' }}
            notMerge
            lazyUpdate
          />
          {/* Dim the (stale) chart while a fresh `listDirectoryRecursive`
              is in flight, so the user knows the next render is coming. The
              Backdrop's own CircularProgress is centered. (plan §H.20 C) */}
          <Backdrop
            open={loading}
            sx={{
              position: 'absolute',
              zIndex: (muiTheme) => muiTheme.zIndex.drawer + 1,
              bgcolor: 'action.disabledBackground',
            }}
          >
            <CircularProgress />
          </Backdrop>
        </Box>
      )}

      <FolderVizNodeMenu
        t={t}
        nodeCtx={nodeCtx}
        onClose={closeNodeMenu}
        hiddenFilesInFolders={hiddenFilesInFolders}
        readOnly={readOnly}
        onEnterDir={handleEnterDir}
        onToggleFolderFiles={handleToggleFolderFiles}
        onOpenFile={handleOpenFile}
        onOpenWithDefaultApp={handleOpenWithDefaultApp}
        onReveal={handleReveal}
        onSetThumb={handleSetThumb}
      />

      {/* P2-3: copy-to-clipboard notice + transient export-error toast.
          Kept as a Snackbar so a failed save/copy doesn't replace the chart
          (the chart-replace above is reserved for right-click menu errors). */}
      <Snackbar
        open={notice !== null || exportError !== null}
        autoHideDuration={2400}
        onClose={() => {
          setNotice(null);
        }}
        message={notice ?? exportError ?? ''}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      />
    </Box>
  );
}
