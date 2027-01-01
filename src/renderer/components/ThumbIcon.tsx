import { thumbKey } from '-/services/thumb-key';
import { memo, useLayoutEffect, useRef, useState } from 'react';
import { Box, Skeleton } from '@mui/material';
import FolderIcon from '@mui/icons-material/Folder';

import type { DirEntry } from '../../shared/ipc-types';
import { thumbKindOf } from '../../shared/whale-meta';
import { ipcApi } from '-/services/ipc-api';
import { requestThumbnail } from '-/services/thumbnail-requests';
import { observeThumbVisibility } from '-/services/thumb-visibility';
import FileTypeIcon from './FileTypeIcon';

/**
 * Upper bound on the shared thumbnail data-URL cache. Entries are 10-20 KB
 * data URLs; 800 keeps a few screens' worth of history without pinning tens
 * of MB for the whole session. See the write site in the load effect.
 */
export const THUMB_CACHE_LIMIT = 800;

/**
 * Renders a file's thumbnail (image/video/pdf/office files) or a folder/file
 * glyph at `size` px. Loads the thumbnail lazily on mount; the data URL is
 * cached by path, modification time and size so a cell re-mounting
 * during scroll doesn't re-read from disk.
 *
 * Shared by the list rows (small, 40px) and the grid cells (entrySize). The
 * cache is owned by the parent (`FileList`) and cleared on directory change.
 *
 * Lists and grids schedule visible cells first, then a small lookahead.
 * Other views share one IntersectionObserver.
 */
function ThumbIconBase({
  entry,
  thumbCache,
  size,
  rounded = 6,
  objectFit = 'cover',
}: {
  entry: DirEntry;
  thumbCache: Map<string, string>;
  size: number;
  /** Corner radius for the rendered image (px). */
  rounded?: number;
  /** How the thumbnail image should fill its box. */
  objectFit?: 'cover' | 'contain';
}) {
  const { isDirectory, path, metadataPending } = entry;
  const kind = isDirectory ? null : thumbKindOf(entry.name);
  const canThumb = kind !== null;

  const cacheKey = thumbKey(entry);
  // A recycled row must never display the last entry's image, including the
  // render before the old effect is cleaned up. A failed load is local to
  // this key and falls back to a glyph; it is never put in the shared cache.
  const cached = thumbCache.get(cacheKey);
  const [result, setResult] = useState<{ key: string; url: string | null } | undefined>(
    () => cached ? { key: cacheKey, url: cached } : undefined
  );
  const loaded = cached !== undefined || result?.key === cacheKey;
  const dataUrl = cached ?? (result?.key === cacheKey ? result.url : null);

  // A stable wrapper lets the visibility tracker survive content swaps.
  const rootRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (!isDirectory && !canThumb) return undefined;

    const el = rootRef.current;
    if (!el) return undefined;

    // Retain the visible result even if a later scroll evicts its cache entry.
    const hit = thumbCache.get(cacheKey);
    if (hit) {
      setResult((prev) =>
        prev?.key === cacheKey && prev.url === hit ? prev : { key: cacheKey, url: hit }
      );
      return undefined;
    }

    let complete = false;
    let unsubscribe: (() => void) | undefined;
    const receive = (url: string | null) => {
      complete = !!url;
      if (url && !metadataPending) {
        if (!thumbCache.has(cacheKey) && thumbCache.size >= THUMB_CACHE_LIMIT) {
          const oldest = thumbCache.keys().next().value;
          if (oldest !== undefined) thumbCache.delete(oldest);
        }
        thumbCache.set(cacheKey, url);
      }
      setResult({ key: cacheKey, url });
    };

    const detach = observeThumbVisibility(el, (visible, prefetch = false) => {
      unsubscribe?.();
      unsubscribe = undefined;
      if (!visible || complete) return;
      // The tray or another cell may have filled the cache since mount.
      const hit = thumbCache.get(cacheKey);
      if (hit) {
        receive(hit);
        return;
      }
      unsubscribe = requestThumbnail(
        cacheKey,
        () => isDirectory ? ipcApi.loadFolderThumbnail(path) : ipcApi.getThumbnail(path),
        receive,
        { image: kind === 'image', prefetch }
      );
    });

    return () => {
      unsubscribe?.();
      detach();
    };
  }, [cacheKey, canThumb, kind, thumbCache, isDirectory, path, metadataPending]);

  const renderFolder = (dataUrlValue: string | null) => {
    if (dataUrlValue) {
      return (
        <Box
          sx={{
            position: 'relative',
            width: size,
            height: size,
            // Raw px: `borderRadius: rounded` in sx would be multiplied by
            // theme.shape.borderRadius (8), turning a 40px folder thumb into a
            // ~circle. The file `<img>` below uses an inline px style, so match
            // it here to keep folders and files the same square-with-radius.
            borderRadius: `${rounded}px`,
            overflow: 'hidden',
          }}
        >
          <img
            src={dataUrlValue}
            alt=""
            style={{
              width: size,
              height: size,
              objectFit,
              display: 'block',
            }}
          />
          <Box
            sx={{
              position: 'absolute',
              bottom: 2,
              right: 2,
              width: Math.max(14, size * 0.28),
              height: Math.max(14, size * 0.28),
              borderRadius: '50%',
              bgcolor: 'background.paper',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: 1,
              opacity: 0.92,
            }}
          >
            <FolderIcon
              sx={{
                fontSize: Math.max(10, size * 0.18),
                color: 'primary.main',
              }}
            />
          </Box>
        </Box>
      );
    }
    return <FolderIcon sx={{ fontSize: size }} />;
  };

  const renderFile = (dataUrlValue: string | null) => {
    if (!canThumb) {
      return <FileTypeIcon name={entry.name} size={size} />;
    }
    if (dataUrlValue) {
      return (
        <img
          src={dataUrlValue}
          alt=""
          style={{
            width: size,
            height: size,
            objectFit,
            borderRadius: rounded,
            display: 'block',
          }}
        />
      );
    }
    // Load finished with no thumbnail (no embedded cover / failed conversion):
    // show a type glyph rather than an endless skeleton.
    if (loaded) {
      return <FileTypeIcon name={entry.name} size={size} />;
    }
    return <Skeleton variant="rectangular" width={size} height={size} />;
  };

  return (
    <div
      ref={rootRef}
      style={{ display: 'inline-flex', width: size, height: size }}
    >
      {entry.isDirectory ? renderFolder(dataUrl) : renderFile(dataUrl)}
    </div>
  );
}

/**
 * P2-5 (perf audit): memo'd so a row/grid/gantt/gallery cell re-rendering on
 * hover, selection, or drop doesn't tear down + rebuild its IntersectionObserver
 * subscription when the cell's identity is unchanged. Props are all primitive or
 * reference-stable: `entry` (a DirEntry ref from `entries`), `thumbCache`
 * (FileList-owned Map, useMemo'd), and numeric/string sizes. The thumbnail
 * itself keeps updating via the component's own `useState` once a load resolves,
 * so memoizing does not freeze the fill-in — same model as the memo'd `Row`.
 */
export default memo(ThumbIconBase);
