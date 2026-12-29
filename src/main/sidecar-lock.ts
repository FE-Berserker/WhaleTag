import { randomBytes, createHash } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { promises as fsp } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { META_DIR, FOLDER_SIDECAR_FILE } from '../shared/whale-meta';
import { assertWritable } from './allowed-roots';
import { withLock } from './dir-lock';
import { assertRealMetaPath } from './meta-dir';

const waiting = channel('whaletag.sidecar.lock.wait');
const host = createHash('sha256').update(process.platform + '/' + hostname()).digest('hex').slice(0, 24);
const ownerFormat = /^([a-f0-9]{24})\.([1-9]\d{0,9})\.([a-f0-9]{32})$/;

function ownerExited(name: string): boolean {
  const match = ownerFormat.exec(name);
  if (!match || match[1] !== host) return false;
  const pid = Number(match[2]);
  if (pid > 0x7fffffff) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // An inaccessible process, a reused PID or a writer on another machine
    // must never be evicted on the strength of an elapsed timeout.
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

/** Never recursively remove a lock. A racing reaper can only remove the
 * exact token it observed, and rmdir cannot remove a new non-empty owner. */
async function removeEmpty(dir: string, lock: string): Promise<void> {
  // The owner and a waiter can both try to remove the now empty directory.
  // On Windows a pending deletion may briefly look like access denied.
  // Retry only rmdir, never the completed mutation or a successor's token.
  const delays = [10, 30, 90];
  for (let attempt = 0; ; attempt++) {
    try {
      assertRealMetaPath(dir, lock);
      await fsp.rmdir(lock);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTEMPTY' || code === 'EEXIST') return;
      if (attempt >= delays.length || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) throw error;
      await delay(delays[attempt]);
    }
  }
}

async function contended(dir: string, lock: string): Promise<boolean> {
  assertRealMetaPath(dir, lock);
  try {
    const owners = await fsp.readdir(lock);
    if (owners.length) {
      if (owners.length !== 1 || !ownerExited(owners[0])) return true;
      const token = path.join(lock, owners[0]);
      assertRealMetaPath(dir, token);
      await fsp.rmdir(token);
    }
    // A writer may also have exited between removing its token and rmdir.
    await removeEmpty(dir, lock);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Publish a populated directory in one rename. Neither POSIX nor Windows
 * replaces a non-empty destination directory. No reader can mistake a writer
 * paused before recording its identity for a crashed one.
 */
async function acquire(dir: string, staging: string, lock: string): Promise<void> {
  const deadline = performance.now() + 5000;
  let backoff = 10;
  let notified = false;
  for (;;) {
    assertRealMetaPath(dir, lock);
    try {
      await fsp.rename(staging, lock);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Windows also reports EPERM/EACCES when the destination exists.
      if (!['ENOTEMPTY', 'EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) throw error;
      const busy = await contended(dir, lock);
      if (busy && !notified) {
        waiting.publish({ dir });
        notified = true;
      }
      if (performance.now() >= deadline) {
        if (!busy) throw error;
        throw Object.assign(new Error(`Sidecar busy, retry the write: ${lock}`), { code: 'EBUSY' });
      }
    }
    await delay(backoff);
    backoff = Math.min(100, backoff * 2);
  }
}

/** All wsd.json writers acquire in the same order, then re-read under both
 * locks. Never nest this within withLock(dir) or hold it across directories. */
export function withSidecarWriteLock<T>(dir: string, task: () => Promise<T>): Promise<T> {
  return withLock(dir, async () => {
    const meta = path.join(dir, META_DIR);
    const target = path.join(meta, FOLDER_SIDECAR_FILE);
    const lock = path.join(meta, 'wsd.lock');
    assertWritable(dir);
    assertRealMetaPath(dir, target);
    assertRealMetaPath(dir, lock);
    // Do not recreate a removed/offline parent directory.
    try {
      await fsp.mkdir(meta);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const name = `${host}.${process.pid}.${randomBytes(16).toString('hex')}`;
    const staging = await fsp.mkdtemp(lock + '-');
    let held = staging;
    try {
      await fsp.mkdir(path.join(staging, name));
      try {
        await acquire(dir, staging, lock);
        held = lock;
        assertWritable(dir);
        assertRealMetaPath(dir, target);
        return await task();
      } finally {
        const token = path.join(held, name);
        assertRealMetaPath(dir, token);
        await fsp.rmdir(token);
      }
    } finally {
      await removeEmpty(dir, held);
    }
  });
}
