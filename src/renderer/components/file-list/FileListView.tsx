import { lazy, Suspense, useMemo, useState } from 'react';
import type { MutableRefObject, ReactNode } from 'react';
import { Box, CircularProgress } from '@mui/material';
import {
  Grid as VirtualGrid,
  type GridImperativeAPI,
  type ListImperativeAPI,
} from 'react-window';

import type { DirEntry } from '../../../shared/ipc-types';
import type { ViewMode } from '../../../shared/whale-meta';
import type { MapProvider } from '-/reducers/settings';
import type { FileCellData } from '-/components/file-cell';
import type { FocusIndexSetter } from '../focus-store';
import type { WorkflowStage } from '../../domain/workflow';
import { VirtualFileViewport } from './VirtualFileViewport';
import GridCell from '-/components/GridCell';
import { VirtualFileList } from './VirtualFileList';
import PerspectiveErrorBoundary from './PerspectiveErrorBoundary';
// Perspective views are lazy-loaded so the heavy viz libs they transitively
// pull in (echarts via Calendar/TagCloud/FolderViz/KnowledgeGraph, leaflet via
// Mapique) load on demand when the user switches to that view — not on first
// paint. Each is rendered behind exactly one
// `viewMode` branch in the switch below (wrapped in <Suspense>).
/**
 * Built per `attempt`, not at module scope: `React.lazy` caches a rejected
 * import on the component type, so after a chunk fails to load the only way
 * "Retry" can work is a fresh lazy (docs/09). Normal renders share one set.
 */
function usePerspectiveComponents(attempt: number) {
  return useMemo(
    () => ({
      GalleryView: lazy(() => import('-/components/GalleryView')),
      TaskView: lazy(() => import('-/components/TaskView')),
      CalendarView: lazy(() => import('-/components/CalendarView')),
      FolderVizView: lazy(() => import('-/components/FolderVizView')),
      TagCloudView: lazy(() => import('-/components/TagCloudView')),
      KnowledgeGraphView: lazy(() => import('-/components/KnowledgeGraphView')),
      MapiqueView: lazy(() => import('-/components/MapiqueView')),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `attempt` is a cache-buster: the factory must not read it, only re-run on it
    [attempt]
  );
}

/** Suspense fallback shown while a lazy perspective view's chunk loads. */
const PerspectiveFallback = (
  <Box
    sx={{
      flex: 1,
      minHeight: 0,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
    }}
  >
    <CircularProgress />
  </Box>
);

/**
 * `viewMode` → concrete view mapping for the file area (P2 FileList split).
 *
 * This is a pure presentational switch: `FileList` still owns every piece of
 * state and every handler, and passes them down verbatim through the shared
 * `FileCellData` bag. Two invariants worth keeping:
 *  - the list recycles fixed-height rows, the grid uses react-window cells;
 *  - the list/grid branches are wrapped in the SAME `<Suspense>` as the lazy
 *    perspectives, exactly like the pre-extraction JSX.
 *
 * Every perspective other than list/grid sits behind its own error boundary
 * (`PerspectiveErrorBoundary`): a render error in one of them must cost that
 * view only, never the window.
 */
export interface FileListViewProps {
  viewMode: ViewMode;
  /** Shared per-cell handler bag (list / grid / gallery / perspectives). */
  data: FileCellData;
  /** Live selection Set (mutated in place by FileList). */
  selectedPaths: Set<string>;
  /** Shared grid-cell zoom (px). */
  entrySize: number;
  /** List row height from the density preset (px). */
  rowHeight: number;
  /** Grid row height (`entrySize + GRID_CELL_FOOTER`, px). */
  gridRowHeight: number;
  gridColumns: number;
  gridColumnWidth: number;
  gridViewport: { width: number; height: number } | null;
  listRef: MutableRefObject<ListImperativeAPI | null>;
  gridRef: MutableRefObject<GridImperativeAPI | null>;
  /** Customizable workflow stages for the Task perspective. */
  stages: WorkflowStage[];
  onMoveToColumn: NonNullable<FileCellData['onMoveToColumn']>;
  /** Gallery tile click → the same selectRow gesture as list/grid rows. */
  onSelectGallery: (
    entry: DirEntry,
    mods: { shift: boolean; toggle: boolean }
  ) => void;
  setFocusIndex: FocusIndexSetter;
  onDeleteSelected: () => void;
  /** Path → coordinates map used by the Mapique perspective. */
  geoByName: Map<string, { lat: number; lng: number } | null>;
  mapProvider: MapProvider;
  mapTileUrl: string;
  loading: boolean;
  galleryShowTags: boolean;
  onGpsFound: (entry: DirEntry, lat: number, lng: number) => void;
  onSetGeo: (entry: DirEntry, lat: number, lng: number) => void;
  onClearGeo: (entry: DirEntry) => void;
  onAddTag: (entry: DirEntry, tag: string) => void;
  onRemoveTag: (entry: DirEntry, tag: string) => void;
  /** Leaves the current perspective for the plain list (crash recovery). */
  onBackToList: () => void;
}

export default function FileListView({
  viewMode,
  data,
  selectedPaths,
  entrySize,
  rowHeight,
  gridRowHeight,
  gridColumns,
  gridColumnWidth,
  gridViewport,
  listRef,
  gridRef,
  stages,
  onMoveToColumn,
  onSelectGallery,
  setFocusIndex,
  onDeleteSelected,
  geoByName,
  mapProvider,
  mapTileUrl,
  loading,
  galleryShowTags,
  onGpsFound,
  onSetGeo,
  onClearGeo,
  onAddTag,
  onRemoveTag,
  onBackToList,
}: FileListViewProps) {
  // Bumped by the crash fallback's Retry: rebuilds the lazy components and
  // (via `viewKey`) clears the boundary, so a failed chunk load is retried.
  const [attempt, setAttempt] = useState(0);
  const {
    GalleryView,
    TaskView,
    CalendarView,
    FolderVizView,
    TagCloudView,
    KnowledgeGraphView,
    MapiqueView,
  } = usePerspectiveComponents(attempt);

  let perspective: ReactNode = null;
  if (viewMode === 'task') {
    // H.29: Task perspective is a thin container that hosts a
    // Kanban / Matrix sub-switch. Both child views are imported
    // here only as type references — TaskView owns the actual
    // mount + sub-switch UX, so the child components don't
    // appear directly in this render chain.
    perspective = (
      <TaskView data={data} stages={stages} onMoveToColumn={onMoveToColumn} />
    );
  } else if (viewMode === 'calendar') {
    perspective = <CalendarView data={data} />;
  } else if (viewMode === 'folderviz') {
    perspective = <FolderVizView data={data} />;
  } else if (viewMode === 'tagcloud') {
    perspective = <TagCloudView data={data} />;
  } else if (viewMode === 'knowledge-graph') {
    perspective = <KnowledgeGraphView data={data} />;
  } else if (viewMode === 'mapique') {
    // P2-5: no `key` prop here on purpose. `MapiqueView` used to bump
    // itself through an effect keyed on `geoByName`/`tagsByName`, and
    // its comment pointed at a `key` on this site that never existed.
    // Props are the signal: `geoByName` / `tagsByName` come from
    // `TagMetaContextProvider` and get a fresh identity on every
    // sidecar save, so this subtree re-renders once, normally.
    perspective = (
      <MapiqueView
        entries={data.entries}
        geoByName={geoByName}
        tagsByName={data.tagsByName}
        loading={loading}
        thumbCache={data.thumbCache}
        onGpsFound={onGpsFound}
        onOpen={data.onOpen}
        onDelete={onDeleteSelected}
        provider={mapProvider}
        tileUrl={mapTileUrl}
        readOnly={data.readOnly}
        onSetGeo={onSetGeo}
        onClearGeo={onClearGeo}
        onAddTag={onAddTag}
        onRemoveTag={onRemoveTag}
        tagColors={data.tagColors}
        groups={data.groups}
      />
    );
  } else if (viewMode === 'gallery') {
    perspective = (
      <GalleryView
        mediaEntries={data.entries}
        focusStore={data.focusStore}
        setFocusIndex={setFocusIndex}
        thumbCache={data.thumbCache}
        entrySize={entrySize}
        selected={selectedPaths}
        subscribeSelection={data.subscribeSelection}
        onSelect={onSelectGallery}
        onOpen={data.onOpen}
        tagsByName={data.tagsByName}
        tagColors={data.tagColors}
        groups={data.groups}
        // §2 P0 拖拽打标 (2026-07-02): wire the same handleDropTag
        // command that list/grid rows use, plus the location's readOnly
        // so a drag-over on a read-only tile doesn't even show the
        // dashed outline. command-layer defense also lives in
        // `commands.handleDropTag` (see useListCommands.ts).
        onDropTag={data.onDropTag}
        onContextEntry={data.onContextEntry}
        readOnly={data.readOnly}
        showTags={galleryShowTags}
      />
    );
  }

  return (
    <Suspense fallback={PerspectiveFallback}>
      {perspective !== null ? (
        <PerspectiveErrorBoundary
          viewKey={`${viewMode}#${attempt}`}
          onBack={onBackToList}
          onRetry={() => setAttempt((n) => n + 1)}
        >
          {perspective}
        </PerspectiveErrorBoundary>
      ) : viewMode === 'grid' ? (
        <VirtualFileViewport className="file-viewport" data-testid="view-grid">
          {gridViewport && (
            <VirtualGrid
              gridRef={gridRef}
              // Columns fit the viewport. A fractional scrollbar at non-integer
              // display scaling must not trigger a second, horizontal scrollbar.
              style={{ width: gridViewport.width, height: gridViewport.height, overflowX: 'hidden' }}
              overscanCount={1}
              columnCount={gridColumns}
              columnWidth={gridColumnWidth}
              rowCount={Math.ceil(data.entries.length / gridColumns)}
              rowHeight={gridRowHeight}
              cellComponent={GridCell}
              cellProps={{
                ...data,
                columnCount: gridColumns,
                entrySize,
                cellWidth: gridColumnWidth,
              }}
            />
          )}
        </VirtualFileViewport>
      ) : (
        <VirtualFileViewport className="file-viewport" data-testid="view-list">
          <VirtualFileList listRef={listRef} rowHeight={rowHeight} data={data} />
        </VirtualFileViewport>
      )}
    </Suspense>
  );
}
