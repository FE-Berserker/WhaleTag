import fs, { promises as fsp } from 'fs';
import path from 'path';
import { request } from './index-worker-host';
import { logInfo } from './log';
import { noteRecursiveChanges } from './recursive-cache';
import { invalidateSelection } from './services/directory-selection';
import { canonicalPathKey, isSameOrDescendantPath } from './path-fold';

/**
 * External-change watcher for configured locations (docs/04 §10): one
 * recursive `fs.watch` per location root; events are filtered, coalesced and
 * debounced, then:
 *
 *  1. broadcast as `fs:dirChanged` to every window — the renderer refreshes
 *     the file area when the change touches the open directory (see
 *     `DirectoryContentContextProvider`);
 *  2. refresh the index of that root — but only when its index already exists
 *     (a root whose index was never built stays on the manual build path; we
 *     never create `.whale/index.db` unprompted, which also keeps read-only
 *     locations write-free). A small burst re-checks only the paths it
 *     touched (`index:refreshPaths`, one lstat each); a blanket marker, a
 *     burst too large to be worth it, or a retry after a failed attempt walks
 *     the whole root instead (`index:build`, see `planReindex`).
 *
 * Platform: `fs.watch {recursive: true}` works on Windows + macOS. Linux has
 * no recursive mode (`ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`), so `startWatch`
 * falls back to one watcher per directory: it walks the tree once, watches
 * every folder, and follows directories added/removed/renamed while running
 * (`attachDirTree` / `syncSubtree`). `.whale`, `node_modules` and `.git` are
 * never descended into (self-echo, and inotify's default ~8k watch budget),
 * and the total is capped by `MAX_DIR_WATCHERS`.
 *
 * Self-echo: everything under a `.whale` path segment is dropped — our own
 * sidecar / index.db / thumbs / transcode writes would otherwise retrigger
 * ourselves on every tag save. Real Whale file operations (rename/move/copy)
 * still echo through the watcher, which is harmless: the refresh is
 * idempotent and the incremental rebuild is cheap.
 *
 * `filename: null` (fs.watch buffer overflow) degrades to "something under
 * the root changed" (`''`) — consumers treat that as a blanket refresh.
 *
 * Spelling: the watcher handles are opened on the root's canonical path (the
 * native `realpath`, see `watchablePath`), because `fs.watch` reports names
 * relative to the path it was handed and gets them wrong for any other
 * spelling. Everything else — the watch table, the broadcast, the paths sent
 * to the index — keeps the configured spelling.
 *
 * Readers that must not answer from a half-updated index (the MCP search
 * tools) ask {@link whenIndexSettled} first, for the index kind they read: it
 * resolves as soon as that index has nothing left to flush or rebuild, or
 * after a bounded wait, so a long rebuild delays an answer instead of
 * silently returning stale rows — without holding a file/tag search up behind
 * a slow full-text pass. A rebuild whose last attempt failed is reported as
 * such (`'error'`) instead of being waited for; a manual full rebuild
 * (`noteManualRebuild` / `noteManualFulltextRebuild`) clears that verdict.
 */

/** Payload broadcast on `fs:dirChanged` (mirrored in shared/ipc-types.ts). */
export interface DirChangedEvent {
  rootPath: string;
  /** Changed paths relative to `rootPath` (forward slashes). Empty = the
   *  watcher's filename buffer overflowed; treat as "anything may have
   *  changed". */
  paths: string[];
}

const META_DIR = '.whale';
/** A single save / rename should reach the UI quickly. Give bulk transfers
 * longer to settle so they don't continually invalidate the same directory. */
const SAVE_DELAY_MS = 80;
const BULK_DELAY_MS = 250;
let debounceMs = BULK_DELAY_MS;
/** Cap on reported paths per flush. A larger burst is drained by follow-up
 *  flushes on the next tick instead of being silently dropped (git checkout
 *  can queue thousands of paths, and a dropped path never reaches the
 *  full-text invalidation). */
const MAX_PATHS_PER_FLUSH = 500;
/** Hard ceiling on how long a continuous burst may postpone the flush. Without
 *  it the pure trailing debounce never fires under sustained churn (unzip,
 *  checkout, rsync), so the index stays stale for the whole operation. */
const MAX_FLUSH_WAIT_MS = 1_000;

export function watchFlushDelay(pathCount: number, ageMs: number): number {
  const quiet = pathCount <= 8 ? SAVE_DELAY_MS : BULK_DELAY_MS;
  return Math.max(0, Math.min(quiet, MAX_FLUSH_WAIT_MS - ageMs));
}
/** Directories the per-dir fallback never descends into: our own `.whale`
 *  (self-echo), and the two trees that make inotify's watch budget explode. */
const WATCH_SKIP_DIRS = new Set(['.whale', 'node_modules', '.git']);
/** Hard cap on per-dir watchers (inotify's default budget is ~8k per user). */
const MAX_DIR_WATCHERS = 4_096;
/** Backoff before re-indexing a root after its last change flush. */
const REINDEX_DEBOUNCE_MS = 1500;
/** Active reindex debounce (the test seam can shrink it). */
let reindexDebounceMs = REINDEX_DEBOUNCE_MS;
/** Ceiling on the paths one targeted rebuild re-checks. Past it (a checkout,
 *  an unzip) a single walk is cheaper than a thousand separate stat calls and
 *  the batch is routed to the full build. */
const MAX_TARGETED_REINDEX_PATHS = 1_000;

/**
 * What the next rebuild of a root should do. `targeted`: re-check only the
 * paths flushed since the last successful rebuild. `full`: walk the whole
 * root — the batch carried the blanket marker (`''`, "anything may have
 * changed"), was too large to be worth it, held nothing (nothing to target),
 * or the previous attempt failed: a retry must account for every change,
 * including the ones flushed while the failing attempts were backing off.
 */
export type ReindexPlan = { kind: 'full' } | { kind: 'targeted'; paths: string[] };

export function planReindex(paths: Iterable<string>, forcedFull: boolean): ReindexPlan {
  const list = [...paths];
  if (forcedFull || list.length === 0 || list.length > MAX_TARGETED_REINDEX_PATHS || list.includes('')) {
    return { kind: 'full' };
  }
  return { kind: 'targeted', paths: list };
}

/** True when `rel` (relative, either slash style) touches `.whale`. */
export function isMetaPath(rel: string): boolean {
  const norm = rel.split(path.sep).join('/');
  return norm === META_DIR || norm.startsWith(`${META_DIR}/`) || norm.includes(`/${META_DIR}/`);
}

/** Does a flushed watcher batch require this full-text root to rebuild?
 * `['']` (not just `[]`) is the real null-filename blanket marker: the empty
 * string lives INSIDE the batch, so checking only array length loses changes
 * for every full-text root below the location root. */
export function isFulltextRootTouched(
  rootPath: string,
  fulltextRoot: string,
  flushPaths: readonly string[]
): boolean {
  if (!isSameOrDescendantPath(rootPath, fulltextRoot)) return false;
  return (
    flushPaths.length === 0 ||
    flushPaths.some(
      (rel) =>
        rel === '' ||
        isSameOrDescendantPath(fulltextRoot, `${rootPath}/${rel}`)
    )
  );
}

interface RootWatch {
  /** `recursive`: one watcher keyed by the root. `per-dir`: one per folder. */
  mode: 'recursive' | 'per-dir';
  /**
   * The root as its watchers see it (see `watchablePath`). Equal to the
   * configured spelling unless that one is a short name or a link.
   */
  realRoot: string;
  watchers: Map<string, fs.FSWatcher>;
  /** Warn once when the per-dir watcher cap is reached. */
  watcherLimitWarned: boolean;
  /** Coalesced changed paths (relative, forward-slash) awaiting flush. */
  pending: Set<string>;
  /** When the current pending burst started (null = nothing pending). */
  pendingSince: number | null;
  flushTimer: NodeJS.Timeout | null;
  /** True when a reindex for this root is in flight (skip re-trigger). */
  reindexing: boolean;
  /** A debounced rebuild fired while another rebuild was still running. */
  reindexDirty: boolean;
  reindexTimer: NodeJS.Timeout | null;
  /** Consecutive failed rebuilds — drives the retry backoff. */
  reindexFailures: number;
  /** Paths flushed since the last rebuild attempt started (relative, forward
   *  slash): the input of the next targeted rebuild. */
  reindexPaths: Set<string>;
  /** True after a failed attempt: the next rebuild walks the whole root
   *  instead of trusting the path set to be complete (see `planReindex`). */
  reindexFull: boolean;
  /**
   * Set by {@link stopWatch}. In-flight async work (a reindex awaiting the
   * worker, the per-dir tree walk) re-checks this so a stopped root stops
   * scheduling rebuilds and stops attaching new watchers.
   */
  stopped: boolean;
  /** Callers of {@link whenIndexSettled} waiting for this root, by index kind. */
  settleWaiters: Map<(state: IndexSettleState) => void, IndexKind>;
}

const watches = new Map<string, RootWatch>();

/** Outcome of {@link whenIndexSettled}. */
export type IndexSettleState =
  /** Quiet: nothing left to flush or rebuild for this location. */
  | 'idle'
  /** Still busy when the wait ran out — the index may lag behind the disk. */
  | 'timeout'
  /** The last automatic rebuild failed and only a back-off retry is armed:
   *  nothing is coming soon, and the index may be stale. */
  | 'error'
  /** No watcher covers this root (never started, removed, or died), so there
   *  is no rebuild to wait for. */
  | 'unwatched';

/** Which index a settle question is about. */
export type IndexKind =
  /** The file/tag index (`<root>/.whale/index.db`). */
  | 'files'
  /** The full-text indexes below the root, built incrementally from its
   *  configured full-text roots. */
  | 'fulltext';

/** Snapshot of one index kind under a root, for status surfaces. */
export type IndexSyncState =
  /** Quiet: nothing left to flush or rebuild. */
  | 'idle'
  /** A flush or a rebuild is armed or running. */
  | 'pending'
  /** The last automatic rebuild failed and only a back-off retry is armed:
   *  nothing is coming soon, and the index may be stale. */
  | 'error'
  /** No watcher covers this root (never started, removed, or died), so
   *  nothing is rebuilt automatically. */
  | 'unwatched';

/** `watches` is keyed by the root spelling the renderer pushed; match other
 *  spellings of the same location (case, separators, a trailing separator) by
 *  canonical path. */
function watchForKey(rootPath: string): RootWatch | undefined {
  const direct = watches.get(rootPath);
  if (direct) return direct;
  const wanted = canonicalPathKey(rootPath);
  for (const [key, w] of watches) {
    if (canonicalPathKey(key) === wanted) return w;
  }
  return undefined;
}

/** The file/tag index. A rebuild in flight is `pending` even when the
 *  attempts before it failed; a failure waiting for its back-off retry is
 *  `error` — nothing is coming soon. */
function filesSyncState(w: RootWatch): Exclude<IndexSyncState, 'unwatched'> {
  if (w.reindexing) return 'pending';
  if (w.reindexFailures > 0) return 'error';
  return w.flushTimer === null &&
    w.pending.size === 0 &&
    w.reindexTimer === null &&
    !w.reindexDirty
    ? 'idle'
    : 'pending';
}

/** The full-text roots at or below `rootPath`, worst state first. */
function fulltextSyncState(rootPath: string): Exclude<IndexSyncState, 'unwatched'> {
  let state: Exclude<IndexSyncState, 'unwatched'> = 'idle';
  for (const fp of fulltextRoots) {
    if (!isSameOrDescendantPath(rootPath, fp)) continue;
    if (fulltextInflight.has(fp)) return 'pending';
    if ((fulltextFailures.get(fp) ?? 0) > 0) return 'error';
    if (fulltextTimers.has(fp) || fulltextDirty.has(fp)) state = 'pending';
  }
  return state;
}

function syncState(rootPath: string, w: RootWatch, kind: IndexKind): Exclude<IndexSyncState, 'unwatched'> {
  const files = filesSyncState(w);
  if (kind === 'files') return files;
  // The incremental full-text build reads the file list, so a file/tag
  // rebuild still owed counts for the full-text index too.
  const fulltext = fulltextSyncState(rootPath);
  if (files === 'error' || fulltext === 'error') return 'error';
  return files === 'pending' || fulltext === 'pending' ? 'pending' : 'idle';
}

/** Release the waiters whose index just went quiet (or lost its watcher). */
function resolveSettled(rootPath: string, w: RootWatch, state: IndexSettleState = 'idle'): void {
  if (state !== 'idle') {
    for (const [finish] of [...w.settleWaiters]) {
      w.settleWaiters.delete(finish);
      finish(state);
    }
    return;
  }
  // A file/tag rebuild in flight keeps the waiters until its own `finally`.
  if (w.reindexing) return;
  for (const [finish, kind] of [...w.settleWaiters]) {
    const current = syncState(rootPath, w, kind);
    // The attempt they sat out failed and the retry may be up to 60 s away:
    //  hand them that verdict now instead of letting them burn their timeout.
    if (current === 'pending') continue;
    w.settleWaiters.delete(finish);
    finish(current);
  }
}

/** A full-text rebuild under `target` finished: the location roots above it
 *  may have gone quiet. */
function settleLocationsContaining(target: string): void {
  for (const [rootPath, w] of watches) {
    if (isSameOrDescendantPath(rootPath, target)) resolveSettled(rootPath, w);
  }
}

/**
 * Sync snapshot for status surfaces (`whale_roots`): is a change under
 * `rootPath` still on its way into the `kind` index? `'error'` means the
 * automatic rebuild is failing (a retry is armed with back-off), so the
 * index may be stale and waiting for it is pointless.
 */
export function indexSyncState(rootPath: string, kind: IndexKind = 'files'): IndexSyncState {
  const w = watchForKey(rootPath);
  if (!w) return 'unwatched';
  return syncState(rootPath, w, kind);
}

/**
 * Resolves once every change already observed under `rootPath` has been
 * flushed and rebuilt into the `kind` index, or with `'timeout'` after
 * `timeoutMs` when a rebuild is still running (a large checkout, a slow
 * full-text pass). A root whose last rebuild of that kind failed resolves
 * `'error'` at once; a root without a watcher resolves `'unwatched'` at once.
 */
export function whenIndexSettled(
  rootPath: string,
  timeoutMs: number,
  kind: IndexKind = 'files'
): Promise<IndexSettleState> {
  const w = watchForKey(rootPath);
  if (!w) return Promise.resolve('unwatched');
  const now = syncState(rootPath, w, kind);
  if (now !== 'pending') return Promise.resolve(now);
  return new Promise<IndexSettleState>((resolve) => {
    let timer: NodeJS.Timeout | null = null;
    const finish = (state: IndexSettleState): void => {
      if (timer) clearTimeout(timer);
      w.settleWaiters.delete(finish);
      resolve(state);
    };
    timer = setTimeout(() => finish('timeout'), timeoutMs);
    timer.unref?.();
    w.settleWaiters.set(finish, kind);
  });
}

/**
 * The file/tag index of `rootPath` was just rebuilt in full by hand (MCP
 * `whale_build_index`, the search bar). A failure the watcher recorded
 * belongs to the index as it was before, so it is cleared — otherwise every
 * status keeps answering `error` and pointing at a rebuild that was just
 * done. The back-off retry still armed is brought forward to the plain
 * debounce: what it still has to do (paths flushed since the failed attempt,
 * which the manual walk may predate) is due now, not in a minute.
 */
export function noteManualRebuild(rootPath: string): void {
  const w = watchForKey(rootPath);
  if (!w) return;
  const failing = w.reindexFailures > 0;
  w.reindexFailures = 0;
  w.reindexFull = false;
  if (failing && w.reindexTimer !== null && !w.reindexing) {
    clearTimeout(w.reindexTimer);
    w.reindexTimer = null;
    if (w.reindexPaths.size > 0 || w.reindexDirty) scheduleReindex(rootPath, w);
  }
  resolveSettled(rootPath, w);
}

/**
 * The full-text indexes at or below `rootPath` were rebuilt by hand (MCP
 * `whale_build_fulltext`, the settings page). Same clearing, and the same
 * bringing-forward of a back-off retry, as {@link noteManualRebuild}.
 */
export function noteManualFulltextRebuild(rootPath: string): void {
  for (const fp of fulltextRoots) {
    if (!isSameOrDescendantPath(rootPath, fp)) continue;
    const failing = (fulltextFailures.get(fp) ?? 0) > 0;
    fulltextFailures.delete(fp);
    if (failing && fulltextTimers.has(fp) && !fulltextInflight.has(fp)) {
      scheduleFulltextRootReindex(fp);
    }
  }
  settleLocationsContaining(rootPath);
}

/**
 * Re-attach retry state for roots without a watcher: a watch that died, or a
 * root that could not be watched when the roots were pushed (drive not
 * mounted yet, network share not up). `fs.watch` can error out transiently
 * (EMFILE / network share hiccup / kernel queue overflow); before this, such
 * a root stayed silently unwatched until the next `fs:setAllowedRoots` push,
 * i.e. usually until the next app start — and a root that was offline at
 * that push was never tried again at all.
 */
const RECONNECT_BASE_DELAY_MS = 5_000;
const RECONNECT_MAX_DELAY_MS = 5 * 60_000;
const reconnectTimers = new Map<string, NodeJS.Timeout>();
const reconnectAttempts = new Map<string, number>();
let reconnectBaseDelayMs = RECONNECT_BASE_DELAY_MS;

function cancelReconnect(rootPath: string): void {
  const timer = reconnectTimers.get(rootPath);
  if (timer) clearTimeout(timer);
  reconnectTimers.delete(rootPath);
  reconnectAttempts.delete(rootPath);
}

function scheduleReconnect(rootPath: string, reason: string): void {
  // Already retrying, or something else restored the watch meanwhile.
  if (reconnectTimers.has(rootPath) || watches.has(rootPath)) return;
  const attempts = (reconnectAttempts.get(rootPath) ?? 0) + 1;
  reconnectAttempts.set(rootPath, attempts);
  const delay = Math.min(
    reconnectBaseDelayMs * 2 ** Math.min(attempts - 1, 7),
    RECONNECT_MAX_DELAY_MS
  );
  if (attempts === 1) {
    console.warn(
      `[dir-watcher] watcher for ${rootPath} is down (${reason}); retrying in ${delay} ms`
    );
  }
  const timer = setTimeout(() => {
    reconnectTimers.delete(rootPath);
    if (watches.has(rootPath)) {
      reconnectAttempts.delete(rootPath);
      return;
    }
    const w = startWatch(rootPath);
    if (w) {
      watches.set(rootPath, w);
      reconnectAttempts.delete(rootPath);
      logInfo('dir-watcher', `watcher restored for ${rootPath}`);
      catchUpAfterReconnect(rootPath, w);
      return;
    }
    // Root still missing / unwatchable — keep backing off.
    scheduleReconnect(rootPath, reason);
  }, delay);
  timer.unref?.();
  reconnectTimers.set(rootPath, timer);
}

/**
 * The root had no watcher until this moment, so nothing reported what
 * changed in it meanwhile: not to the listing, not to the file/tag index, not
 * to the full-text index — and a later change only rebuilds its own path.
 * One blanket marker is the existing "everything may have changed" request:
 * the flush broadcasts a root-wide change and arms both rebuilds, which walk
 * the root (and do nothing at all where no index exists).
 *
 * At most once a minute per root: a watch that dies again right after every
 * reconnect (a flapping share) would otherwise walk the index at the retry
 * rhythm. Its listing stays up to a minute stale — on a root that is
 * unreachable every few seconds anyway.
 */
const CATCH_UP_COOLDOWN_MS = 60_000;
const lastCatchUpAt = new Map<string, number>();

function catchUpAfterReconnect(rootPath: string, w: RootWatch): void {
  const now = Date.now();
  if (now - (lastCatchUpAt.get(rootPath) ?? 0) < CATCH_UP_COOLDOWN_MS) return;
  lastCatchUpAt.set(rootPath, now);
  queueChange(rootPath, w, '');
}

/** Broadcast sink — main.ts wires this to `webContents.send`. */
let broadcast: ((ev: DirChangedEvent) => void) | null = null;

export function setDirChangedBroadcast(fn: ((ev: DirChangedEvent) => void) | null): void {
  broadcast = fn;
}

function flush(rootPath: string, w: RootWatch): void {
  w.flushTimer = null;
  if (w.stopped || w.pending.size === 0) {
    w.pendingSince = null;
    return;
  }
  const paths: string[] = [];
  for (const p of w.pending) {
    paths.push(p);
    if (paths.length === MAX_PATHS_PER_FLUSH) break;
  }
  for (const p of paths) w.pending.delete(p);
  for (const p of paths) w.reindexPaths.add(p);
  noteRecursiveChanges(rootPath, paths);
  broadcast?.({ rootPath, paths });
  scheduleReindex(rootPath, w);
  scheduleFulltextReindex(rootPath, paths);
  if (w.pending.size > 0) {
    // Drain the remainder on the next tick in another bounded batch. Keeping
    // the overflow (instead of clearing the set) matters: a dropped path is
    // invisible to fulltext invalidation forever.
    w.flushTimer = setTimeout(() => flush(rootPath, w), 0);
    w.flushTimer.unref?.();
  } else {
    w.pendingSince = null;
  }
}

/** Debounce before a retry; doubles per consecutive failure, capped at 60 s. */
const MAX_RETRY_DELAY_MS = 60_000;
/** Base for the retry backoff (test seam can shrink it). */
let retryBaseDelayMs = REINDEX_DEBOUNCE_MS;

function retryDelay(failures: number): number {
  return Math.min(
    retryBaseDelayMs * 2 ** Math.min(failures, 5),
    MAX_RETRY_DELAY_MS
  );
}

function scheduleReindex(
  rootPath: string,
  w: RootWatch,
  delayMs: number = reindexDebounceMs
): void {
  if (w.stopped) return;
  if (w.reindexFailures > 0 && w.reindexTimer) {
    // A rebuild is failing and its retry is already armed: new churn must
    // neither cut the backoff short (the flush used to re-arm it at the plain
    // debounce, so under continuous churn a failing worker was retried every
    // 1.5 s instead of backing off) nor be dropped — the armed retry covers
    // it, because every attempt rebuilds the whole incremental change set.
    return;
  }
  const delay =
    w.reindexFailures > 0
      ? Math.max(delayMs, retryDelay(w.reindexFailures))
      : delayMs;
  if (w.reindexTimer) clearTimeout(w.reindexTimer);
  w.reindexTimer = setTimeout(() => {
    w.reindexTimer = null;
    void reindexIfBuilt(rootPath, w);
  }, delay);
  w.reindexTimer.unref?.();
}

async function reindexIfBuilt(rootPath: string, w: RootWatch): Promise<void> {
  if (w.stopped) return;
  if (w.reindexing) {
    // The timer represented real changes. Remember them instead of dropping
    // the only rebuild that could incorporate those changes.
    w.reindexDirty = true;
    return;
  }
  w.reindexing = true;
  try {
    // Only roots with an EXISTING index get incremental rebuilds — never
    // create `.whale/index.db` for a root the user never indexed (this is
    // also what keeps read-only locations write-free).
    //
    // Gate on `exists`, not `ready`: `ready` means "holds rows", so an index
    // whose files were all deleted looked unbuilt and the root silently stopped
    // incremental rebuilds — files added afterwards never got indexed again.
    const status = await request('index:status', { rootPath });
    if (w.stopped) return;
    if (!status.exists) {
      w.reindexFailures = 0;
      w.reindexFull = false;
      w.reindexPaths.clear();
      return;
    }
    // Snapshot what accumulated since the last attempt started. Paths flushed
    // from here on belong to the next attempt, which `reindexDirty` guarantees
    // (the flush re-arms the debounce while this one is in flight).
    const plan = planReindex(w.reindexPaths, w.reindexFull);
    w.reindexPaths.clear();
    if (plan.kind === 'targeted') {
      await request('index:refreshPaths', { rootPath, paths: plan.paths });
    } else {
      await request('index:build', { rootPath });
    }
    w.reindexFailures = 0;
    w.reindexFull = false;
  } catch (error) {
    // The root was removed while this rebuild was running: don't count the
    // failure or arm a retry — a stopped root must not keep pinging the
    // worker forever (the old code did, up to once a minute).
    if (w.stopped) return;
    // A failed rebuild used to be dropped with "the next change retries" — but
    // nothing retries on a quiet root, leaving the index stale indefinitely.
    // Arm the dirty flag and back off (1.5 s doubling, capped at 60 s) so a
    // transient worker failure heals itself without hot-looping a dead one.
    // The retry walks the whole root: a targeted set may be missing whatever
    // was flushed while the failing attempts were in flight.
    w.reindexFailures += 1;
    w.reindexDirty = true;
    w.reindexFull = true;
    console.warn(
      `[dir-watcher] index rebuild failed for ${rootPath} (attempt ${w.reindexFailures}); retrying in ${retryDelay(w.reindexFailures)} ms`,
      error
    );
  } finally {
    w.reindexing = false;
    // A stopped root must not keep scheduling rebuilds (its watcher is gone
    // and `watches` no longer holds this entry — nobody could clear it).
    if (!w.stopped && w.reindexDirty) {
      w.reindexDirty = false;
      scheduleReindex(rootPath, w, retryDelay(w.reindexFailures));
    }
    // Quiet again (or re-armed, in which case the waiters keep waiting).
    resolveSettled(rootPath, w);
  }
}

// ---------------------------------------------------------------------------
// Full-text index invalidation (docs/04 §10): a fulltext root always sits
// under a location root (the build handler asserts it), so the location
// watcher above already sees every relevant event — the flush only has to
// map "change under FP" → debounced incremental `fulltext:build`, guarded by
// `fulltext:has` so an index is never created unprompted (same rule as the
// files index; read-only fulltext roots stay write-free).
// ---------------------------------------------------------------------------

const fulltextRoots = new Set<string>();
const fulltextTimers = new Map<string, NodeJS.Timeout>();
const fulltextInflight = new Set<string>();
const fulltextDirty = new Set<string>();
/** Consecutive failed full-text rebuilds per root (backoff + reset on success). */
const fulltextFailures = new Map<string, number>();

/** Sync the renderer's `settings.fulltextPaths` (pushed on change/startup). */
export function setFulltextRoots(paths: string[]): void {
  fulltextRoots.clear();
  for (const p of paths) fulltextRoots.add(p);
  // Drop pending timers and remembered rebuilds for roots removed mid-flight.
  for (const [fp, timer] of [...fulltextTimers.entries()]) {
    if (!fulltextRoots.has(fp)) {
      clearTimeout(timer);
      fulltextTimers.delete(fp);
    }
  }
  for (const fp of [...fulltextDirty]) {
    if (!fulltextRoots.has(fp)) fulltextDirty.delete(fp);
  }
  // P3-22: a removed root takes its failure history with it. Left behind, a
  // root that failed once reported 'error' again the moment it was re-added
  // (before any build had run) and resumed at its old backoff level.
  for (const fp of [...fulltextFailures.keys()]) {
    if (!fulltextRoots.has(fp)) fulltextFailures.delete(fp);
  }
  // Dropping a root cancels the rebuild its waiters were sitting out.
  for (const [rootPath, w] of watches) resolveSettled(rootPath, w);
}

function scheduleFulltextRootReindex(
  fp: string,
  delayMs: number = reindexDebounceMs
): void {
  const prev = fulltextTimers.get(fp);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    fulltextTimers.delete(fp);
    void reindexFulltextIfBuilt(fp);
  }, delayMs);
  timer.unref?.();
  fulltextTimers.set(fp, timer);
}

function scheduleFulltextReindex(rootPath: string, flushPaths: string[]): void {
  for (const fp of fulltextRoots) {
    if (isFulltextRootTouched(rootPath, fp, flushPaths)) {
      scheduleFulltextRootReindex(fp);
    }
  }
}

async function reindexFulltextIfBuilt(fp: string): Promise<void> {
  if (fulltextInflight.has(fp)) {
    fulltextDirty.add(fp);
    return;
  }
  fulltextInflight.add(fp);
  try {
    const has = await request('fulltext:has', { rootPath: fp });
    if (!has) {
      fulltextFailures.delete(fp);
      return;
    }
    await request('fulltext:build', { rootPath: fp });
    fulltextFailures.delete(fp);
  } catch (error) {
    // Same rule as the files index: a quiet root must still recover, so keep
    // the dirty flag armed and retry with backoff instead of waiting for an
    // unrelated filesystem event.
    const failures = (fulltextFailures.get(fp) ?? 0) + 1;
    fulltextFailures.set(fp, failures);
    fulltextDirty.add(fp);
    console.warn(
      `[dir-watcher] full-text rebuild failed for ${fp} (attempt ${failures}); retrying in ${retryDelay(failures)} ms`,
      error
    );
  } finally {
    fulltextInflight.delete(fp);
    if (fulltextDirty.delete(fp)) {
      scheduleFulltextRootReindex(fp, retryDelay(fulltextFailures.get(fp) ?? 0));
    }
    settleLocationsContaining(fp);
  }
}

function queueChange(rootPath: string, w: RootWatch, rel: string): void {
  if (w.stopped) return;
  if (rel && isMetaPath(rel)) return; // our own `.whale/` churn — self-echo
  // A Back navigation can arrive before the debounced broadcast.
  invalidateSelection(rel ? path.dirname(path.join(rootPath, rel)) : rootPath);
  const now = Date.now();
  w.pending.add(rel);
  if (w.pendingSince == null) w.pendingSince = now;
  const wait = Math.min(debounceMs, watchFlushDelay(w.pending.size, now - w.pendingSince));
  // Once due, leave the pending timer alone even if more callbacks are
  // delivered before the next timer phase.
  if (wait === 0 && w.flushTimer) return;
  if (w.flushTimer) clearTimeout(w.flushTimer);
  w.flushTimer = setTimeout(() => flush(rootPath, w), wait);
  w.flushTimer.unref?.();
}

/**
 * The spelling to hand to `fs.watch`. It reports names relative to the path
 * it was given, and on Windows libuv cuts them out of the canonical path by
 * the LENGTH of the given one: for a root spelled by an 8.3 short name
 * (`C:\Users\RUNNER~1`, what `os.tmpdir()` returns on a GitHub Windows
 * runner) every name came back as the tail of the long path — the broadcast
 * named folders that do not exist, and the full-text rebuild never matched
 * its root. The native realpath expands short names and links. When it fails
 * (the folder is not there) the caller's own `fs.watch` reports that.
 */
function watchablePath(dir: string): string {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    return dir;
  }
}

/** Drop the extended-length prefix Windows reports a folder with. */
function plainName(filename: string): string {
  if (filename.startsWith('\\\\?\\UNC\\')) return `\\\\${filename.slice(8)}`;
  if (filename.startsWith('\\\\?\\')) return filename.slice(4);
  return filename;
}

/** True for a `path.relative` result that did not land inside its base. */
function escapesBase(rel: string): boolean {
  return !rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
}

/**
 * `abs` as a path relative to the root — for either spelling of the root,
 * the configured one and the one its watchers were opened on — or null when
 * it is the root itself or lies outside it.
 */
function relativeUnderRoot(rootPath: string, realRoot: string, abs: string): string | null {
  for (const base of rootPath === realRoot ? [rootPath] : [rootPath, realRoot]) {
    const rel = path.relative(base, abs);
    if (!escapesBase(rel)) return rel.split(path.sep).join('/');
  }
  return null;
}

function onWatchEvent(rootPath: string, w: RootWatch, filename: string | null): void {
  // The recursive watcher reports paths relative to the root (or null on
  // buffer overflow — degrade to a blanket refresh marker). Windows names the
  // root itself when it is deleted or renamed: that means "everything
  // changed", not one path.
  if (filename == null) {
    queueChange(rootPath, w, '');
    return;
  }
  const name = plainName(filename);
  const rel = path.isAbsolute(name)
    ? (relativeUnderRoot(rootPath, w.realRoot, path.normalize(name)) ?? '')
    : name.split(path.sep).join('/');
  queueChange(rootPath, w, rel);
}

/**
 * Handle a watcher-level error. The old behaviour dropped the root and
 * relied on `syncWatchedRoots` re-creating it — but that only runs when the
 * renderer pushes allowed roots, so in practice a transient error left the
 * location silently unwatched until the next app start (docs/04 §10).
 */
function handleWatcherError(rootPath: string, w: RootWatch, error: unknown): void {
  if (w.stopped) return; // deliberate stop, not a failure
  const reason = error instanceof Error ? error.message : 'unknown error';
  // Rebuild the whole watch in either mode. In recursive mode the single
  // watcher is dead; in per-dir mode one dead folder usually means the
  // kernel stopped delivering for the root (inotify budget, network share),
  // and no rename event will arrive to re-attach it.
  stopWatch(rootPath);
  scheduleReconnect(rootPath, reason);
}

function attachWatcher(
  rootPath: string,
  w: RootWatch,
  dir: string,
  watcher: fs.FSWatcher
): void {
  w.watchers.set(dir, watcher);
  watcher.on('error', (error: Error) => {
    handleWatcherError(rootPath, w, error);
  });
}

function detachWatcher(w: RootWatch, dir: string): void {
  const watcher = w.watchers.get(dir);
  if (!watcher) return;
  w.watchers.delete(dir);
  try {
    watcher.close();
  } catch {
    // already closed
  }
}

function detachTree(w: RootWatch, dir: string): void {
  const prefix = dir.endsWith(path.sep) ? dir : `${dir}${path.sep}`;
  for (const key of [...w.watchers.keys()]) {
    if (key === dir || key.startsWith(prefix)) detachWatcher(w, key);
  }
}

function attachDirWatcher(rootPath: string, w: RootWatch, dir: string): boolean {
  if (w.stopped) return false;
  if (w.watchers.has(dir)) return true;
  if (w.watchers.size >= MAX_DIR_WATCHERS) {
    if (!w.watcherLimitWarned) {
      w.watcherLimitWarned = true;
      console.warn(
        `[dir-watcher] per-directory watch limit reached (${MAX_DIR_WATCHERS}) for ${rootPath}; deeper folders are no longer watched — use manual refresh or rebuild the index`
      );
    }
    return false;
  }
  try {
    const watcher = fs.watch(watchablePath(dir), (eventType, filename) =>
      onPerDirEvent(rootPath, w, dir, eventType, filename)
    );
    attachWatcher(rootPath, w, dir, watcher);
    return true;
  } catch {
    return false; // deleted between readdir and watch, or unreadable
  }
}

async function attachDirTree(rootPath: string, w: RootWatch, startDir: string): Promise<void> {
  const stack = [startDir];
  while (stack.length > 0) {
    if (w.stopped) return; // stopped mid-walk — don't leak watchers
    const dir = stack.pop() as string;
    if (!attachDirWatcher(rootPath, w, dir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue; // deleted while we walked it
    }
    for (const entry of entries) {
      // Symlinked folders are not followed: a link cycle would attach
      // watchers forever (and `MAX_DIR_WATCHERS` would stop at an arbitrary
      // point instead of at the real tree bound).
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (WATCH_SKIP_DIRS.has(entry.name)) continue;
      stack.push(path.join(dir, entry.name));
    }
  }
}

/** Follow a directory created / removed / renamed after the initial walk. */
async function syncSubtree(rootPath: string, w: RootWatch, target: string): Promise<void> {
  let info: fs.Stats;
  try {
    info = await fsp.stat(target);
  } catch {
    detachTree(w, target); // folder (or a parent of it) is gone
    return;
  }
  if (!info.isDirectory()) return;
  await attachDirTree(rootPath, w, target);
}

function onPerDirEvent(
  rootPath: string,
  w: RootWatch,
  dir: string,
  eventType: string,
  filename: string | null
): void {
  // One watcher per folder reports names relative to that folder; null means
  // the kernel dropped events — degrade to a blanket refresh marker.
  if (filename == null) {
    queueChange(rootPath, w, '');
    return;
  }
  // Windows reports the watched folder itself — sometimes via an extended
  // `\\?\C:\...` path — when that folder is deleted/renamed, so an "absolute
  // filename" must not be joined onto `dir` (that produced junk entries like
  // `a/b/?/C:/...`). A relative name belongs to `dir` as configured; an
  // absolute one belongs to whichever spelling of the root it names, and is
  // re-based on the configured one so the watcher map — keyed by configured
  // paths — still matches.
  const name = plainName(filename);
  let full = path.join(dir, name);
  let rel = path.relative(rootPath, full).split(path.sep).join('/');
  if (path.isAbsolute(name)) {
    const under = relativeUnderRoot(rootPath, w.realRoot, path.normalize(name));
    if (under === null) return;
    rel = under;
    full = path.join(rootPath, under);
  }
  if (escapesBase(rel)) return;
  queueChange(rootPath, w, rel);
  // Directories added/removed/renamed while running need watcher bookkeeping:
  // a new folder must get its own watcher, and a deleted one must release the
  // watchers beneath it (otherwise the map leaks on every delete).
  if (eventType === 'rename') {
    void syncSubtree(rootPath, w, full).catch((error) => {
      console.warn(`[dir-watcher] failed to follow ${full}:`, error);
    });
  }
}

function startWatch(rootPath: string, forcePerDir = false): RootWatch | null {
  const w: RootWatch = {
    mode: 'recursive',
    realRoot: watchablePath(rootPath),
    watchers: new Map(),
    watcherLimitWarned: false,
    pending: new Set(),
    pendingSince: null,
    flushTimer: null,
    reindexing: false,
    reindexDirty: false,
    reindexTimer: null,
    reindexFailures: 0,
    reindexPaths: new Set(),
    reindexFull: false,
    stopped: false,
    settleWaiters: new Map(),
  };
  if (!forcePerDir) {
    try {
      const watcher = fs.watch(w.realRoot, { recursive: true }, (_event, filename) =>
        onWatchEvent(rootPath, w, filename)
      );
      attachWatcher(rootPath, w, rootPath, watcher);
      return w;
    } catch {
      // Linux: `recursive: true` throws ERR_FEATURE_UNAVAILABLE_ON_PLATFORM.
      // Fall through to one watcher per directory.
    }
  }
  w.mode = 'per-dir';
  if (!attachDirWatcher(rootPath, w, rootPath)) return null; // root missing
  void attachDirTree(rootPath, w, rootPath).catch((error) => {
    console.warn(`[dir-watcher] failed to attach directory watchers for ${rootPath}:`, error);
  });
  return w;
}

function stopWatch(rootPath: string): void {
  invalidateSelection(rootPath);
  const w = watches.get(rootPath);
  if (!w) return;
  w.stopped = true;
  cancelReconnect(rootPath);
  if (w.flushTimer) clearTimeout(w.flushTimer);
  if (w.reindexTimer) clearTimeout(w.reindexTimer);
  w.flushTimer = null;
  w.reindexTimer = null;
  w.pending.clear();
  w.pendingSince = null;
  w.reindexDirty = false;
  w.reindexPaths.clear();
  w.reindexFull = false;
  for (const watcher of w.watchers.values()) {
    try {
      watcher.close();
    } catch {
      // already closed
    }
  }
  w.watchers.clear();
  // Nobody will ever rebuild for this root again: let waiting readers off
  // the hook instead of holding them until their own timeout.
  resolveSettled(rootPath, w, 'unwatched');
  watches.delete(rootPath);
}

/**
 * Reconcile watchers with the configured location roots (called from the
 * `fs:setAllowedRoots` IPC handler — same push that registers the roots).
 */
export function syncWatchedRoots(roots: string[]): void {
  const wanted = new Set(roots);
  for (const key of [...watches.keys()]) {
    if (!wanted.has(key)) stopWatch(key);
  }
  // A root that errored out is no longer in `watches` but may still have a
  // retry armed — drop it when the root is no longer configured.
  for (const key of [...reconnectTimers.keys()]) {
    if (!wanted.has(key)) cancelReconnect(key);
  }
  for (const key of [...lastCatchUpAt.keys()]) {
    if (!wanted.has(key)) lastCatchUpAt.delete(key);
  }
  for (const root of wanted) {
    if (watches.has(root)) continue;
    const w = startWatch(root);
    if (!w) {
      // Not there right now (drive not mounted, share not up). Nothing else
      // would try this root again: it used to stay unwatched for the whole
      // session, however soon it came back.
      scheduleReconnect(root, 'the folder could not be watched');
      continue;
    }
    watches.set(root, w);
    // A retry was pending, so the root had no watcher until this push
    // restored it — see `catchUpAfterReconnect`.
    const wasDown = reconnectTimers.has(root);
    cancelReconnect(root);
    if (wasDown) catchUpAfterReconnect(root, w);
  }
}

/** Close every watcher (app quit). */
export function closeAllWatchers(): void {
  for (const key of [...watches.keys()]) stopWatch(key);
  for (const key of [...reconnectTimers.keys()]) cancelReconnect(key);
  lastCatchUpAt.clear();
  for (const timer of fulltextTimers.values()) clearTimeout(timer);
  fulltextTimers.clear();
  fulltextDirty.clear();
  fulltextFailures.clear();
}

/** Test hooks: current watch count + whether a root is watched. */
export function _watchCountForTest(): number {
  return watches.size;
}
export function _reindexDirtyForTest(rootPath: string): boolean | null {
  return watches.get(rootPath)?.reindexDirty ?? null;
}

/** Test seam: force the per-directory fallback (the Linux path) on any OS. */
export function _startWatchForcedPerDirForTest(rootPath: string): boolean {
  if (watches.has(rootPath)) stopWatch(rootPath);
  const w = startWatch(rootPath, true);
  if (!w) return false;
  watches.set(rootPath, w);
  return true;
}

export function _watchModeForTest(rootPath: string): 'recursive' | 'per-dir' | null {
  return watches.get(rootPath)?.mode ?? null;
}

export function _dirWatcherCountForTest(rootPath: string): number | null {
  return watches.get(rootPath)?.watchers.size ?? null;
}

/** Test seam: run the watcher-error path without a real `fs.watch` error. */
export function _simulateWatcherErrorForTest(rootPath: string): boolean {
  const w = watches.get(rootPath);
  if (!w) return false;
  handleWatcherError(rootPath, w, new Error('simulated watcher error'));
  return true;
}

/** Test seam: is a re-attach retry armed for this root? */
export function _reconnectPendingForTest(rootPath: string): boolean {
  return reconnectTimers.has(rootPath);
}

/** Test seam: shrink the get-the-watcher-back backoff (default 5 s). */
export function _setReconnectBaseDelayForTest(ms: number): void {
  reconnectBaseDelayMs = ms;
}

/** Test seam: shrink the index-retry backoff (default 1.5 s). */
export function _setRetryBaseDelayForTest(ms: number): void {
  retryBaseDelayMs = ms;
}

/** Test seam: cap both trailing flush intervals. */
export function _setDebounceForTest(ms: number): void {
  debounceMs = ms;
}

/** Test seam: shrink the reindex debounce (default 1.5 s). */
export function _setReindexDebounceForTest(ms: number): void {
  reindexDebounceMs = ms;
}
