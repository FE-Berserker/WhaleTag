import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Box,
  Dialog,
  IconButton,
  Tooltip,
  Typography,
  Stack,
  useTheme,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ZoomInIcon from '@mui/icons-material/ZoomIn';
import ZoomOutIcon from '@mui/icons-material/ZoomOut';
import RestartAltIcon from '@mui/icons-material/RestartAlt';

import type { DirEntry } from '../../shared/ipc-types';
import { isImageFile, isVideoFile } from '../../shared/whale-meta';
import { mediaPlaylist, wrapIndex } from '../domain/gallery';
import { encodeWhaleFileUrl } from '../../shared/whale-file-url';
import { fetchWhaleFileBlob, withFallbackMime } from '../services/whale-file';
import { bindWindowPan } from './media-pan';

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

/** Maps common image/video extensions to MIME types, as a fallback for a
 *  response whose own Content-Type says nothing usable (see `loadBlobFor`). */
function mimeTypeOf(name: string): string {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  const map: Record<string, string> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
    bmp: 'image/bmp',
    avif: 'image/avif',
    tiff: 'image/tiff',
    tif: 'image/tiff',
    ico: 'image/x-icon',
    svg: 'image/svg+xml',
    mp4: 'video/mp4',
    webm: 'video/webm',
    ogv: 'video/ogg',
    m4v: 'video/mp4',
    mkv: 'video/x-matroska',
    mov: 'video/quicktime',
    avi: 'video/x-msvideo',
    '3gp': 'video/3gpp',
  };
  return map[ext] || (isImageFile(name) ? 'image/jpeg' : 'video/mp4');
}

/**
 * Build a `whale-file://` URL for streaming playback. The main process
 * registers this scheme (see main.ts `registerWhaleFileProtocol`); it
 * streams the file with createReadStream + Content-Range so `<video>` can
 * scrub without buffering the whole file. The encoder/decoder pair lives
 * in `src/shared/whale-file-url.ts` — both ends import from there so
 * round-trip is guaranteed and `whale-file-url.test.ts` locks it down.
 */
function streamingUrlFor(filePath: string): string | null {
  return encodeWhaleFileUrl(filePath);
}

/**
 * An image's bytes, fetched through the same `whale-file://` protocol the
 * videos stream over (docs/15): the response body is streamed, so a large
 * photo is no longer structured-cloned across the IPC bridge by
 * `fs:readFile` on every open. The Blob is then turned into an object URL,
 * which is what the LRU below holds — an object URL swaps in instantly when
 * the user pages back to a neighbour, something a re-fetched protocol URL
 * (`Cache-Control: no-cache`) would not.
 */
async function loadBlobFor(filePath: string): Promise<Blob> {
  return withFallbackMime(await fetchWhaleFileBlob(filePath), mimeTypeOf(filePath));
}

/**
 * Full-screen image/video lightbox with prev/next navigation and keyboard
 * shortcuts. The playlist is filtered to only image/video files from the
 * provided entries.
 *
 * B2 fix: videos no longer read the entire file into memory. They play
 * straight from `whale-file://` so multi-GB files scrub without OOM'ing the
 * renderer. Images are fetched over the same protocol (`loadBlobFor`) and
 * kept as object URLs, which makes memory cleanup simple via the LRU below.
 *
 * P1-3 (preload adjacent): when the user navigates to index N, the loader
 * also fetches index N-1 and N+1 (images only — videos
 * stream instantly via whale-file://, no point preloading). On ←/→ the
 * current image is already a hot object URL, so there's no loading flash.
 *
  * P1-4 (immediate reclaim): URLs in the LRU window (current ± 1) are kept
  * alive; anything outside the window is `URL.revokeObjectURL`'d on the
  * next navigation. Previously all URLs survived until close/unmount, so
  * walking through a 100-image album accumulated 100 blobs in memory. Now
  * we cap steady-state at ~3 blobs (the visible image plus its neighbors).
 *
 * P3-19 (one read per path): both loaders go through `loadIntoCache`, which
 * keeps at most one `loadBlobFor` in flight per path. Before, a cache miss
 * on the current image read the file twice (once for the loader, once for
 * the preloader's pass over the same slot), and a neighbour preload still in
 * flight when the user navigated into its slot was thrown away and read
 * again. Images are still decoded at full resolution on purpose: the zoom
 * controls go to 8x, and a decode-time downscale would blur exactly that.
 */
export default function MediaLightbox({
  open,
  entries,
  initialIndex,
  onClose,
  thumbCache,
}: MediaLightboxProps) {
  const theme = useTheme();
  const { t } = useTranslation();
  const playlist = useMemo(() => mediaPlaylist(entries), [entries]);
  const [index, setIndex] = useState(initialIndex);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // P1-3/P1-4: path → blob URL LRU. Replaces the old `revokedRef` set that
  // survived until close/unmount. Now we prune on every navigation to keep
  // only the visible image and its ±1 neighbors in memory.
  const urlsByPathRef = useRef<Map<string, string>>(new Map());
  // P3-19: path → the read in flight for it, resolving to the object URL it
  // stored (null when the result was no longer wanted — see `loadIntoCache`).
  const inflightRef = useRef<Map<string, Promise<string | null>>>(new Map());
  // The paths the current window (index ± 1) wants to keep. A read checks
  // this WHEN IT LANDS, not when it starts: navigation may have moved the
  // window onto or away from its path while the bytes were in flight.
  const preloadKeepRef = useRef<Set<string>>(new Set());
  // Bumped whenever the cache is emptied (close, unmount). A read started in
  // an earlier session must never store into the emptied map.
  const sessionRef = useRef(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  // The currently-shown entry's path is a stable string; the load effect keys
  // off it (NOT the playlist array, which gets a fresh reference every render
  // and would otherwise cancel each in-flight read before it resolves).
  const current = playlist[index];
  const currentPath = current?.path;
  const isVideo = current ? isVideoFile(current.name) : false;

  // P1-4: revoke everything outside the current LRU window. Called after
  // preloads complete and whenever the index changes.
  const pruneOutsideWindow = useCallback(
    (keepPaths: Set<string>) => {
      const urls = urlsByPathRef.current;
      for (const [path, url] of urls) {
        if (!keepPaths.has(path)) {
          URL.revokeObjectURL(url);
          urls.delete(path);
        }
      }
    },
    []
  );

  // Reset state on close. Pruning the LRU also happens here so closing +
  // reopening the lightbox doesn't keep stale blobs around.
  useEffect(() => {
    if (open) {
      setIndex(initialIndex);
    } else {
      setObjectUrl(null);
      setError(null);
      // A read still in flight belongs to the session that just ended: the
      // bump stops it from storing when it lands, and clearing the in-flight
      // map makes a reopen start a fresh read instead of joining it.
      sessionRef.current += 1;
      inflightRef.current.clear();
      for (const url of urlsByPathRef.current.values()) {
        URL.revokeObjectURL(url);
      }
      urlsByPathRef.current.clear();
    }
  }, [open, initialIndex]);

  /**
   * `path` → object URL already in the cache, or the one read in flight for
   * it, starting that read if there is none. Resolves `null` when the result
   * was no longer wanted by the time it landed (the window moved off the
   * path, or the lightbox closed meanwhile) — the object URL is revoked then
   * and never cached. Rejects with the read error when the fetch failed.
   */
  const loadIntoCache = useCallback((path: string): Promise<string | null> => {
    const cached = urlsByPathRef.current.get(path);
    if (cached) return Promise.resolve(cached);
    const running = inflightRef.current.get(path);
    if (running) return running;
    const session = sessionRef.current;
    // A holder, so the read can compare itself against the map from inside
    // its own `finally` (`const read = (… read …)()` is TS2454).
    const started: { read?: Promise<string | null> } = {};
    started.read = (async (): Promise<string | null> => {
      try {
        const blob = await loadBlobFor(path);
        const url = URL.createObjectURL(blob);
        const wanted =
          session === sessionRef.current &&
          preloadKeepRef.current.has(path) &&
          !urlsByPathRef.current.has(path);
        if (wanted) {
          urlsByPathRef.current.set(path, url);
          return url;
        }
        URL.revokeObjectURL(url);
        return null;
      } finally {
        // Identity, not just the key: the map was cleared on close, and a
        // reopen may already have started a fresh read for this path.
        if (inflightRef.current.get(path) === started.read) inflightRef.current.delete(path);
      }
    })();
    const read = started.read;
    inflightRef.current.set(path, read);
    return read;
  }, []);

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
    const existing = urlsByPathRef.current.get(currentPath);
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
  }, [open, currentPath, current.name, isVideo, loadIntoCache, t]);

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
    preloadKeepRef.current = keep;
    // Kick off any missing window slot (skip videos — streaming is instant).
    // A neighbour's failure is non-fatal and silent; the current slot's is
    // reported by the load effect, which shares the very same read.
    for (const path of keep) {
      if (urlsByPathRef.current.has(path)) continue;
      const entry = playlist.find((e) => e.path === path);
      if (!entry) continue;
      if (isVideoFile(entry.name)) continue;
      void loadIntoCache(path).catch(() => {
        /* ignore — neighbor preload failures are non-fatal */
      });
    }
    // P1-4: prune URLs that fell outside the window. Defer one tick so
    // newly-preloaded neighbors can register before we evict.
    const t = window.setTimeout(() => pruneOutsideWindow(keep), 0);
    return () => {
      window.clearTimeout(t);
    };
  }, [open, index, playlist, pruneOutsideWindow, loadIntoCache]);

  // Final cleanup on unmount (component truly going away, not just close).
  useEffect(() => {
    // Capture the map instance for the cleanup: reading `urlsByPathRef.current`
    // inside the teardown would observe whatever the ref points at later.
    const urls = urlsByPathRef.current;
    return () => {
      sessionRef.current += 1;
      for (const url of urls.values()) {
        URL.revokeObjectURL(url);
      }
      urls.clear();
    };
  }, []);

  const goPrev = useCallback(() => {
    setIndex((i) => wrapIndex(i - 1, playlist.length));
  }, [playlist.length]);

  const goNext = useCallback(() => {
    setIndex((i) => wrapIndex(i + 1, playlist.length));
  }, [playlist.length]);

  // P2-1: zoom + pan state for the image (videos are skipped — scrubbing is
  // already provided by the native <video controls>). Reset to fit (1) every
  // time the user navigates to a new item, so ←/→ always starts at the same
  // composition rather than carrying over a random zoom from the previous one.
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [currentPath]);

  // Wheel zoom: capped at 0.5x (well below fit) and 8x. Each wheel notch
  // multiplies by 1.15 in or 1/1.15 out, clamped at the bounds.
  //
  // React's synthetic onWheel is passive by default — to call preventDefault
  // we have to attach via addEventListener with `passive: false`. Without
  // this, the page would scroll while the user tries to zoom the image.
  // The handler is keyed on `[isVideo, objectUrl]` so it re-binds when the
  // media changes (img element is replaced for each new image).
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

  // Drag-to-pan: only active when zoomed in. Tracking starts on mouse-down
  // anywhere on the image (so the cursor doesn't have to be over a specific
  // pixel) and ends on mouse-up at the window level so a release outside
  // the image still terminates the gesture cleanly.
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
  }, [open, currentPath, stopPan]);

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
          setZoom(1);
          setPan({ x: 0, y: 0 });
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
          setZoom((z) => Math.min(8, z * 1.25));
        }
      } else if (e.key === '-' || e.key === '_') {
        if (!isVideo) {
          e.preventDefault();
          e.stopPropagation();
          setZoom((z) => Math.max(0.5, z / 1.25));
        }
      } else if (e.key === '0') {
        // '0' resets to fit — matches the browser-default zoom-reset key.
        if (!isVideo) {
          e.preventDefault();
          e.stopPropagation();
          setZoom(1);
          setPan({ x: 0, y: 0 });
        }
      }
    },
    [onClose, goPrev, goNext, zoom, isVideo, stopPan]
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
      <Stack
        sx={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          px: 2,
          py: 1,
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          zIndex: 1,
          background:
            theme.palette.mode === 'dark'
              ? 'linear-gradient(to bottom, rgba(0,0,0,0.7), transparent)'
              : 'linear-gradient(to bottom, rgba(0,0,0,0.4), transparent)',
        }}
      >
        <Typography variant="body2" sx={{ color: 'common.white' }} noWrap>
          {current.name} ({index + 1} / {playlist.length})
        </Typography>
        {/* P2-1: image-only zoom controls. Hidden for video because
            <video controls> already provides browser-native zoom/scrub and
            we don't want to compete with that UI. The percentage readout
            doubles as a reset hint — click resets via the icon button. */}
        {!isVideo && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
            <Tooltip title={t('zoomOut')}>
              <span>
                <IconButton
                  size="small"
                  onClick={() => setZoom((z) => Math.max(0.5, z / 1.25))}
                  disabled={zoom <= 0.5}
                  sx={{ color: 'common.white' }}
                >
                  <ZoomOutIcon fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
            <Typography
              variant="caption"
              sx={{
                color: 'common.white',
                minWidth: 44,
                textAlign: 'center',
                fontVariantNumeric: 'tabular-nums',
                opacity: 0.9,
              }}
            >
              {Math.round(zoom * 100)}%
            </Typography>
            <Tooltip title={t('zoomIn')}>
              <span>
                <IconButton
                  size="small"
                  onClick={() => setZoom((z) => Math.min(8, z * 1.25))}
                  disabled={zoom >= 8}
                  sx={{ color: 'common.white' }}
                >
                  <ZoomInIcon fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
            <Tooltip title={t('resetZoom')}>
              <span>
                <IconButton
                  size="small"
                  onClick={() => {
                    setZoom(1);
                    setPan({ x: 0, y: 0 });
                  }}
                  disabled={zoom === 1 && pan.x === 0 && pan.y === 0}
                  sx={{ color: 'common.white' }}
                >
                  <RestartAltIcon fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
          </Box>
        )}
        <Tooltip title={t('close')}>
          <IconButton onClick={onClose} sx={{ color: 'common.white' }}>
            <CloseIcon />
          </IconButton>
        </Tooltip>
      </Stack>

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
                transition: dragStateRef.current ? 'none' : 'transform 0.1s ease-out',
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

/** Clamp an explicitly requested page so previous/next-window controls can
 * reach any playlist cell without rendering the full playlist. */
export function filmstripPage(
  length: number,
  requestedStart: number,
  radius = 20
): { start: number; end: number } {
  const safeLength = Math.max(0, Math.floor(length));
  if (safeLength === 0) return { start: 0, end: 0 };
  const safeRadius = Math.max(0, Math.floor(radius));
  const size = Math.min(safeLength, safeRadius * 2 + 1);
  const desired = Number.isFinite(requestedStart)
    ? Math.floor(requestedStart)
    : 0;
  const start = Math.max(0, Math.min(desired, safeLength - size));
  return { start, end: start + size };
}

/** Return a bounded, half-open index window centered on the active item. */
export function filmstripWindow(
  length: number,
  currentIndex: number,
  radius = 20
): { start: number; end: number } {
  const safeLength = Math.max(0, Math.floor(length));
  if (safeLength === 0) return { start: 0, end: 0 };
  const safeRadius = Math.max(0, Math.floor(radius));
  const size = Math.min(safeLength, safeRadius * 2 + 1);
  const safeIndex = Number.isFinite(currentIndex)
    ? Math.min(safeLength - 1, Math.max(0, Math.floor(currentIndex)))
    : 0;
  const start = Math.max(
    0,
    Math.min(safeIndex - safeRadius, safeLength - size)
  );
  return { start, end: start + size };
}

/**
 * P2-4 subcomponent: horizontal filmstrip rendered at the bottom of the
 * lightbox. Each cell is a fixed-size thumbnail (48px) with a name label;
 * the current cell is highlighted with a primary outline so the user
 * always sees where they are in the playlist. The strip auto-scrolls
 * horizontally to keep the current item in view — implemented with
 * `scrollIntoView({ inline: 'center' })` on the active cell.
 *
 * We don't pull in the heavyweight `ThumbIcon` here (it owns an
 * IntersectionObserver + queue, overkill for a strip that's already
 * visible). For each cell we just look up the parent `thumbCache` by
 * `${path}|${modified}` (same key ThumbIcon uses) and render the data URL
 * as an `<img>`. If absent, fall back to a file-type icon so the strip
 * still gives a visual cue for every entry.
 */
function LightboxFilmstrip({
  playlist,
  currentIndex,
  thumbCache,
  onSelect,
}: {
  playlist: DirEntry[];
  currentIndex: number;
  thumbCache?: Map<string, string>;
  onSelect: (index: number) => void;
}) {
  const stripRef = useRef<HTMLDivElement | null>(null);
  const cellRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const { t } = useTranslation();
  const [startOverride, setStartOverride] = useState<number | null>(null);
  const automaticWindow = filmstripWindow(playlist.length, currentIndex);
  const { start, end } =
    startOverride === null
      ? automaticWindow
      : filmstripPage(playlist.length, startOverride);
  const pageSize = Math.max(1, end - start);
  const visibleEntries = playlist.slice(start, end);

  // A manual page only browses the strip. Choosing a cell (or keyboard
  // navigation) returns the bounded window to the active item.
  useEffect(() => {
    setStartOverride(null);
  }, [currentIndex, playlist]);

  // Auto-scroll the active cell into view on index change. `inline: 'center'`
  // keeps the current item visually centered rather than hugging an edge,
  // which feels better when navigating via ←/→.
  useEffect(() => {
    const el = cellRefs.current[currentIndex];
    if (el)
      el.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
        inline: 'center',
      });
  }, [currentIndex, start]);

  return (
    <Box
      ref={stripRef}
      sx={{
        position: 'absolute',
        bottom: 0,
        left: 0,
        right: 0,
        height: 88,
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        padding: '8px 16px',
        overflowX: 'auto',
        overflowY: 'hidden',
        // Match the top bar's gradient for visual symmetry.
        background:
          'linear-gradient(to top, rgba(0,0,0,0.7) 0%, rgba(0,0,0,0.3) 70%, transparent 100%)',
        zIndex: 1,
        // Hide scrollbar visually but keep wheel-scroll accessible. The
        // MUI styled scrollbar would clash with the dark background.
        '&::-webkit-scrollbar': { height: 4 },
        '&::-webkit-scrollbar-thumb': {
          backgroundColor: 'rgba(255,255,255,0.3)',
          borderRadius: 2,
        },
      }}
    >
      <IconButton
        size="small"
        aria-label={t('previous')}
        title={t('previous')}
        data-testid="filmstrip-previous-window"
        disabled={start === 0}
        onClick={() =>
          setStartOverride(
            filmstripPage(playlist.length, start - pageSize).start
          )
        }
        sx={{
          flex: '0 0 auto',
          position: 'sticky',
          left: 0,
          zIndex: 2,
          width: 32,
          height: 48,
          color: 'common.white',
          background: 'rgba(0,0,0,0.55)',
        }}
      >
        <ChevronLeftIcon />
      </IconButton>
      {visibleEntries.map((entry, offset) => {
        const i = start + offset;
        const cacheKey = `${entry.path}|${entry.modified}`;
        const thumb = thumbCache?.get(cacheKey);
        const active = i === currentIndex;
        return (
          <Box
            key={entry.path}
            component="button"
            ref={(el: HTMLButtonElement | null) => {
              cellRefs.current[i] = el;
            }}
            type="button"
            onClick={() => {
              setStartOverride(null);
              onSelect(i);
            }}
            title={entry.name}
            sx={{
              flex: '0 0 auto',
              width: 48,
              height: 48,
              padding: 0,
              border: 'none',
              borderRadius: 0.5,
              cursor: 'pointer',
              background: 'rgba(255,255,255,0.06)',
              overflow: 'hidden',
              position: 'relative',
              // Active cell stands out with a 2px primary outline; hover
              // gives a subtler highlight so the user can preview click
              // targets before committing.
              outline: active ? '2px solid' : '2px solid transparent',
              outlineColor: active ? 'primary.main' : 'transparent',
              outlineOffset: 2,
              transition: 'outline-color 0.1s',
              '&:hover': { background: 'rgba(255,255,255,0.12)' },
            }}
          >
            {thumb ? (
              <img
                src={thumb}
                alt={entry.name}
                style={{
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  display: 'block',
                }}
              />
            ) : (
              <Box
                sx={{
                  width: '100%',
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'common.white',
                  fontSize: 18,
                  opacity: 0.7,
                }}
              >
                {isVideoFile(entry.name) ? '▶' : '🖼'}
              </Box>
            )}
          </Box>
        );
      })}
      <IconButton
        size="small"
        aria-label={t('next')}
        title={t('next')}
        data-testid="filmstrip-next-window"
        disabled={end >= playlist.length}
        onClick={() =>
          setStartOverride(
            filmstripPage(playlist.length, start + pageSize).start
          )
        }
        sx={{
          flex: '0 0 auto',
          position: 'sticky',
          right: 0,
          zIndex: 2,
          width: 32,
          height: 48,
          color: 'common.white',
          background: 'rgba(0,0,0,0.55)',
        }}
      >
        <ChevronRightIcon />
      </IconButton>
    </Box>
  );
}
