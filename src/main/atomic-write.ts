import path from 'path';
import { randomBytes } from 'crypto';
import { promises as fsp } from 'fs';
import { canonicalPathKey } from './path-fold';

/**
 * Independent hosts and worker threads can share a PID and counter. Use a
 * fresh name for every write and create it exclusively, even after a crash.
 * Keep the basename short even when the target fills a filesystem component.
 */
function tmpPathFor(filePath: string, receipt: boolean): string {
  const nonce = randomBytes(16).toString('hex');
  const key = path.basename(filePath, '.json');
  if (receipt && !/^collection-[0-9a-f]{32}$/.test(key)) throw new Error('Invalid receipt target');
  const owner = receipt ? `${key}-${process.pid}-` : '';
  return path.join(path.dirname(filePath), `.whale-${owner}${nonce}.tmp`);
}

/** Serialize writes per canonical target; unrelated targets still run in parallel. */
const pendingWrites = new Map<string, Promise<void>>();

/**
 * Only a failed write in this module proves its temp is no longer in flight.
 * A paused writer may have closed its descriptor before rename. Neither a
 * legacy PID/counter nor a local PID probe identifies its owner on a share.
 * Leave untracked files (including crash leftovers) alone. This also avoids
 * scanning a potentially huge thumbnail directory on the normal write path.
 */
type FailedTemp = { tmp: string; identity: string };
const failedCleanups = new Map<string, Set<FailedTemp>>();

async function removeFailedTemp(key: string, tmp: string, expected?: string): Promise<void> {
  // On a delayed retry the name could have been reused, or its parent
  // redirected. Refuse to retry if the file changed or has no stable ID.
  const stat = await fsp.lstat(tmp, { bigint: true }).catch(() => null);
  if (!stat?.isFile()) return;
  const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeNs}:${stat.mtimeNs}:${stat.size}`;
  if (expected !== undefined && expected !== identity) return;
  try {
    await fsp.rm(tmp, { force: true });
  } catch {
    // Preserve the write error and retry this exact file on a later write.
    if (stat.ino === 0n) return;
    const temps = failedCleanups.get(key) ?? new Set<FailedTemp>();
    temps.add({ tmp, identity });
    failedCleanups.set(key, temps);
  }
}

/**
 * Shared atomic-write implementation: open a sibling temp file, write through the
 * file descriptor, `datasync` the data to disk, close, and rename over the target.
 *
 * `datasync` before `rename` guarantees that the bytes we are about to make
 * visible via rename have actually reached stable storage. Without it, a crash
 * after rename could expose a partially-flushed temp file as the target,
 * corrupting `.whale/wsd.json` and other critical files.
 *
 * `tmp` lives next to the target (same volume), so the final rename never hits
 * a cross-device (EXDEV) error.
 */
/** Extra knobs shared by the three atomic-write helpers. */
export interface AtomicWriteOptions {
  /** Never replace a name claimed during staging. */
  exclusive?: boolean;
  /**
   * POSIX permission bits for the final file (e.g. `0o600` for documents that
   * hold a bearer token). Omitted means Node's default 0o666 & ~umask.
   * Windows ignores the mode; the option is a no-op there.
   */
  mode?: number;
  /** Only for the local collection journal. Its startup cleanup can tie
   * even an interrupted write to a specific operation and owner process. */
  collectionReceipt?: boolean;
  /**
   * Retry failed temp removals for this target or, for thumbnails, across
   * this cache directory. Both scopes act only on our own failed writes.
   */
  sweepScope?: 'target' | 'directory';
  /** Inspect the identity of the synced staging file before
   * publication. The returned callback runs before failed-temp cleanup. */
  preparePublish?: (tmp: string) => Promise<() => void>;
  /** Synchronous final guard before every rename attempt, including retries. */
  beforePublish?: (filePath: string) => void;
}

/**
 * Waits before each retry of a rename that failed with a transient error.
 * About a second in total: long enough for a scan to let go of the file,
 * short enough to stay well inside the close-time flush grace period.
 */
const RENAME_RETRY_DELAYS_MS = [20, 40, 80, 160, 160, 160, 160, 160] as const;

/**
 * Windows hands a file that was just written to the antivirus scanner, the
 * search indexer or a sync client, which hold it open for a moment without
 * sharing delete access; a rename onto the target, or of the temp, then fails
 * with EPERM, EBUSY or EACCES. Nothing is wrong with the path — the lock is
 * gone milliseconds later — so a single attempt made a tag save or the
 * close-time persist flush fail now and then on machines with real-time
 * scanning. `build-extensions.js` retries the same errors for the same reason.
 */
function isTransientRenameError(error: NodeJS.ErrnoException): boolean {
  return error.code === 'EPERM' || error.code === 'EBUSY' || error.code === 'EACCES';
}

async function renameWithRetry(
  tmp: string, filePath: string, beforePublish: AtomicWriteOptions['beforePublish']
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    // A replacement or permission change can occur during the backoff.
    // Guard failures are definitive, even if their code resembles a busy file.
    beforePublish?.(filePath);
    try {
      await fsp.rename(tmp, filePath);
      return;
    } catch (error) {
      if (
        attempt >= RENAME_RETRY_DELAYS_MS.length ||
        !isTransientRenameError(error as NodeJS.ErrnoException)
      ) {
        throw error;
      }
      await new Promise<void>((resolve) =>
        setTimeout(resolve, RENAME_RETRY_DELAYS_MS[attempt])
      );
    }
  }
}

async function atomicWriteNow(
  filePath: string,
  targetKey: string,
  write: (fd: fsp.FileHandle) => Promise<void>,
  options: AtomicWriteOptions
): Promise<void> {
  const key = options.sweepScope === 'directory' ? path.dirname(targetKey) : targetKey;
  const pending = failedCleanups.get(key);
  if (pending) {
    // Claim this batch before awaiting. Concurrent thumbnails must not retry
    // the same cleanup or lose new failures while it is in progress.
    failedCleanups.delete(key);
    await Promise.all(Array.from(pending, ({ tmp, identity }) => removeFailedTemp(key, tmp, identity)));
  }
  const tmp = tmpPathFor(filePath, options.collectionReceipt === true);
  // An exclusive open failure conveys no ownership. Never remove that path.
  let fd: fsp.FileHandle | undefined = await fsp.open(tmp, 'wx', options.mode);
  let abort: (() => void) | undefined;
  try {
    await write(fd);
    if (options.mode !== undefined) {
      // Harden the same open descriptor before publishing the temp file. A
      // chmod failure must abort the rename instead of silently exposing a
      // token document with permissions wider than the caller requested.
      await fd.chmod(options.mode);
    }
    await fd.datasync();
    await fd.close();
    fd = undefined;
    if (options.preparePublish) abort = await options.preparePublish(tmp);
    if (options.exclusive) {
      options.beforePublish?.(filePath);
      // A link publishes the synced inode atomically or fails with EEXIST.
      // Never fall back to a replacing rename on an unsupported volume.
      await fsp.link(tmp, filePath);
      await removeFailedTemp(key, tmp);
    } else {
      await renameWithRetry(tmp, filePath, options.beforePublish);
    }
  } catch (e) {
    if (fd) {
      await fd.close().catch(() => undefined);
    }
    abort?.();
    await removeFailedTemp(key, tmp);
    throw e;
  }
}

/**
 * Queue writes to the same target to avoid Windows EPERM when two renames race to
 * replace one destination. A failed write does not poison the next queued one.
 */
async function atomicWrite(
  filePath: string,
  write: (fd: fsp.FileHandle) => Promise<void>,
  options: AtomicWriteOptions = {}
): Promise<void> {
  const key = canonicalPathKey(filePath);
  const previous = pendingWrites.get(key) ?? Promise.resolve();
  const run = previous
    .catch(() => undefined)
    .then(() => atomicWriteNow(filePath, key, write, options));
  pendingWrites.set(key, run);
  try {
    await run;
  } finally {
    if (pendingWrites.get(key) === run) pendingWrites.delete(key);
  }
}

/**
 * Writes `data` to `filePath` atomically: write to a sibling temp file, flush
 * data to disk, then rename over the target. A crash mid-write leaves the
 * previous file intact instead of a truncated/corrupt one — critical for the
 * index / sidecar files the app relies on. The temp file is removed if writing
 * or renaming fails.
 */
export async function atomicWriteText(
  filePath: string,
  data: string,
  options?: AtomicWriteOptions
): Promise<void> {
  return atomicWrite(filePath, (fd) => fd.writeFile(data, 'utf8'), options);
}

/** Make a published name durable where Node supports directory fsync.
 * Windows does not expose a syncable directory handle through fs.open. */
export function syncParentDirectory(filePath: string): Promise<void> {
  return syncDirectory(path.dirname(filePath));
}

export async function syncDirectory(directory: string): Promise<void> {
  if (process.platform === 'win32') return;
  const dir = await fsp.open(directory, 'r');
  try {
    await dir.sync();
  } finally {
    await dir.close();
  }
}

/** Atomic write of a JSON value (pretty-printed with 2-space indent). */
export async function atomicWriteJson(
  filePath: string,
  value: unknown,
  options?: AtomicWriteOptions
): Promise<void> {
  await atomicWriteText(filePath, JSON.stringify(value, null, 2), options);
}

/**
 * Atomic write of raw bytes (e.g. a generated thumbnail). Same temp+rename
 * strategy as `atomicWriteText`, but the buffer is written verbatim (no UTF-8
 * encoding). A crash mid-write leaves the previous file intact.
 */
export async function atomicWriteBytes(
  filePath: string,
  data: Buffer,
  options?: AtomicWriteOptions
): Promise<void> {
  // Buffer hits a TS 5.9 + @types/node 20 friction: Buffer.slice().buffer is
  // ArrayBufferLike but writeFile's overload wants ArrayBuffer. Node accepts
  // Buffer at runtime, so assert past the type-only mismatch.
  return atomicWrite(filePath, (fd) => fd.writeFile(data as never), options);
}
