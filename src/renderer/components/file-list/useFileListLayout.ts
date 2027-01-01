import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { getScrollbarSize, type GridImperativeAPI, type ListImperativeAPI } from 'react-window';

import { gridLayout, type GridViewport } from './grid-layout';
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
 * Grid layout and keyboard scrolling: the measured viewport,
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
  // The content area often mounts after FileList (async directory load).
  // Measure at attachment, before the first paint, and observe this exact
  // node until it is replaced. Do not mount a temporary one-column grid.
  const [gridViewport, setGridViewport] = useState<GridViewport | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const gridContainerRef = useCallback((node: HTMLDivElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!node || viewMode !== 'grid') {
      setGridViewport(null);
      return;
    }
    const measure = ({ width, height }: { width: number; height: number }) => {
      // Keep the last layout when a tab temporarily hides the viewport.
      if (width < 1 || height < 1) return;
      const next = {
        width: Math.floor(width),
        height: Math.floor(height),
        scrollbar: getScrollbarSize(),
      };
      setGridViewport((prev) =>
        prev?.width === next.width && prev.height === next.height &&
        prev.scrollbar === next.scrollbar ? prev : next
      );
    };
    measure(node.getBoundingClientRect());
    const resize = new ResizeObserver(([entry]) => {
      if (observer.current === resize && entry) measure(entry.contentRect);
    });
    observer.current = resize;
    resize.observe(node);
  }, [viewMode]);

  const { gridRowHeight, gridColumns, gridColumnWidth } =
    gridLayout(gridViewport, entrySize, visibleCount);
  const gridReady = gridViewport !== null;

  // Keep the keyboard-focused row/cell inside the viewport. `Row` focuses with
  // `preventScroll: true` (it must not yank the page while clicking), and
  // react-window unmounts off-screen rows — so without this the caret could
  // walk past the last visible row and disappear.
  const scrollToIndex = useCallback((index: number) => {
    // A focus index the list has no row for (the entries are not there yet)
    // is left alone: react-window throws on an index past its last row.
    if (index < 0 || index >= visibleCount) return;
    if (viewMode === 'grid') {
      if (!gridReady) return;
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
  }, [viewMode, gridReady, gridColumns, visibleCount, gridRef, listRef]);

  useEffect(() => {
    if (focusIndex !== null) scrollToIndex(focusIndex);
  }, [focusIndex, scrollToIndex]);

  return {
    gridContainerRef,
    gridRowHeight,
    gridColumns,
    gridColumnWidth,
    gridViewport,
    scrollToIndex,
  };
}
