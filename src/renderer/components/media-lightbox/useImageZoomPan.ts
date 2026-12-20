/**
 * Zoom + pan for the lightbox's image (P2-1). Videos are skipped — scrubbing
 * is already provided by the native <video controls>.
 *
 *   * Wheel: each notch multiplies by 1.15 in or 1/1.15 out, clamped to
 *     0.5x (well below fit) … 8x. React's synthetic onWheel is passive by
 *     default, so the handler is attached with `addEventListener(..., { passive:
 *     false })` to be able to call `preventDefault` — without it the page
 *     would scroll while the user zooms.
 *   * Buttons and the +/- keys step by 1.25; `reset` returns to fit (1x, no
 *     pan), as does navigating to another item, so ←/→ always starts at the
 *     same composition rather than carrying over a random zoom.
 *   * Drag-to-pan is active only when zoomed in. Tracking starts on
 *     mouse-down anywhere on the image and ends on mouse-up at the window
 *     level, so a release outside the image still ends the gesture.
 *
 * Images are decoded at full resolution on purpose: the zoom controls go to
 * 8x, and a decode-time downscale would blur exactly that.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { bindWindowPan } from '../media-pan';

export interface UseImageZoomPanOptions {
  /** The lightbox is showing. A pan gesture must not survive a close. */
  open: boolean;
  /** Identity of the item on show. A new item starts at fit. */
  mediaKey: string | undefined;
  /** Videos never zoom — the native <video controls> own the wheel. */
  isVideo: boolean;
  /**
   * The image's object URL. The wheel listener re-binds with it because the
   * `<img>` element is replaced for each new image.
   */
  objectUrl: string | null;
}

export function useImageZoomPan({
  open,
  mediaKey,
  isVideo,
  objectUrl,
}: UseImageZoomPanOptions) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  // Reset to fit every time the user navigates to a new item.
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [mediaKey]);

  // Wheel zoom: capped at 0.5x (well below fit) and 8x. The handler is
  // keyed on `[isVideo, objectUrl]` so it re-binds when the media changes.
  const imgRef = useRef<HTMLImageElement | null>(null);
  useEffect(() => {
    const el = imgRef.current;
    if (!el) return undefined;
    const wheel = (e: WheelEvent) => {
      // Videos don't zoom — the native <video controls> own the wheel.
      if (isVideo) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      setZoom((z) => Math.max(0.5, Math.min(8, z * factor)));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [isVideo, objectUrl]);

  const dragStateRef = useRef<{
    startX: number;
    startY: number;
    panX: number;
    panY: number;
  } | null>(null);
  const panCleanupRef = useRef<() => void>(() => undefined);
  const stopPan = useCallback(() => {
    panCleanupRef.current();
    dragStateRef.current = null;
  }, []);

  // Closing or changing media can happen before mouseup. The same disposer is
  // safe to call from the mouseup handler, effect teardown and unmount.
  useEffect(() => {
    stopPan();
    return stopPan;
  }, [open, mediaKey, stopPan]);

  const handleImgMouseDown = useCallback(
    (e: React.MouseEvent<HTMLImageElement>) => {
      if (zoom <= 1) {
        stopPan();
        return;
      }
      e.preventDefault();
      stopPan(); // a second mousedown must not orphan the first gesture
      dragStateRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        panX: pan.x,
        panY: pan.y,
      };
      panCleanupRef.current = bindWindowPan(
        window,
        (ev) => {
          const s = dragStateRef.current;
          if (!s) return;
          setPan({
            x: s.panX + (ev.clientX - s.startX),
            y: s.panY + (ev.clientY - s.startY),
          });
        },
        stopPan
      );
    },
    [zoom, pan.x, pan.y, stopPan]
  );

  // Double-click toggles between fit (1x) and 2x — a common photo-viewer
  // gesture. Reset pan to 0 because the new zoom re-centers the image.
  const handleImgDoubleClick = useCallback(() => {
    if (isVideo) return;
    setZoom((z) => (z > 1 ? 1 : 2));
    setPan({ x: 0, y: 0 });
  }, [isVideo]);

  const zoomIn = useCallback(() => {
    setZoom((z) => Math.min(8, z * 1.25));
  }, []);

  const zoomOut = useCallback(() => {
    setZoom((z) => Math.max(0.5, z / 1.25));
  }, []);

  const reset = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  /** Whether a drag-pan gesture is on. Read at render time for the CSS
   *  transition (disabled during drag so panning doesn't smear). */
  const isDragging = useCallback(() => dragStateRef.current !== null, []);

  return {
    zoom,
    pan,
    imgRef,
    isDragging,
    handleImgMouseDown,
    handleImgDoubleClick,
    zoomIn,
    zoomOut,
    reset,
    stopPan,
  };
}

export type ImageZoomPan = ReturnType<typeof useImageZoomPan>;
