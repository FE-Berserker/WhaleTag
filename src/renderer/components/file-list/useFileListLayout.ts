import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { GridImperativeAPI, ListImperativeAPI } from 'react-window';

import { GRID_CELL_FOOTER, GRID_CELL_GAP } from '-/components/GridCell';
import type { ViewMode } from '../../../shared/whale-meta';

export interface UseFileListLayoutOptions {
  viewMode: ViewMode;
  entrySize: number;
  /** Keyboard-focused row / cell index (`null` = no focus). */
  focusIndex: number | null;
  /** `visible.length` — how many rows the list currently has. */
  visibleCount: number;
  listRef: RefObject<ListImperativeAPI | null>;
  gridRef: RefObject<GridImperativeAPI | null>;
}

/**
 * Grid layout + keyboard scrolling of the file list (P2 FileList split —
 * moved verbatim out of `FileList.tsx`): the measured grid viewport width,
 * the column math derived from it, and the effect that keeps the focused
 * row / cell inside the viewport.
 */
export type FileListLayout = ReturnType<typeof useFileListLayout>;

export function useFileListLayout({
  viewMode,
  entrySize,
  focusIndex,
  visibleCount,
  listRef,
  gridRef,
}: UseFileListLayoutOptions) {
  // Measured grid viewport width (px), set by the Grid's onResize. Columns are
  // derived from it and entrySize, so zooming reflows without a resize event.
  const [gridWidth, setGridWidth] = useState(0);
  const gridContainerRef = useRef<HTMLDivElement | null>(null);

  // Watch the grid container ourselves so column count updates immediately when
  // the properties tray opens/closes or is resized.
  useEffect(() => {
    const el = gridContainerRef.current;
    if (!el || viewMode !== 'grid') return undefined;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setGridWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewMode]);

  const gridRowHeight = entrySize + GRID_CELL_FOOTER;
  // Columns reflow on viewport resize (gridWidth) or zoom (entrySize). The
  // `+ GRID_CELL_GAP` term accounts for the 8px gutter between cards so the
  // last column doesn't overflow horizontally. The actual rendered column
  // width is then stretched to fill the viewport, eliminating the trailing
  // blank strip on the right when the window is maximized.
  const gridColumns = Math.max(
    1,
    Math.floor((gridWidth + GRID_CELL_GAP) / (entrySize + GRID_CELL_GAP))
  );
  const gridColumnWidth = gridWidth > 0 ? Math.floor(gridWidth / gridColumns) : entrySize;
  const handleGridResize = useCallback(
    (width: number) => setGridWidth((prev) => (prev === width ? prev : width)),
    []
  );

  // Keep the keyboard-focused row/cell inside the viewport. `Row` focuses with
  // `preventScroll: true` (it must not yank the page while clicking), and
  // react-window unmounts off-screen rows — so without this the caret could
  // walk past the last visible row and disappear.
  const scrollToIndex = useCallback((index: number) => {
    // A focus index the list has no row for (the entries are not there yet)
    // is left alone: react-window throws on an index past its last row.
    if (index < 0 || index >= visibleCount) return;
    if (viewMode === 'grid') {
      gridRef.current?.scrollToCell({
        rowIndex: Math.floor(index / gridColumns),
        columnIndex: index % gridColumns,
        rowAlign: 'smart',
        columnAlign: 'smart',
        behavior: 'auto',
      });
      return;
    }
    if (viewMode === 'list') {
      listRef.current?.scrollToRow({
        index,
        align: 'smart',
        behavior: 'auto',
      });
    }
  }, [viewMode, gridColumns, visibleCount, gridRef, listRef]);

  useEffect(() => {
    if (focusIndex !== null) scrollToIndex(focusIndex);
  }, [focusIndex, scrollToIndex]);

  return {
    gridContainerRef,
    gridRowHeight,
    gridColumns,
    gridColumnWidth,
    handleGridResize,
    scrollToIndex,
  };
}
