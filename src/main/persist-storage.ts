/**
 * Main-process backed persistence for redux-persist.
 *
 * `localStorage` in Electron is backed by Chromium's LevelDB and its writes are
 * flushed asynchronously. On process exit the last few milliseconds of state
 * can be lost, which is why settings appeared to disappear after restart.
 *
 * This module keeps the redux-persist blob in a plain JSON file inside
 * `app.getPath('userData')` and uses async file IO with an atomic tmp+rename
 * commit, so the bytes are on disk before the IPC invoke resolves — the same
 * durability guarantee as the old `sendSync` + `writeFileSync` version, but
 * without blocking the renderer main thread or the main-process event loop
 * (2026-07-18 migration). The path is scoped under `persist/` so it can
 * coexist with other user-data files.
 *
 * Robustness (H.25 — settings reverting to defaults):
 *  - `persistDir()` is **lazy** — resolved on first call, not at import time.
 *    `app.getPath('userData')` works at import time today, but a future
 *    Electron change or a test that requires the module before
 *    `app.whenReady()` would otherwise write to the wrong place (and produce
 *    a file the running app never reads back). Lazy resolution makes the
 *    path depend on the app's actual runtime state, not on when Node
 *    evaluated the import.
 *  - Writes are **atomic + durable**: delegated to the shared
 *    `atomicWriteText` helper (the same one used by sidecar / index /
 *    thumbnail), which exclusively creates a random temp, `datasync`s the
 *    bytes to stable storage, and only then `rename`s over the final file.
 *    The `datasync` before rename is what prevents a post-rename crash from
 *    exposing a partially-flushed temp as the target — the exact failure
 *    mode that surfaced as "settings revert to defaults".
 *  - Read errors are **propagated**, not collapsed into `null`. `null` means
 *    "the file does not exist" (first run) and nothing else: redux-persist
 *    treats it as an empty store and rewrites the defaults. The renderer
 *    pauses persistence when the read rejects, so a transient I/O error can
 *    no longer replace the user's settings/tag library with defaults.
 *  - A one-time `.bak` copy of the pre-session blob is kept next to the real
 *    file. It is best effort (a failed backup never blocks the write) and is
 *    meant for manual recovery when the primary file is later damaged.
 */

import { app } from 'electron';
import path from 'path';
import { lstatSync, promises as fsp, type BigIntStats } from 'fs';
import { withLock } from './dir-lock';
import { atomicWriteBytes, atomicWriteText } from './atomic-write';
import { assertUnlinkedDescendant } from './meta-dir';
import { cleanupCollectionReceiptTemps, sameFile } from './collection-receipt-cleanup';
import { recoverCollectionReceiptMoves } from './collection-receipt-review';

let _persistDir: string | null = null;
let receiptCleanup: Promise<void> | undefined;
export const profileKey = 'persist:whale-root';

export function isReceiptKey(key: unknown): key is string {
  return typeof key === 'string' && /^collection-[a-f0-9]{32}$/.test(key);
}

/** Never back up a later save in place of the pre-session state. */
const backupFinished = new Set<string>();

/** Resolve the persist directory lazily. Safe to call before `app.whenReady()`
 *  in current Electron, but we still defer to the first call so any future
 *  Electron release that requires a ready app won't break the path. */
function persistDir(): string {
  if (_persistDir === null) {
    _persistDir = path.join(app.getPath('userData'), 'persist');
  }
  return _persistDir;
}

function filePathForKey(key: string): string {
  // Sanitize the key so it is safe as a filename. redux-persist keys are
  // simple strings like 'whale-root'; this guard is defense-in-depth.
  const safeKey = key.replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(persistDir(), `${safeKey}.json`);
}

// userData is selected by the main process. Its persist child and the
// individual files are private storage, never redirects to other files.
function inspectFile(file: string) {
  assertUnlinkedDescendant(path.dirname(persistDir()), persistDir());
  const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1n)) {
    throw new Error('Refused linked or non-regular persistence file: ' + file);
  }
  return stat;
}

function pinFile(file: string) {
  const initial = inspectFile(file);
  const check = () => {
    const now = inspectFile(file);
    if (initial ? !now || !sameFile(initial, now) : now) {
      throw new Error('Persistence file changed during save: ' + file);
    }
  };
  return { initial, check };
}

async function readBytes(file: string, initial: BigIntStats) {
  const handle = await fsp.open(file, 'r');
  try {
    if (!sameFile(initial, await handle.stat({ bigint: true }))) {
      throw new Error('Persistence file changed during open: ' + file);
    }
    const bytes = await handle.readFile();
    const after = inspectFile(file);
    if (!after || !sameFile(initial, after)) throw new Error('Persistence file changed during read: ' + file);
    return bytes;
  } finally {
    await handle.close();
  }
}

/** A failed backup must leave the previous .bak intact. A later save in
 * this process no longer has access to the startup version. */
async function backupOnce(file: string, source: ReturnType<typeof pinFile>): Promise<void> {
  if (!source.initial || backupFinished.has(file)) return;
  try {
    const backup = file + '.bak';
    const target = pinFile(backup);
    const bytes = await readBytes(file, source.initial);
    source.check();
    await atomicWriteBytes(backup, bytes, {
      mode: 0o600,
      beforePublish: () => { source.check(); target.check(); },
    });
    backupFinished.add(file);
  } catch (e) {
    console.warn('[persist-storage] backup failed for', file, e);
  }
}

async function readValue(key: string): Promise<string | null> {
  try {
    const file = filePathForKey(key);
    const initial = inspectFile(file);
    // Once observed, even ENOENT during open must pause rehydration.
    return initial ? (await readBytes(file, initial)).toString('utf8') : null;
  } catch (e) {
    console.error('[persist-storage] read failed for', key, e);
    throw e;
  }
}

/** The first root read and an early review share one startup task, including
 * the read itself. Keep the initial profile for cleanup even if redux-persist
 * acknowledges the operation before a slow move recovery finishes. */
function startReceiptCleanup(profile: Promise<string | null>): Promise<void> {
  return profile.then(async (value) => {
    const ownsProfile = () => app.hasSingleInstanceLock?.() &&
      path.join(app.getPath('userData'), 'persist') === persistDir();
    if (!ownsProfile()) return;
    // A slow recovery must not authorize cleanup in a replacement profile
    // directory, even if the replacement has the same absolute path.
    const base = value?.includes('collectionRecovery')
      ? await fsp.lstat(persistDir(), { bigint: true }) : undefined;
    // An interrupted move can outlive the pending record or even the profile.
    const protectedNames = await recoverCollectionReceiptMoves();
    if (protectedNames !== null && value && base && ownsProfile()) {
      await cleanupCollectionReceiptTemps(app, value, undefined, protectedNames, base);
    }
  }).catch((error: unknown) => {
    console.warn('[persist-storage] collection receipt maintenance failed', error);
  });
}

/** Only manual operations wait. Publish the barrier before any read resolves
 * and return the original, independently rejecting read to the renderer. */
export function persistRead(key: string): Promise<string | null> {
  const value = readValue(key);
  if (key === profileKey) receiptCleanup ??= startReceiptCleanup(value);
  return value;
}

export function waitForReceiptCleanup(): Promise<void> {
  return receiptCleanup ??= startReceiptCleanup(readValue(profileKey));
}

/** Short-lived per-operation receipts must not leave a pre-session .bak
 * containing old file names and tag snapshots after acknowledgement. */
export async function writeCollectionReceipt(key: string, value: string): Promise<void> {
  if (!isReceiptKey(key)) throw new Error('Invalid receipt key');
  const file = filePathForKey(key);
  const target = pinFile(file);
  await fsp.mkdir(persistDir(), { recursive: true });
  target.check();
  await atomicWriteText(file, value, { mode: 0o600, collectionReceipt: true, beforePublish: target.check });
}

export async function persistWrite(key: string, value: string): Promise<void> {
  const filePath = filePathForKey(key);
  // Queue before the first await: the backup must share the commit order.
  return withLock(filePath, () => saveProfile(key, filePath, value));
}

async function saveProfile(key: string, filePath: string, value: string): Promise<void> {
  try {
    const target = pinFile(filePath);
    await fsp.mkdir(persistDir(), { recursive: true });
    target.check();
    await backupOnce(filePath, target);
    target.check();
    await atomicWriteText(filePath, value, { mode: 0o600, beforePublish: target.check });
    if (target.initial) backupFinished.add(filePath);
  } catch (e) {
    console.error('[persist-storage] write failed for', key, e);
    // Re-throw so the renderer's adapter sees the failure and can surface it
    // (instead of silently keeping stale state on disk): the `setItem`
    // promise rejects, redux-persist logs the error, and the previous
    // on-disk file is still intact (atomic-write cleans up its own temp on
    // failure and leaves the prior target untouched).
    throw e;
  }
}

export async function persistDelete(key: string): Promise<void> {
  try {
    const filePath = filePathForKey(key);
    await withLock(filePath, async () => {
      if (inspectFile(filePath)) await fsp.unlink(filePath);
    });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
    console.error('[persist-storage] delete failed for', key, e);
    // Re-throw: a purge that leaves the blob on disk "succeeds" in the renderer
    // but the old state resurrects on the next launch. The caller (redux-persist
    // adapter) must see the failure instead.
    throw e;
  }
}
