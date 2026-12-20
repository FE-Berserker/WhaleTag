import { useDeferredValue, useMemo, useRef, useState } from 'react';
import { Box, Snackbar, useTheme } from '@mui/material';
import ReactECharts from 'echarts-for-react';
// `echarts` is the on-demand configured instance (BarChart + HeatmapChart
// + TreemapChart + SunburstChart + 5 components + Canvas + SVG renderers,
// plus the `echarts-wordcloud` layout side-effect imported from
// `services/echarts-setup`). Replaces the previous `import * as echarts
// from 'echarts'` which pulled the full UMD distribution (~1 MB).
import { echarts } from '../services/echarts-setup';

import { useDirectoryUI } from '-/hooks/DirectoryContentContextProvider';
import { useCurrentLocationContext } from '-/hooks/CurrentLocationContextProvider';
import LoadingOverlay from '-/components/perspective/LoadingOverlay';
import EmptyHint from '-/components/perspective/EmptyHint';
import ErrorBanner from '-/components/perspective/ErrorBanner';
import type { FileCellData } from '-/components/file-cell';
import { FALLBACK_COLOR_DARK, FALLBACK_COLOR_LIGHT, MAX_WORDS_OPTIONS } from './tag-cloud/model';
import { useTagCloudPrefs } from './tag-cloud/useTagCloudPrefs';
import { useTagCloudData } from './tag-cloud/cloudData';
import { buildCloudOption, buildMatrixOption } from './tag-cloud/chartOptions';
import { useChartSizeRange } from './tag-cloud/useChartSizeRange';
import { useTagCloudExport } from './tag-cloud/useTagCloudExport';
import { useTagCloudChartEvents, type ContextMenuState } from './tag-cloud/useTagCloudChartEvents';
import TagCloudToolbar from './tag-cloud/TagCloudToolbar';
import TagCloudContextMenu from './tag-cloud/TagCloudContextMenu';

interface TagCloudViewProps {
  /** The shared per-cell handler bag from FileList. */
  data: FileCellData;
}

/**
 * TagCloud perspective: render the tags of the current directory's visible
 * files as a word cloud, sizing each tag by how many files carry it (square
 * root scale). Colors and labels match the list/grid chips; clicking a word
 * toggles it as the active tag filter. A category filter hides smart tags
 * (workflow/priority/date) that carry no meaning in a frequency cloud.
 *
 * H.13 adds a depth slider: depth 1 uses the current directory; deeper levels
 * recursively include subdirectories.
 * H.22 §P1 adds: search box, max-words slider, shape picker, layoutAnimation
 * toggle, copy-to-clipboard, right-click "copy tag / filter by tag", and a
 * ResizeObserver-driven auto-fit font-size band.
 *
 * The parts live under `tag-cloud/`: what is drawn (`cloudData`), the two
 * ECharts options (`chartOptions`), the preferences, the size measurement,
 * the image actions, the chart events, the toolbar and the context menu. This
 * file puts them together and lays out the view.
 */
export default function TagCloudView({ data }: TagCloudViewProps) {
  const {
    entries,
    tagsByName,
    tagColors,
    groups,
    activeTag,
    onClickTag,
    readOnly,
    t,
  } = data;
  const theme = useTheme();
  const chartRef = useRef<ReactECharts>(null);
  // P0-3: fallback word color follows theme so uncolored tags stay legible in
  // both modes (plan §H.22). Recomputed per-render because theme is reactive.
  const FALLBACK_COLOR =
    theme.palette.mode === 'dark' ? FALLBACK_COLOR_DARK : FALLBACK_COLOR_LIGHT;

  const { currentLocation } = useCurrentLocationContext();
  const {
    shown,
    setShown,
    shape,
    setShape,
    maxWordsIdx,
    setMaxWordsIdx,
    layoutAnimation,
    setLayoutAnimation,
    view,
    setView,
  } = useTagCloudPrefs(currentLocation?.id);

  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);

  // H.24 R4: depth now comes from the global `viewDepth` setting via the
  // directory content context (debounced + path-keyed there). No more local
  // slider or per-view recursion — the cloud consumes the same single source
  // as the list, so clicking a word always filters against a consistent set.
  // The recursive-scan truncation banner is rendered once at the FileList
  // level, so individual views only need the `loading` flag here.
  const { loading } = useDirectoryUI();

  // P1-1: defer the search filter so each keystroke doesn't force a re-render
  // of the cloud. Cheap relative to the echarts layout, but keeps the toolbar
  // responsive on large clouds.
  const deferredSearch = useDeferredValue(search);
  const maxWords = MAX_WORDS_OPTIONS[maxWordsIdx];

  const { words, matrixData, matrixLabels, filteredWords } = useTagCloudData({
    entries,
    tagsByName,
    tagColors,
    groups,
    shown,
    maxWords,
    fallbackColor: FALLBACK_COLOR,
    t,
    search: deferredSearch,
  });
  const { sizeRange, containerRef } = useChartSizeRange();

  const option = useMemo(
    () =>
      buildCloudOption({
        words: filteredWords,
        shape,
        sizeRange,
        layoutAnimation,
        activeTag,
        fallbackColor: FALLBACK_COLOR,
        t,
      }),
    [filteredWords, activeTag, t, shape, sizeRange, layoutAnimation, FALLBACK_COLOR]
  );

  // ECharts heatmap option for the co-occurrence matrix view. Uses the same
  // localized tag labels as the cloud and shares the chart ref / export path.
  const matrixOption = useMemo(
    () => buildMatrixOption({ matrixData, matrixLabels, theme, t }),
    [matrixData, matrixLabels, t, theme]
  );

  const { saving, error, handleSave, handleSaveAs, onCopyToClipboard } = useTagCloudExport({
    chartRef,
    theme,
    locationId: currentLocation?.id,
    setNotice,
    t,
  });

  const { handleContextMenu, onEvents, onMatrixEvents } = useTagCloudChartEvents({
    onClickTag,
    matrixData,
    setCtxMenu,
  });

  const filtered = deferredSearch.trim().length > 0;
  const isChartEmpty =
    view === 'matrix' ? matrixData.tags.length === 0 : filteredWords.length === 0;

  return (
    <Box
      data-testid="tagcloud-view"
      onContextMenu={handleContextMenu}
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
      <TagCloudToolbar
        view={view}
        onViewChange={setView}
        shown={shown}
        onShownChange={setShown}
        search={search}
        onSearchChange={setSearch}
        filteredWords={filteredWords}
        maxWordsIdx={maxWordsIdx}
        onMaxWordsIdxChange={setMaxWordsIdx}
        shape={shape}
        onShapeChange={setShape}
        layoutAnimation={layoutAnimation}
        onLayoutAnimationChange={setLayoutAnimation}
        onClickTag={onClickTag}
        matrixTagCount={matrixData.tags.length}
        isChartEmpty={isChartEmpty}
        saving={saving}
        loading={loading}
        readOnly={readOnly}
        onCopyToClipboard={() => void onCopyToClipboard()}
        onSave={() => void handleSave()}
        onSaveAs={() => void handleSaveAs()}
        t={t}
      />

      {error ? <ErrorBanner message={error} /> : null}

      {loading ? (
        <LoadingOverlay label={t('loading')} />
      ) : view === 'matrix' ? (
        matrixData.tags.length === 0 ? (
          <EmptyHint message={t('tagCloudEmpty')} />
        ) : (
          // `key={view}` forces a full unmount when switching back to cloud:
          // the matrix's xAxis/yAxis live on the ECharts instance bound to the
          // old DOM node, and merge mode (kept on purpose below) would otherwise
          // leave those axes visible in the cloud view. Tearing down the
          // subtree here gives the cloud view a fresh container.
          <Box key="matrix" ref={containerRef} tabIndex={-1} sx={{ flex: 1, minHeight: 0 }}>
            <ReactECharts
              ref={chartRef}
              echarts={echarts}
              option={matrixOption}
              onEvents={onMatrixEvents}
              style={{ height: '100%', width: '100%' }}
              lazyUpdate
            />
          </Box>
        )
      ) : words.length === 0 ? (
        <EmptyHint message={t('tagCloudEmpty')} />
      ) : filtered && filteredWords.length === 0 ? (
        // P1-1: separate empty state when the *filter* (not the underlying data)
        // produced no matches. Distinct message so users don't think the
        // directory is empty when it's just their search that doesn't match.
        <EmptyHint message={t('tagCloudNoMatch')} />
      ) : (
        <Box key="cloud" ref={containerRef} tabIndex={-1} sx={{ flex: 1, minHeight: 0 }}>
          <ReactECharts
            ref={chartRef}
            echarts={echarts}
            option={option}
            onEvents={onEvents}
            style={{ height: '100%', width: '100%' }}
            // Merge (NOT notMerge): clicking a word rebuilds `option` (activeTag
            // changed). Under `notMerge` echarts disposes the old wordCloud
            // series model and builds a new one, but zrender keeps the old word
            // elements alive for a tick — the trailing dblclick/mouseout of the
            // same gesture then dispatches to a word whose (disposed) series
            // model returns `getData() === undefined`, crashing in
            // `getDataParams` ("getRawIndex of undefined"). Merging keeps the
            // same series model instance and removes stale elements cleanly.
            // The `key="cloud"` wrapper above guarantees a fresh instance on
            // view switch, so merge mode here is safe (and necessary) within
            // a single view.
            lazyUpdate
          />
        </Box>
      )}

      <TagCloudContextMenu
        menu={ctxMenu}
        onClose={() => setCtxMenu(null)}
        onClickTag={onClickTag}
        isChartEmpty={isChartEmpty}
        saving={saving}
        loading={loading}
        onSave={() => void handleSave()}
        onSaveAs={() => void handleSaveAs()}
        onCopyToClipboard={() => void onCopyToClipboard()}
        t={t}
      />

      <Snackbar
        open={notice !== null}
        autoHideDuration={2400}
        onClose={() => setNotice(null)}
        message={notice ?? ''}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      />
    </Box>
  );
}
