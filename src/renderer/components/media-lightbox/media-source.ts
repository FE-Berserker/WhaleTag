/**
 * Where the lightbox gets an item's bytes from (B2 fix, docs/15).
 *
 * Everything goes through the `whale-file://` protocol the main process
 * registers (see main.ts `registerWhaleFileProtocol`): videos stream straight
 * off it with `Content-Range` support, images are fetched once and turned into
 * object URLs by [useImageObjectUrlCache](./useImageObjectUrlCache.ts).
 */
import { isImageFile } from '../../../shared/whale-meta';
import { encodeWhaleFileUrl } from '../../../shared/whale-file-url';
import { fetchWhaleFileBlob, withFallbackMime } from '../../services/whale-file';

/** Maps common image/video extensions to MIME types, as a fallback for a
 *  response whose own Content-Type says nothing usable (see `loadBlobFor`). */
export function mimeTypeOf(name: string): string {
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
export function streamingUrlFor(filePath: string): string | null {
  return encodeWhaleFileUrl(filePath);
}

/**
 * An image's bytes, fetched through the same `whale-file://` protocol the
 * videos stream over (docs/15): the response body is streamed, so a large
 * photo is no longer structured-cloned across the IPC bridge by
 * `fs:readFile` on every open. The Blob is then turned into an object URL,
 * which is what the cache in [useImageObjectUrlCache](./useImageObjectUrlCache.ts)
 * holds — an object URL swaps in instantly when the user pages back to a
 * neighbour, something a re-fetched protocol URL (`Cache-Control: no-cache`)
 * would not.
 */
export async function loadBlobFor(filePath: string, signal?: AbortSignal): Promise<Blob> {
  return withFallbackMime(await fetchWhaleFileBlob(filePath, signal), mimeTypeOf(filePath));
}
