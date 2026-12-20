import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, Dialog, IconButton, Tooltip, Typography } from '@mui/material';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';

import type { DirEntry } from '../../shared/ipc-types';
import { isVideoFile } from '../../shared/whale-meta';
import { mediaPlaylist, wrapIndex } from '../domain/gallery';
import LightboxFilmstrip from './media-lightbox/LightboxFilmstrip';
import LightboxTopBar from './media-lightbox/LightboxTopBar';
import { streamingUrlFor } from './media-lightbox/media-source';
import { useImageObjectUrlCache } from './media-lightbox/useImageObjectUrlCache';
import { useImageZoomPan } from './media-lightbox/useImageZoomPan';

interface MediaLightboxProps {
  open: boolean;
  entries: DirEntry[];
  initialIndex: number;
  onClose: () => void;
  /**
   * P2-4: optional thumbnail cache used to render the bottom filmstrip.
   * Same map that's passed to GalleryView / Row — already populated for
   * any item the user has ever rendered as a thumbnail. Falls back to
   * file-type icons for items without a cached thumb.
   */
  thumbCache?: Map<string, string>;
}

/**
 * Full-screen image/video lightbox with prev/next navigation and keyboard
 * shortcuts. The playlist is filtered to only image/video files from the
 * provided entries.
 *
 * B2 fix: videos no longer read the entire file into memory. They play
 * straight from `whale-file://` so multi-GB files scrub without OOM'ing the
 * renderer. Images are fetched over the same protocol (`loadBlobFor`) and
 * kept as object URLs in [useImageObjectUrlCache](./media-lightbox/useImageObjectUrlCache.ts)
 * (P1-3 preload adjacent, P1-4 immediate reclaim, P3-19 one read per path),
 * which makes memory cleanup simple. Zoom and pan live in
 * [useImageZoomPan](./media-lightbox/useImageZoomPan.ts); the chrome (top
 * bar, filmstrip) in the sibling components of `media-lightbox/`.
 */
export default function MediaLightbox({
  open,
  entries,
  initialIndex,
  onClose,
  thumbCache,
}: MediaLightboxProps) {
  const { t } = useTranslation();
  const playlist = useMemo(() => mediaPlaylist(entries), [entries]);
  const [index, setIndex] = useState(initialIndex);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const {
    get: cachedUrl,
    keep: keepWindow,
    load: loadIntoCache,
    pruneOutside: pruneOutsideWindow,
    reset: resetImageCache,
  } = useImageObjectUrlCache();
  const videoRef = useRef<HTMLVideoElement | null>(null);

  // The currently-shown entry's path is a stable string; the load effect keys
  // off it (NOT the playlist array, which gets a fresh reference every render
  // and would otherwise cancel each in-flight read before it resolves).
  const current = playlist[index];
  const currentPath = current?.path;
  const isVideo = current ? isVideoFile(current.name) : false;

  // Reset state on close. Pruning the LRU also happens here so closing +
  // reopening the lightbox doesn't keep stale blobs around.
  useEffect(() => {
    if (open) {
      setIndex(initialIndex);
    } else {
      setObjectUrl(null);
      setError(null);
      resetImageCache();
    }
  }, [open, initialIndex, resetImageCache]);

  // P1-3: load current image (also kicks off preload of index±1 below).
  // Videos take the streaming path; nothing to buffer.
  useEffect(() => {
    if (!open || !currentPath) return;
    if (isVideo) {
      setObjectUrl(null);
      setLoading(false);
      setError(null);
      return;
    }
    // Synchronous cache hit (current image already preloaded as a neighbor):
    // skip the spinner entirely.
    const existing = cachedUrl(currentPath);
    if (existing) {
      setObjectUrl(existing);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void loadIntoCache(currentPath).then(
      (url) => {
        if (!cancelled) {
          // The current slot is in the window for as long as this run is not
          // cancelled, so a null here cannot really happen; do not spin
          // forever if it ever does.
          if (url) setObjectUrl(url);
          else setError(t('lightboxVideoLoadFailed', { name: current.name }));
        }
      },
      (e: unknown) => {
        if (!cancelled) {
          setObjectUrl(null);
          setError(e instanceof Error ? e.message : String(e));
        }
      }
    ).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open, currentPath, current.name, isVideo, cachedUrl, loadIntoCache, t]);

  // P1-3: preload ±1 images. The cache-hit fast path in the load effect
  // above means navigation into a preloaded slot shows instantly (no
  // loading flash). We also queue a `pruneOutsideWindow` after a tick to
  // give the in-flight preloads time to land before we evict. P3-19: the
  // loop covers the current slot too on purpose — `loadIntoCache` joins the
  // loader's read there instead of starting a second one, and a preload
  // still in flight when the window moves onto its slot is simply kept.
  useEffect(() => {
    if (!open) return;
    const keep = new Set<string>();
    for (const off of [-1, 0, 1]) {
      const i = index + off;
      if (i >= 0 && i < playlist.length) {
        const e = playlist[i];
        if (e) keep.add(e.path);
      }
    }
    keepWindow(keep);
    // Kick off any missing window slot (skip videos — streaming is instant).
    // A neighbour's failure is non-fatal and silent; the current slot's is
    // reported by the load effect, which shares the very same read.
    for (const path of keep) {
      if (cachedUrl(path)) continue;
      const entry = playlist.find((e) => e.path === path);
      if (!entry) continue;
      if (isVideoFile(entry.name)) continue;
      void loadIntoCache(path).catch(() => {
        /* ignore — neighbor preload failures are non-fatal */
      });
    }
    // P1-4: prune URLs that fell outside the window. Defer one tick so
    // newly-preloaded neighbors can register before we evict.
    const timer = window.setTimeout(() => pruneOutsideWindow(keep), 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [open, index, playlist, keepWindow, cachedUrl, loadIntoCache, pruneOutsideWindow]);

  const goPrev = useCallback(() => {
    setIndex((i) => wrapIndex(i - 1, playlist.length));
  }, [playlist.length]);

  const goNext = useCallback(() => {
    setIndex((i) => wrapIndex(i + 1, playlist.length));
  }, [playlist.length]);

  const {
    zoom,
    pan,
    imgRef,
    isDragging,
    handleImgMouseDown,
    handleImgDoubleClick,
    zoomIn,
    zoomOut,
    reset: resetView,
    stopPan,
  } = useImageZoomPan({ open, mediaKey: currentPath, isVideo, objectUrl });

  // Keyboard handling. The listener below is bound ONCE per open session and
  // dispatches through `keyHandlerRef`, which always holds this render's
  // closure. Before P2-4 the effect listed `zoom` in its dependency array, so
  // every wheel notch (which changes `zoom`) tore the capture-phase listener
  // off `document` and put a new one back — churn during the exact gesture the
  // shortcut exists for. The handler body itself still sees fresh state.
  //
  // Every key consumed here is ALSO stopped from propagating (`preventDefault`
  // + `stopPropagation` in the capture phase, so it never reaches the React
  // root). React bubbles synthetic events through the React tree — portals
  // included — so without this, ← / → reached FileList's container handler
  // behind the lightbox: ← stepped the folder history back and → opened the
  // focused row, under an open viewer.
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      // Chords with Ctrl / Meta / Alt are NOT the lightbox's: Ctrl+0 / Ctrl+= /
      // Ctrl+- are the app's zoom-in/out shortcuts and must keep working.
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape') {
        // Own the key: MUI's Dialog closes on Escape on its own, which made
        // "step back out of zoom" impossible — the box closed instead. Capture
        // phase + stopPropagation keeps the event away from MUI's handler.
        e.preventDefault();
        e.stopPropagation();
        stopPan();
        // If zoomed in, Esc first resets the view; a second Esc closes the
        // lightbox. Matches how Apple Preview and Photos behave — Escape
        // doesn't always mean "close", it means "step back".
        if (zoom !== 1) {
          resetView();
          return;
        }
        onClose();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        goPrev();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        goNext();
      } else if (e.key === ' ') {
        // Space toggles play/pause when the current item is a video.
        const video = videoRef.current;
        if (video) {
          e.preventDefault();
          e.stopPropagation();
          if (video.paused) void video.play();
          else video.pause();
        }
      } else if (e.key === '+' || e.key === '=') {
        // '+' / '=' zoom in, '-' / '_' zoom out (keyboard parity with wheel).
        if (!isVideo) {
          e.preventDefault();
          e.stopPropagation();
          zoomIn();
        }
      } else if (e.key === '-' || e.key === '_') {
        if (!isVideo) {
          e.preventDefault();
          e.stopPropagation();
          zoomOut();
        }
      } else if (e.key === '0') {
        // '0' resets to fit — matches the browser-default zoom-reset key.
        if (!isVideo) {
          e.preventDefault();
          e.stopPropagation();
          resetView();
        }
      }
    },
    [onClose, goPrev, goNext, zoom, isVideo, stopPan, zoomIn, zoomOut, resetView]
  );

  const keyHandlerRef = useRef(handleKeyDown);
  useEffect(() => {
    keyHandlerRef.current = handleKeyDown;
  }, [handleKeyDown]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => keyHandlerRef.current(e);
    // Capture phase: runs before MUI's document-level Escape handler.
    document.addEventListener('keydown', handleKey, true);
    return () => document.removeEventListener('keydown', handleKey, true);
  }, [open]);

  if (!current) return null;

  // Encoder returns null only for relative/empty paths, which shouldn't
  // happen for files surfaced by `mediaPlaylist` (those come from
  // `listDirectory` and are always absolute). Treat the failure mode the
  // same as a video-load error so the user sees a message instead of a
  // broken `<video src="null">` element.
  const videoSrc = isVideo ? streamingUrlFor(currentPath ?? '') ?? undefined : undefined;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullScreen
      slotProps={{
        paper: {
          sx: {
            bgcolor: 'rgba(0, 0, 0, 0.92)',
            color: 'common.white',
            display: 'flex',
            flexDirection: 'column',
          },
        },
      }}
    >
      {/* Top bar: filename + counter + zoom controls + close */}
      <LightboxTopBar
        name={current.name}
        position={index + 1}
        total={playlist.length}
        isVideo={isVideo}
        zoom={zoom}
        atFit={zoom === 1 && pan.x === 0 && pan.y === 0}
        onZoomIn={zoomIn}
        onZoomOut={zoomOut}
        onResetZoom={resetView}
        onClose={onClose}
      />

      {/* Main media area */}
      <Box
        sx={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        <Tooltip title={t('previous')}>
          <IconButton
            onClick={goPrev}
            sx={{
              position: 'absolute',
              left: 16,
              top: '50%',
              transform: 'translateY(-50%)',
              color: 'common.white',
              bgcolor: 'rgba(255,255,255,0.1)',
              '&:hover': { bgcolor: 'rgba(255,255,255,0.2)' },
              zIndex: 1,
            }}
          >
            <ChevronLeftIcon />
          </IconButton>
        </Tooltip>

        <Box
          sx={{
            maxWidth: '90vw',
            maxHeight: '85vh',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {error ? (
            <Typography color="error.main">{error}</Typography>
          ) : isVideo && videoSrc ? (
            // B2 fix: stream straight from the file. The main process
            // serves `whale-file://` with Content-Length + Accept-Ranges:
            // bytes so the <video> element can scrub and seek.
            <video
              ref={videoRef}
              src={videoSrc}
              controls
              autoPlay
              preload="metadata"
              onError={() =>
                setError(t('lightboxVideoLoadFailed', { name: current.name }))
              }
              style={{ maxWidth: '100%', maxHeight: '85vh' }}
            />
          ) : loading || !objectUrl ? (
            <Typography color="common.white">{t('loading')}</Typography>
          ) : (
            // P2-1: transform-driven zoom + pan. transform-origin is
            // `center` so the image scales from its midpoint on double-click,
            // and `cursor: zoom-in` at fit invites the gesture. When zoomed
            // past 1, cursor switches to grab/grabbing for the drag-pan.
            <img
              ref={imgRef}
              src={objectUrl}
              alt={current.name}
              /* Off-main-thread decode: a full-resolution photo (kept that
                 way for the 8x zoom) otherwise decodes on the UI thread at
                 first paint and stalls the zoom/pan handlers. */
              decoding="async"
              onDoubleClick={handleImgDoubleClick}
              onMouseDown={handleImgMouseDown}
              draggable={false}
              style={{
                maxWidth: '100%',
                maxHeight: '85vh',
                objectFit: 'contain',
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: 'center center',
                cursor: zoom > 1 ? 'grab' : 'zoom-in',
                userSelect: 'none',
                // `transition` keeps wheel zoom feeling smooth instead of
                // snapping on every notch. Disabled during drag so panning
                // doesn't smear behind the cursor.
                transition: isDragging() ? 'none' : 'transform 0.1s ease-out',
              }}
            />
          )}
        </Box>

        <Tooltip title={t('next')}>
          <IconButton
            onClick={goNext}
            sx={{
              position: 'absolute',
              right: 16,
              top: '50%',
              transform: 'translateY(-50%)',
              color: 'common.white',
              bgcolor: 'rgba(255,255,255,0.1)',
              '&:hover': { bgcolor: 'rgba(255,255,255,0.2)' },
              zIndex: 1,
            }}
          >
            <ChevronRightIcon />
          </IconButton>
        </Tooltip>
      </Box>

      {/* P2-4 filmstrip: bottom thumbnail bar that mirrors `playlist`. Click a
          thumbnail to jump to that item; the current item is highlighted.
          Hidden for very short playlists (≤3) since the prev/next buttons
          are sufficient and the strip would feel redundant. */}
      {playlist.length > 3 && (
        <LightboxFilmstrip
          playlist={playlist}
          currentIndex={index}
          thumbCache={thumbCache}
          onSelect={(i) => setIndex(i)}
        />
      )}
    </Dialog>
  );
}
