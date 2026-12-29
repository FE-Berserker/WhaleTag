/**
 * Reading a location file in the renderer through the `whale-file://` protocol.
 *
 * `ipcApi.readFile(path)` brings the whole file across the IPC bridge as a
 * structured clone — for a 30 MB photo that is a 30 MB copy in the main
 * process, another in the renderer, and a blocking serialize/deserialize on
 * both sides, every time the lightbox opens it. The protocol that already
 * streams videos serves the same bytes as a response body instead: streamed,
 * range-capable, and guarded by the same `assertWithinAllowedRoot` as every
 * other read (`main.ts` → `registerWhaleFileProtocol`). `fetch` is allowed on
 * the scheme because it is registered with `supportFetchAPI` (docs/13 §3).
 */
import { encodeWhaleFileUrl } from '../../shared/whale-file-url';

export class WhaleFileHttpError extends Error {
  /** The HTTP status, or `0` when the path could not be turned into a URL. */
  readonly status: number;
  constructor(status: number, path: string) {
    // The message is shown in the lightbox's error slot. It deliberately
    // names neither the absolute path nor the protocol's own reason text.
    const name = path.split(/[\\/]/).pop() ?? path;
    super(
      status === 0
        ? `Could not read file (unsupported path): ${name}`
        : `Could not read file (HTTP ${status}): ${name}`
    );
    this.name = 'WhaleFileHttpError';
    this.status = status;
  }
}

/**
 * Fetches `filePath` (an absolute path inside an allowed location) and
 * returns its bytes as a Blob, typed with the protocol's Content-Type.
 * Rejects with a {@link WhaleFileHttpError} when the main process refused
 * (outside every location, protected app data) or the file is gone.
 */
export async function fetchWhaleFileBlob(filePath: string, signal?: AbortSignal): Promise<Blob> {
  // Relative or malformed paths have no URL at all (UNC hosts with odd
  // characters, for one); report that the same way as a refused read.
  const url = encodeWhaleFileUrl(filePath);
  if (!url) throw new WhaleFileHttpError(0, filePath);
  const response = await fetch(url, { signal });
  if (!response.ok) {
    // Drain the (small) error body so the stream is not left dangling.
    await response.text().catch(() => undefined);
    throw new WhaleFileHttpError(response.status, filePath);
  }
  return response.blob();
}

/** Blob types that carry no information for an `<img>`/`<video>` element. */
const UNTYPED = new Set(['', 'application/octet-stream', 'text/plain']);

/**
 * The Blob, re-typed as `fallbackMime` when the protocol could not name a
 * more specific type. `blob.slice` shares the bytes; nothing is copied.
 */
export function withFallbackMime(blob: Blob, fallbackMime: string): Blob {
  if (!UNTYPED.has(blob.type)) return blob;
  return blob.slice(0, blob.size, fallbackMime);
}
