import { useCallback, useLayoutEffect, useRef, useState } from 'react';

export const MIN_WIDTH = 260;
export const MAX_WIDTH = 600;
export const RESIZE_KEYBOARD_STEP = 10;

/**
 * Width handling of the properties tray: the caller's persisted width is
 * guarded against out-of-band values, a pointer drag on the separator
 * previews locally and commits once on pointerup, and the arrow keys move
 * the width by one step per press.
 */
export function useTrayResize({
  width,
  maxWidth = MAX_WIDTH,
  onWidthChange,
}: {
  /** The caller's persisted width; clamped to [MIN_WIDTH, MAX_WIDTH]. */
  width: number;
  /** Temporary workspace constraint. Never persist it on a viewport resize. */
  maxWidth?: number;
  /** Receives the final width once per pointer gesture, or once per key press. */
  onWidthChange: (width: number) => void;
}) {
  type ResizeDrag = {
    element: HTMLElement;
    pointerId: number;
    startX: number;
    startWidth: number;
    fallbackListeners?: {
      pointerUp: (event: PointerEvent) => void;
      pointerCancel: (event: PointerEvent) => void;
    };
  };
  const resizingRef = useRef<ResizeDrag | null>(null);
  const [previewWidth, setPreviewWidth] = useState<number | null>(null);

  // Guard against persisted widths from before MIN_WIDTH/MAX_WIDTH existed or
  // any out-of-band state. During a drag only the local preview changes; the
  // caller's persisted setting is committed once on pointerup.
  const widthLimit = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, maxWidth));
  const clamp = useCallback(
    (value: number) => Math.max(MIN_WIDTH, Math.min(widthLimit, value)),
    [widthLimit]
  );
  const effectiveWidth = clamp(width);
  const displayedWidth = clamp(previewWidth ?? width);

  const previewResize = useCallback((e: React.PointerEvent<HTMLElement>) => {
    const drag = resizingRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const delta = drag.startX - e.clientX;
    setPreviewWidth(clamp(drag.startWidth + delta));
  }, [clamp]);

  const finishResize = useCallback(
    (
      e: Pick<PointerEvent, 'pointerId' | 'clientX'>,
      commit: boolean,
      releaseCapture = true
    ) => {
      const drag = resizingRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      const delta = drag.startX - e.clientX;
      const finalWidth = clamp(drag.startWidth + delta);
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
      resizingRef.current = null;
      setPreviewWidth(null);
      if (releaseCapture) {
        try {
          drag.element.releasePointerCapture(drag.pointerId);
        } catch {
          // Capture may already have been released by the browser.
        }
      }
      if (commit && finalWidth !== drag.startWidth) {
        onWidthChange(finalWidth);
      }
    },
    [clamp, onWidthChange]
  );

  const startResize = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (resizingRef.current) return;
      e.preventDefault();
      const element = e.currentTarget;
      const drag: ResizeDrag = {
        element,
        pointerId: e.pointerId,
        startX: e.clientX,
        startWidth: effectiveWidth,
      };
      resizingRef.current = drag;
      try {
        element.setPointerCapture(e.pointerId);
      } catch {
        // Without capture, only this gesture's up/cancel needs a window
        // fallback. Moves still preview locally through the handle.
        const pointerUp = (event: PointerEvent) => finishResize(event, true);
        const pointerCancel = (event: PointerEvent) =>
          finishResize(event, false);
        drag.fallbackListeners = { pointerUp, pointerCancel };
        window.addEventListener('pointerup', pointerUp);
        window.addEventListener('pointercancel', pointerCancel);
      }
    },
    [effectiveWidth, finishResize]
  );

  const handleResizeKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>) => {
      // Let MUI handle Escape when this separator is inside the compact drawer.
      if (e.key === 'Escape' && e.currentTarget.closest('[role="dialog"]')) return;
      // The tray lives inside FileList's keyboard container. Keep list-level
      // open/delete/rename/view shortcuts away from the focused separator;
      // Tab still keeps its native focus traversal below.
      if (!e.ctrlKey && !e.metaKey && !e.altKey) e.stopPropagation();
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const delta =
        e.key === 'ArrowLeft' ? RESIZE_KEYBOARD_STEP : -RESIZE_KEYBOARD_STEP;
      const next = clamp(effectiveWidth + delta);
      if (next !== effectiveWidth || width === effectiveWidth) onWidthChange(next);
    },
    [clamp, effectiveWidth, onWidthChange, width]
  );

  // A drag in the old layout must not commit a stale width on release.
  useLayoutEffect(() => {
    setPreviewWidth(null);
    return () => {
      const drag = resizingRef.current;
      resizingRef.current = null;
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
    };
  }, [widthLimit]);

  return {
    widthLimit,
    displayedWidth,
    handleResizeKeyDown,
    startResize,
    previewResize,
    finishResize,
  };
}
