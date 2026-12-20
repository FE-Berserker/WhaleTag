import { useEffect, useRef, useState } from 'react';

import { clampColumnWidth, type ResizableColumnKey } from './column-width';

/**
 * The column-resize gesture behind `RowColumnLabels` (docs/05 §6a): pointer
 * capture on a column's handle, a local width preview while the pointer
 * moves, exactly one commit on pointerup. Cancellation, lost capture and
 * unmount restore the controlled width and leave nothing behind (fallback
 * listeners, body cursor, capture).
 *
 * What the strip renders with:
 *   `renderedColumnWidths` — the persisted widths with the preview applied
 *   `columnWidthPreview`   — the running preview, `null` while no drag runs
 *   `onResizePointerDown(columnKey)`, `onResizePointerMove`, `finishResize`
 */
export function useColumnResizeGesture(
  columnWidths: Record<ResizableColumnKey, number>,
  setColumnWidth: (columnId: ResizableColumnKey, widthPx: number) => void
) {
  // Column resizing is a local visual gesture until pointerup. The persisted
  // callback retains its original contract (including the caller's clamp), but
  // runs once with the final value instead of on every pointermove.
  // A type alias (not `NonNullable<typeof dragStateRef.current>`) keeps the
  // gesture shape nameable: React's RefObject<T> current is `T | null`, and
  // `NonNullable<null>` collapses to `never` when the ref's generic is loose.
  type ColumnResizeDrag = {
    columnKey: ResizableColumnKey;
    element: HTMLElement;
    pointerId: number;
    startX: number;
    startWidth: number;
    fallbackListeners?: {
      pointerUp: (event: PointerEvent) => void;
      pointerCancel: (event: PointerEvent) => void;
    };
  };
  const dragStateRef = useRef<ColumnResizeDrag | null>(null);
  const [columnWidthPreview, setColumnWidthPreview] = useState<{
    columnKey: ResizableColumnKey;
    width: number;
  } | null>(null);
  const renderedColumnWidths = columnWidthPreview
    ? { ...columnWidths, [columnWidthPreview.columnKey]: columnWidthPreview.width }
    : columnWidths;

  // Capture keeps the gesture on this handle even when the pointer leaves it.
  // Only a failed capture needs temporary window up/cancel listeners; those
  // are removed by every finish/cancel/unmount path below.
  const onResizePointerDown =
    (columnKey: ResizableColumnKey) =>
    (e: React.PointerEvent<HTMLElement>) => {
      if (dragStateRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      const element = e.currentTarget;
      const drag: ColumnResizeDrag = {
        columnKey,
        element,
        pointerId: e.pointerId,
        startX: e.clientX,
        startWidth: columnWidths[columnKey],
      };
      dragStateRef.current = drag;
      try {
        element.setPointerCapture(e.pointerId);
      } catch {
        const pointerUp = (event: PointerEvent) => finishResize(event, true);
        const pointerCancel = (event: PointerEvent) =>
          finishResize(event, false);
        drag.fallbackListeners = { pointerUp, pointerCancel };
        window.addEventListener('pointerup', pointerUp);
        window.addEventListener('pointercancel', pointerCancel);
      }
      document.body.style.cursor = 'col-resize';
    };

  const onResizePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    setColumnWidthPreview({
      columnKey: drag.columnKey,
      width: clampColumnWidth(
        drag.columnKey,
        drag.startWidth + (e.clientX - drag.startX)
      ),
    });
  };

  const finishResize = (
    e: Pick<PointerEvent, 'pointerId' | 'clientX'>,
    commit: boolean,
    releaseCapture = true
  ) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const finalWidth = clampColumnWidth(
      drag.columnKey,
      drag.startWidth + (e.clientX - drag.startX)
    );
    if (drag.fallbackListeners) {
      window.removeEventListener('pointerup', drag.fallbackListeners.pointerUp);
      window.removeEventListener(
        'pointercancel',
        drag.fallbackListeners.pointerCancel
      );
      drag.fallbackListeners = undefined;
    }
    dragStateRef.current = null;
    setColumnWidthPreview(null);
    document.body.style.cursor = '';
    if (releaseCapture) {
      try {
        drag.element.releasePointerCapture(drag.pointerId);
      } catch {
        // Capture may already have been released by the browser.
      }
    }
    // A down/up click or a drag that returns to its origin has no new setting
    // to persist. Cancellation and lost capture restore the controlled value.
    if (commit && finalWidth !== drag.startWidth) {
      setColumnWidth(drag.columnKey, finalWidth);
    }
  };

  useEffect(
    () => () => {
      const drag = dragStateRef.current;
      dragStateRef.current = null;
      document.body.style.cursor = '';
      if (drag) {
        if (drag.fallbackListeners) {
          window.removeEventListener(
            'pointerup',
            drag.fallbackListeners.pointerUp
          );
          window.removeEventListener(
            'pointercancel',
            drag.fallbackListeners.pointerCancel
          );
          drag.fallbackListeners = undefined;
        }
        try {
          drag.element.releasePointerCapture(drag.pointerId);
        } catch {
          // The element may already have lost capture during unmount.
        }
      }
    },
    []
  );

  return {
    renderedColumnWidths,
    columnWidthPreview,
    onResizePointerDown,
    onResizePointerMove,
    finishResize,
  };
}
