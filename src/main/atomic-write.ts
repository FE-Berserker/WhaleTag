import path from 'path';
import { promises as fsp } from 'fs';
import { canonicalPathKey } from './path-fold';

/**
 * Monotonic counter making each temp filename unique within this process. Two
 * concurrent writes to the SAME target would otherwise share `${target}.${pid}.tmp`
 * (same pid), and the first rename would leave the second renaming a vanished
 * temp (ENOENT). The counter gives every in-flight write its own temp file.
 */
let tmpCounter = 0;
function tmpPathFor(filePath: string): string {
  tmpCounter += 1;
  return `${filePath}.${process.pid}.${tmpCounter}.tmp`;
}

/**
 * Targets whose stale temps have already been swept this session. The sweep
 * `readdir`s the whole target directory (expensive in high-cardinality dirs
 * like `.whale/thumbs/`), and atomic writes are extremely frequent (every
 * sidecar / index / thumbnail / folder-meta write) — so re-sweeping the same
 * target on every write is O(n) per write, O(n²) over n thumbnails. Stale temps
 * only arise from actual crashes (a normal write renames/removes its own temp),
 * and a lingering temp from a LATER crash has a unique name (pid + counter) and
 * can't collide with future writes — it just waits for the next session's first
 * sweep. So memoizing per-target is safe.
 */
const sweptTargets = new Set<string>();
const sweptDirectories = new Set<string>();
/** Live temps in this process must survive another target's directory sweep. */
const activeTemps = new Set<string>();

/** Serialize writes per canonical target; unrelated targets still run in parallel. */
const pendingWrites = new Map<string, Promise<void>>();

/**
 * `pendingWrites` / `sweptTargets` are keyed by {@link canonicalPathKey}: one
 * key per target regardless of `.`/separator/case spelling or symlink alias.
 */

/**
 * Removes stale temp files left by previous crashed writes of the same target.
 * The caller serializes same-target writes, so every matching temp here is from
 * an earlier crash rather than another in-flight write in this process.
 */
async function removeStaleTempsFor(
  filePath: string,
  scope: 'target' | 'directory'
): Promise<void> {
  const dir = path.dirname(filePath);
  // A thumbnail batch shares the directory sweep. Avoid resolving each
  // not-yet-created output (and its parent) again for the unused target key.
  const directory = scope === 'directory';
  const swept = directory ? sweptDirectories : sweptTargets;
  const key = canonicalPathKey(directory ? dir : filePath);
  if (swept.has(key)) return;
  const base = path.basename(filePath);
  try {
    const entries = await fsp.readdir(dir);
    await Promise.all(
      entries
        .filter((entry) => {
          if (scope === 'directory') {
            const match = /^(.*)\.(\d+)\.\d+\.tmp$/.exec(entry);
            if (!match) return false;
            const tempPath = path.join(dir, entry);
            if (activeTemps.has(canonicalPathKey(tempPath))) return false;
            const pid = Number(match[2]);
            if (pid === process.pid) return true;
            try {
              process.kill(pid, 0);
              return false; // A live app instance may still be writing this temp.
            } catch (error) {
              // EPERM also means a process exists; only ESRCH proves it is gone.
              return (error as NodeJS.ErrnoException).code === 'ESRCH';
            }
          }
          if (!entry.startsWith(`${base}.`)) return false;
          // Match only `${target}.${pid}.${counter}.tmp`. A plain prefix +
          // suffix check would also treat `foo.jpg.123.1.tmp` as a stale temp
          // for target `foo` and could delete that other target's live write.
          return /^\d+\.\d+\.tmp$/.test(entry.slice(base.length + 1));
        })
        .map((entry) => fsp.rm(path.join(dir, entry), { force: true }))
    );
    swept.add(key);
  } catch {
    // Directory may not exist or be unreadable; ignore. The actual write will
    // surface any real permission problem.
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
  /**
   * POSIX permission bits for the final file (e.g. `0o600` for documents that
   * hold a bearer token). Omitted means Node's default 0o666 & ~umask.
   * Windows ignores the mode; the option is a no-op there.
   */
  mode?: number;
  /**
   * High-cardinality cache directories (thumbnails) can sweep all dead temps
   * once per session instead of rescanning the directory for every new target.
   * Ordinary document writes retain the narrower target-only sweep.
   */
  sweepScope?: 'target' | 'directory';
  /** Synchronous final guard, run with no intervening await before rename. */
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

async function renameWithRetry(tmp: string, filePath: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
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
  write: (fd: fsp.FileHandle) => Promise<void>,
  options: AtomicWriteOptions
): Promise<void> {
  const tmp = tmpPathFor(filePath);
  const tmpKey = canonicalPathKey(tmp);
  activeTemps.add(tmpKey);
  let fd: fsp.FileHandle | undefined;
  try {
    await removeStaleTempsFor(filePath, options.sweepScope ?? 'target');
    fd = await fsp.open(tmp, 'w', options.mode);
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
    options.beforePublish?.(filePath);
    await renameWithRetry(tmp, filePath);
  } catch (e) {
    if (fd) {
      await fd.close().catch(() => undefined);
    }
    const removed = await fsp.rm(tmp, { force: true }).then(
      () => true,
      () => false
    );
    if (!removed) {
      // The temp outlives this write. The stale-temp sweep runs once per
      // target (or directory) per session and has already run, so forget that
      // it did: the next write here sweeps again and picks this one up.
      const scope = options.sweepScope ?? 'target';
      const swept = scope === 'directory' ? sweptDirectories : sweptTargets;
      swept.delete(canonicalPathKey(scope === 'directory' ? path.dirname(filePath) : filePath));
    }
    throw e;
  } finally {
    activeTemps.delete(tmpKey);
  }
}

/**
 * Queue writes to the same target. Besides keeping the stale-temp sweep away
 * from live temp files, this avoids Windows EPERM when two renames race to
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
    .then(() => atomicWriteNow(filePath, write, options));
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
