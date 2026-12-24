/**
 * Provenance record for paths the main process itself handed to the renderer.
 *
 * Native dialogs return a path the user picked, possibly outside every
 * configured location: `dialog:openImageFile` (the source image for a folder
 * thumbnail / background), `dialog:saveImage` and `dialog:saveText`. The
 * renderer later sends that path back on a channel whose guard would
 * otherwise have to take any string on trust — a compromised renderer could
 * name `C:\Users\x\.ssh\id_rsa` as a thumbnail source and have main decode it
 * into `.whale/`, or drop a file anywhere on disk under the "save as" name.
 *
 * So main remembers what it actually returned, and the consuming handler
 * accepts only those paths: each grant is single-use and expires after a few
 * minutes. The renderer never gets to assert "the user picked this".
 */

/** How long a picked path may sit unused before the renderer must ask again. */
const GRANT_TTL_MS = 10 * 60 * 1000;

/** Ceiling on outstanding grants; the oldest is evicted first. */
const MAX_GRANTS = 8;

export type PickedFilePurpose = 'image-source' | 'image-export' | 'text-export';

/** path → scoped expiry. Insertion order is the eviction order. */
const grants = new Map<string, { expiresAt: number; purpose: PickedFilePurpose }>();

function prune(now: number): void {
  for (const [picked, grant] of grants) {
    if (grant.expiresAt <= now) grants.delete(picked);
  }
}

/**
 * Record a path a native dialog just returned to the renderer.
 * Re-picking the same path refreshes its grant.
 */
export function rememberPickedFile(filePath: string, purpose: PickedFilePurpose = 'image-source'): void {
  const now = Date.now();
  prune(now);
  grants.delete(filePath);
  grants.set(filePath, { expiresAt: now + GRANT_TTL_MS, purpose });
  while (grants.size > MAX_GRANTS) {
    const oldest = grants.keys().next().value;
    if (typeof oldest !== 'string') break;
    grants.delete(oldest);
  }
}

/**
 * True exactly once for a path that was picked recently and not used since.
 * A hit consumes the grant: one dialog answer authorizes one operation.
 */
export function isPickedFile(
  filePath: string,
  purposeOrNow: PickedFilePurpose | number = 'image-source',
  now: number = Date.now()
): boolean {
  if (typeof filePath !== 'string') return false;
  const purpose = typeof purposeOrNow === 'number' ? 'image-source' : purposeOrNow;
  const timestamp = typeof purposeOrNow === 'number' ? purposeOrNow : now;
  const grant = grants.get(filePath);
  if (grant === undefined || grant.purpose !== purpose) return false;
  grants.delete(filePath);
  return grant.expiresAt > timestamp;
}

/** Forgets every outstanding grant (tests, and when the window is reloaded). */
export function clearPickedFiles(): void {
  grants.clear();
}
