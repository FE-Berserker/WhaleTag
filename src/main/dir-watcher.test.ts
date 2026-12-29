import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import { promises as fsp, realpathSync } from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';

import {
  isMetaPath,
  isFulltextRootTouched,
  syncWatchedRoots,
  setFulltextRoots,
  closeAllWatchers,
  setDirChangedBroadcast,
  _watchCountForTest,
  _reindexDirtyForTest,
  _startWatchForcedPerDirForTest,
  _watchModeForTest,
  _dirWatcherCountForTest,
  _simulateWatcherErrorForTest,
  _reconnectPendingForTest,
  _setReconnectBaseDelayForTest,
  _setRetryBaseDelayForTest,
  _setDebounceForTest,
  watchFlushDelay,
  _setReindexDebounceForTest,
  planReindex,
  indexSyncState,
  whenIndexSettled,
  noteManualRebuild,
  noteManualFulltextRebuild,
  type DirChangedEvent,
} from './dir-watcher';
import * as indexWorkerHost from './index-worker-host';
import { loadRecursiveScan } from './recursive-cache';
import { listDirectoryRecursive } from './services/fs-read';

/** Either rebuild op: a small burst is targeted (`index:refreshPaths`), the
 *  blanket marker / a large burst / a retry walks (`index:build`). */
const isRebuild = (op: string): boolean =>
  op === 'index:build' || op === 'index:refreshPaths';

/**
 * These tests exercise real fs.watch + real timers end to end, so the
 * production debounce/backoff windows (80–250 ms flush, 1.5 s reindex, 1.5 s
 * retry base) would make the suite wait minutes. Shrink the same timers
 * through the test seams; the ordering, coalescing and backoff semantics are
 * unchanged. Deliberate wall-clock assertions below use these scaled values.
 */
const FLUSH_DEBOUNCE_MS = 50;
const REINDEX_DEBOUNCE_MS = 100;
const RETRY_BASE_DELAY_MS = REINDEX_DEBOUNCE_MS;
const RECONNECT_BASE_DELAY_MS = 5_000;
_setDebounceForTest(FLUSH_DEBOUNCE_MS);
_setReindexDebounceForTest(REINDEX_DEBOUNCE_MS);
_setRetryBaseDelayForTest(RETRY_BASE_DELAY_MS);

/**
 * dir-watcher tests (docs/04 §10). The pure path predicates are unit-tested;
 * the watch→debounce→broadcast→reindex chain is exercised end-to-end with a
 * real fs.watch on a temp dir (Windows recursive watch is available in the
 * test runner). The index worker's `request` is stubbed via its CommonJS
 * module binding — no real utilityProcess is spawned.
 */

describe('watcher flush timing', () => {
  it('groups ordinary saves quickly and bounds the wait during bulk writes', () => {
    assert.equal(watchFlushDelay(1, 0), 80);
    assert.equal(watchFlushDelay(8, 100), 80);
    assert.equal(watchFlushDelay(9, 100), 250);
    assert.equal(watchFlushDelay(500, 960), 40);
    assert.equal(watchFlushDelay(2, 1500), 0);
  });
});

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(
  condition: () => boolean,
  description: string,
  timeoutMs = 6000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) assert.fail(`timed out waiting for ${description}`);
    await sleep(25);
  }
}

/**
 * Yields until every timer that is already due has run its callback. One
 * flush arms the file/tag and the full-text rebuild on the same debounce, so
 * a positive wait on one of them proves the deadline has passed — this makes
 * sure a timer armed for that same deadline has had its turn as well, so a
 * negative assertion ("nothing else was requested") cannot pass merely
 * because it was evaluated before the sibling timer fired.
 */
function letDueTimersRun(): Promise<void> {
  return new Promise((r) => setImmediate(r));
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('isMetaPath', () => {
  it('matches .whale at any depth, not lookalikes', () => {
    assert.equal(isMetaPath('.whale'), true);
    assert.equal(isMetaPath('.whale/wsd.json'), true);
    assert.equal(isMetaPath('sub/.whale/thumbs/a.jpg'), true);
    assert.equal(isMetaPath('photos/a.jpg'), false);
    assert.equal(isMetaPath('.whalefoo'), false);
    assert.equal(isMetaPath('sub/.whalefoo/x'), false);
  });
});

// `isSameOrDescendantPath` moved to src/main/path-fold.ts (shared platform
// policy) and is unit-tested in path-fold.test.ts; here it is only exercised
// indirectly through `isFulltextRootTouched`.

describe('isFulltextRootTouched', () => {
  it("treats [''] as a blanket marker for every nested full-text root", () => {
    assert.equal(isFulltextRootTouched('C:/Data', 'C:/Data', ['']), true);
    assert.equal(isFulltextRootTouched('C:/Data', 'C:/Data/notes', ['']), true);
    assert.equal(isFulltextRootTouched('C:/Data', 'C:/Data/a/b', ['']), true);
    assert.equal(isFulltextRootTouched('C:/Data', 'C:/Other', ['']), false);
  });

  it('keeps path-scoped matching and the defensive empty-batch fallback', () => {
    assert.equal(isFulltextRootTouched('C:/Data', 'C:/Data/notes', []), true);
    assert.equal(isFulltextRootTouched('C:/Data', 'C:/Data/notes', ['notes/a.txt']), true);
    assert.equal(isFulltextRootTouched('C:/Data', 'C:/Data/notes', ['notes-old/a.txt']), false);
    assert.equal(isFulltextRootTouched('C:/Data', 'C:/Other', []), false);
  });
});

describe('planReindex', () => {
  it('targets a small, explicit burst', () => {
    assert.deepEqual(planReindex(['a.txt'], false), { kind: 'targeted', paths: ['a.txt'] });
    assert.deepEqual(planReindex(new Set(['a.txt', 'b/c.txt']), false), {
      kind: 'targeted',
      paths: ['a.txt', 'b/c.txt'],
    });
  });

  it("walks for the blanket marker '', an empty set, an oversized burst, or after a failure", () => {
    assert.deepEqual(planReindex(['a.txt', ''], false), { kind: 'full' });
    assert.deepEqual(planReindex([], false), { kind: 'full' });
    assert.deepEqual(planReindex(['a.txt'], true), { kind: 'full' });
    const many = Array.from({ length: 1_001 }, (_, i) => `f${i}.txt`);
    assert.deepEqual(planReindex(many, false), { kind: 'full' });
    assert.deepEqual(planReindex(many.slice(0, 1_000), false).kind, 'targeted');
  });
});

describe('dir-watcher (real fs.watch on temp dir)', () => {
  let root = '';
  let events: DirChangedEvent[];
  let requestCalls: string[];
  /** Path batches handed to `index:refreshPaths`. */
  let refreshPathBatches: string[][];
  let origRequest: typeof indexWorkerHost.request;
  let fulltextHas: boolean;
  let requestOverride:
    | ((op: string, arg?: { rootPath?: string; paths?: string[] }) => Promise<unknown> | unknown)
    | null;

  before(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-watch-'));
    await fsp.mkdir(path.join(root, '.whale'), { recursive: true });
    events = [];
    requestCalls = [];
    refreshPathBatches = [];
    fulltextHas = true;
    requestOverride = null;
    setDirChangedBroadcast((ev) => events.push(ev));
    // Stub the worker: files index exists (ready) → the watcher rebuilds it;
    // fulltext index existence is toggled per test via `fulltextHas`.
    // The binding is restored in `after` (all test files share one process).
    origRequest = indexWorkerHost.request;
    (indexWorkerHost as { request: unknown }).request = async (
      op: string,
      arg?: { rootPath?: string; paths?: string[] }
    ) => {
      requestCalls.push(`${op} ${arg?.rootPath ?? ''}`.trim());
      if (op === 'index:refreshPaths') refreshPathBatches.push(arg?.paths ?? []);
      if (requestOverride) return requestOverride(op, arg);
      if (op === 'index:status') return { count: 5, ready: true, exists: true };
      if (op === 'fulltext:has') return fulltextHas;
      return undefined;
    };
  });

  after(async () => {
    closeAllWatchers();
    setDirChangedBroadcast(null);
    setFulltextRoots([]);
    requestOverride = null;
    (indexWorkerHost as { request: unknown }).request = origRequest;
    await fsp.rm(root, { recursive: true, force: true }).catch(() => undefined);
  });

  it('broadcasts real changes, suppresses .whale churn, rebuilds an existing index', async () => {
    syncWatchedRoots([root]);
    assert.equal(_watchCountForTest(), 1);

    // `.whale/` churn must be suppressed (self-echo guard).
    await fsp.writeFile(path.join(root, '.whale', 'wsd.json'), '{}');
    // A real file must surface.
    await fsp.writeFile(path.join(root, 'hello.txt'), 'hi');

    // The trailing flush is test-scaled to 50ms; reindex follows after another
    // 100ms. Wait for the flush that carries hello.txt, then for the rebuild
    // that flush arms: by then a later flush would have landed too, so the
    // `.whale` check below still sees every path the watcher reported.
    await waitFor(
      () => events.flatMap((e) => e.paths).some((p) => p.endsWith('hello.txt')),
      'the flush that carries hello.txt',
      8000
    );

    // Index existed (stubbed ready) → status probe + a targeted rebuild that
    // re-checks the one changed path. A full walk is not needed for it.
    await waitFor(
      () => requestCalls.some((c) => c.startsWith('index:refreshPaths')),
      'the targeted rebuild',
      8000
    );

    assert.ok(events.length >= 1, 'expected at least one flush');
    const flushed = events.flatMap((e) => e.paths);
    assert.ok(
      flushed.some((p) => p.endsWith('hello.txt')),
      `hello.txt reported in ${JSON.stringify(flushed)}`
    );
    assert.ok(
      !flushed.some((p) => p.includes('.whale')),
      `.whale suppressed in ${JSON.stringify(flushed)}`
    );
    assert.ok(events.every((e) => e.rootPath === root));
    assert.ok(!requestCalls.some((c) => c.startsWith('index:build')), `a one-file change must not walk the root: ${requestCalls.join(', ')}`);
    assert.ok(
      refreshPathBatches.some((paths) => paths.some((p) => p.endsWith('hello.txt'))),
      `hello.txt among the re-checked paths: ${JSON.stringify(refreshPathBatches)}`
    );
  });

  it('keeps rebuilding a root whose index exists but holds no rows', async () => {
    // count=0 + ready=false used to read as "index never built", so a root whose
    // files were all deleted stopped incremental rebuilds for good — files
    // added afterwards never reached the index. `exists` is the real gate.
    requestOverride = (op: string) =>
      op === 'index:status' ? { count: 0, ready: false, exists: true } : undefined;
    try {
      syncWatchedRoots([root]);
      requestCalls.length = 0;
      await fsp.writeFile(path.join(root, 'revived.txt'), 'x');
      await waitFor(
        () => requestCalls.some((c) => isRebuild(c.split(' ')[0])),
        'a rebuild for an emptied index',
        10_000
      );
      assert.ok(
        requestCalls.some((c) => isRebuild(c.split(' ')[0])),
        `expected a rebuild for an emptied index, calls=${JSON.stringify(requestCalls)}`
      );
    } finally {
      requestOverride = null;
      await fsp.rm(path.join(root, 'revived.txt'), { force: true });
      // The tests after this one reuse the watcher created by the first test —
      // stopping it here would leave them watching nothing at all. Restart it
      // immediately so this test hands the shared state back unchanged.
      closeAllWatchers();
      syncWatchedRoots([root]);
    }
  });

  it('retries a failed index rebuild on a quiet root (dirty flag + backoff)', async () => {
    const attempts: string[] = [];
    requestOverride = async (op: string) => {
      if (op === 'index:status') return { count: 5, ready: true, exists: true };
      if (isRebuild(op)) {
        attempts.push(op);
        // Fail the first attempt only: nothing else will touch the root, so a
        // second build proves the watcher re-armed itself instead of waiting
        // for an unrelated filesystem event.
        if (attempts.length === 1) throw new Error('index worker unavailable');
        return undefined;
      }
      return undefined;
    };
    try {
      await fsp.writeFile(path.join(root, 'retry.txt'), 'x');
      await waitFor(() => attempts.length >= 2, 'a retry after the failed build', 12_000);
      assert.ok(
        attempts.length >= 2,
        `expected a retry after the failed build (attempts=${attempts.join(', ')})`
      );
      // The burst named one file, so the first attempt was targeted. The
      // retry walks: whatever was flushed while the failing attempt was
      // backing off may not be in that path set any more.
      assert.equal(attempts[0], 'index:refreshPaths');
      assert.equal(attempts[1], 'index:build');
    } finally {
      requestOverride = null;
      await fsp.rm(path.join(root, 'retry.txt'), { force: true });
    }
  });


  it('a change arriving during the rebuild backoff does not cut it short', async () => {
    let builds = 0;
    requestOverride = async (op: string) => {
      if (op === 'index:status') return { count: 5, ready: true, exists: true };
      if (isRebuild(op)) {
        builds += 1;
        throw new Error('index worker unavailable');
      }
      return undefined;
    };
    // First backoff = 2 s (test-scaled from a 1 s base), far longer than the
    // 100 ms plain reindex debounce.
    _setRetryBaseDelayForTest(1_000);
    try {
      syncWatchedRoots([root]); // no-op unless this test runs alone
      await fsp.writeFile(path.join(root, 'backoff.txt'), 'x');
      await waitFor(() => builds >= 1, 'the first rebuild attempt to run and fail', 12_000);
      assert.equal(builds, 1, 'the first attempt ran and failed');
      const failedAt = Date.now();

      // New churn 300 ms into the 2 s backoff window.
      // The two fixed waits below are deliberate: this is the one test that
      // asserts real wall-clock timing (`Date.now() - failedAt < 2_000`), and
      // "the backoff was not cut short" is a statement about how long nothing
      // happened. There is no observable condition to poll for, and polling
      // would let a shortened backoff hide behind a deadline.
      await sleep(300);
      await fsp.writeFile(path.join(root, 'backoff-2.txt'), 'x');
      // The flush used to re-arm the rebuild at the plain debounce, so the
      // second attempt landed ~150 ms after this event (50 ms flush + 100 ms
      // reindex).
      await sleep(1_000);
      assert.ok(Date.now() - failedAt < 2_000, 'still inside the backoff window');
      assert.equal(
        builds,
        1,
        `the backoff was cut short (builds=${builds}); attempts must stay 2 s apart`
      );
    } finally {
      requestOverride = null;
      _setRetryBaseDelayForTest(RETRY_BASE_DELAY_MS);
      // Drop the still-armed 2 s retry before the next test counts builds.
      closeAllWatchers();
      syncWatchedRoots([root]);
      await fsp.rm(path.join(root, 'backoff.txt'), { force: true });
      await fsp.rm(path.join(root, 'backoff-2.txt'), { force: true });
    }
  });

  it('fulltext root: change inside triggers fulltext:build, outside does not, has=false skips', async () => {
    const fp = path.join(root, 'ftsub');
    await fsp.mkdir(fp, { recursive: true });
    setFulltextRoots([fp]);
    requestCalls.length = 0;

    // Change INSIDE the fulltext root → has probe + build for fp.
    await fsp.writeFile(path.join(fp, 'a.txt'), 'x');
    await waitFor(
      () => requestCalls.some((c) => c.startsWith('fulltext:build')),
      'the full-text rebuild for a change inside the root',
      8000
    );
    assert.ok(
      requestCalls.some((c) => c.startsWith('fulltext:has')),
      `fulltext:has called: ${requestCalls.join(', ')}`
    );
    assert.ok(
      requestCalls.some((c) => c.startsWith('fulltext:build')),
      `fulltext:build called: ${requestCalls.join(', ')}`
    );

    // Change OUTSIDE fp (still inside the location) → no fulltext ops. The
    // file/tag rebuild this flush arms runs on the same reindex debounce a
    // full-text rebuild would have used, so once it has landed the full-text
    // side has had its turn too.
    requestCalls.length = 0;
    await fsp.writeFile(path.join(root, 'outside.txt'), 'x');
    await waitFor(
      () => refreshPathBatches.some((paths) => paths.some((p) => p.endsWith('outside.txt'))),
      'the file/tag rebuild for the change outside the full-text root',
      8000
    );
    await letDueTimersRun();
    assert.ok(
      !requestCalls.some((c) => c.startsWith('fulltext:')),
      `no fulltext ops outside fp: ${requestCalls.join(', ')}`
    );

    // Index missing (has=false) → probed but never built.
    fulltextHas = false;
    requestCalls.length = 0;
    await fsp.writeFile(path.join(fp, 'b.txt'), 'y');
    await waitFor(
      () => requestCalls.some((c) => c.startsWith('fulltext:has')),
      'the full-text probe for b.txt',
      8000
    );
    // The probe answered false, so the chain ends there: wait for it to be
    // over before checking that nothing was built.
    await waitFor(
      () => indexSyncState(root, 'fulltext') === 'idle',
      'the full-text chain to finish',
      8000
    );
    assert.ok(requestCalls.some((c) => c.startsWith('fulltext:has')));
    assert.ok(
      !requestCalls.some((c) => c.startsWith('fulltext:build')),
      'no build when the fulltext index does not exist'
    );
    fulltextHas = true;
  });

  it('schedules one final index rebuild when another change fires during a build', async () => {
    syncWatchedRoots([root]);
    setFulltextRoots([]);
    const firstBuild = deferred();
    let buildCount = 0;
    requestOverride = async (op: string) => {
      if (op === 'index:status') return { count: 5, ready: true, exists: true };
      if (isRebuild(op)) {
        buildCount += 1;
        if (buildCount === 1) await firstBuild.promise;
      }
      return undefined;
    };

    try {
      await fsp.writeFile(path.join(root, 'race-index-first.txt'), 'first');
      await waitFor(() => buildCount === 1, 'the first index build');

      // Wait for the second flush, then let its reindex timer fire
      // while the first build is deliberately still blocked: the timer marks
      // the rebuild dirty instead of starting a second one.
      events.length = 0;
      await fsp.writeFile(path.join(root, 'race-index-second.txt'), 'second');
      await waitFor(
        () => events.flatMap((e) => e.paths).some((p) => p.endsWith('race-index-second.txt')),
        'the second index-change flush'
      );
      await waitFor(
        () => _reindexDirtyForTest(root) === true,
        'the rebuild deferred by the in-flight build to be marked dirty',
        8000
      );
      assert.equal(buildCount, 1, 'the first build is still in flight');

      firstBuild.resolve();
      await waitFor(() => buildCount === 2, 'the dirty follow-up index build');

      // Dirty is consumed before rescheduling: no third build without a new
      // event. A wrongly re-armed rebuild keeps the root pending until it
      // fires, so waiting for the root to go quiet catches it — and catches
      // one that a fixed window could have missed.
      await waitFor(() => indexSyncState(root) === 'idle', 'the root to go quiet', 8000);
      assert.equal(buildCount, 2, 'a quiet root must not rebuild repeatedly');
    } finally {
      firstBuild.resolve();
      requestOverride = null;
    }
  });

  it('schedules one final fulltext rebuild independently of the files index', async () => {
    syncWatchedRoots([root]);
    const fp = path.join(root, 'ft-race');
    await fsp.mkdir(fp, { recursive: true });
    setFulltextRoots([fp]);
    const firstBuild = deferred();
    let buildCount = 0;
    requestOverride = async (op: string) => {
      if (op === 'index:status') return { count: 5, ready: true, exists: true };
      if (op === 'fulltext:has') return true;
      if (op === 'fulltext:build') {
        buildCount += 1;
        if (buildCount === 1) await firstBuild.promise;
      }
      return undefined;
    };

    try {
      await fsp.writeFile(path.join(fp, 'first.txt'), 'first');
      await waitFor(() => buildCount === 1, 'the first fulltext build');

      events.length = 0;
      await fsp.writeFile(path.join(fp, 'second.txt'), 'second');
      await waitFor(
        () => events.flatMap((e) => e.paths).some((p) => p.endsWith('ft-race/second.txt')),
        'the second fulltext-change flush'
      );
      // That flush armed the file/tag rebuild on the same reindex debounce as
      // the full-text one, so once it has landed the full-text timer has
      // fired too (and marked the gated build dirty).
      await waitFor(
        () => indexSyncState(root) === 'idle',
        'the file/tag rebuild the second flush scheduled',
        8000
      );
      await letDueTimersRun();
      assert.equal(buildCount, 1, 'the first fulltext build is still in flight');

      firstBuild.resolve();
      await waitFor(() => buildCount === 2, 'the dirty follow-up fulltext build');

      await waitFor(
        () => indexSyncState(root, 'fulltext') === 'idle',
        'the full-text root to go quiet',
        8000
      );
      assert.equal(buildCount, 2, 'a quiet fulltext root must not rebuild repeatedly');
    } finally {
      firstBuild.resolve();
      requestOverride = null;
      setFulltextRoots([]);
    }
  });

  it('does not reschedule a root removed while a rebuild is in flight', async () => {
    syncWatchedRoots([root]);
    setFulltextRoots([]);
    const firstBuild = deferred();
    let buildCount = 0;
    requestOverride = async (op: string) => {
      if (op === 'index:status') return { count: 5, ready: true, exists: true };
      if (isRebuild(op)) {
        buildCount += 1;
        if (buildCount === 1) await firstBuild.promise;
      }
      return undefined;
    };

    try {
      await fsp.writeFile(path.join(root, 'removed-first.txt'), 'first');
      await waitFor(() => buildCount === 1, 'the first index build');

      events.length = 0;
      await fsp.writeFile(path.join(root, 'removed-second.txt'), 'second');
      await waitFor(
        () => events.flatMap((e) => e.paths).some((p) => p.endsWith('removed-second.txt')),
        'the change made while the build is in flight'
      );
      await waitFor(
        () => _reindexDirtyForTest(root) === true,
        'the deferred rebuild to be marked dirty'
      );
      assert.equal(buildCount, 1);

      syncWatchedRoots([]);
      assert.equal(_watchCountForTest(), 0);
      assert.equal(_reindexDirtyForTest(root), null, 'removed root state is gone');
      firstBuild.resolve();
      // Nothing to poll for: the root is gone, so there is no state left to
      // settle — a retry wrongly re-armed here would only show up as a second
      // build one scaled retry base (~100 ms) later. Real wait on purpose.
      await sleep(300);
      assert.equal(buildCount, 1, 'a removed root must not be rescheduled');
    } finally {
      firstBuild.resolve();
      requestOverride = null;
      setFulltextRoots([]);
    }
  });

  it('unwatches roots removed from the config', () => {
    syncWatchedRoots([root]);
    assert.equal(_watchCountForTest(), 1);
    syncWatchedRoots([]);
    assert.equal(_watchCountForTest(), 0);
  });
});

/**
 * Linux has no `fs.watch {recursive:true}`; the fallback walks the tree and
 * watches every folder. Forced on any OS through the test seam, because the
 * per-dir code path is identical everywhere.
 */
describe('dir-watcher per-directory fallback (Linux path)', () => {
  let root = '';
  let events: DirChangedEvent[];
  let origRequest: typeof indexWorkerHost.request;

  before(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-watch-pd-'));
    events = [];
    setDirChangedBroadcast((ev) => events.push(ev));
    origRequest = indexWorkerHost.request;
    (indexWorkerHost as { request: unknown }).request = async (op: string) => {
      if (op === 'index:status') return { count: 1, ready: true, exists: true };
      return undefined;
    };
  });

  after(async () => {
    closeAllWatchers();
    setDirChangedBroadcast(null);
    (indexWorkerHost as { request: unknown }).request = origRequest;
    await fsp.rm(root, { recursive: true, force: true }).catch(() => undefined);
  });

  it('walks nested folders, follows new subtrees, releases deleted ones', async () => {
    await fsp.mkdir(path.join(root, 'a', 'b'), { recursive: true });
    await fsp.mkdir(path.join(root, '.whale'), { recursive: true });
    await fsp.mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true });

    assert.equal(_startWatchForcedPerDirForTest(root), true);
    assert.equal(_watchModeForTest(root), 'per-dir');
    // root + a + a/b; `.whale` and `node_modules` are never descended into.
    await waitFor(
      () => (_dirWatcherCountForTest(root) ?? 0) === 3,
      'one watcher per real folder'
    );

    // Warm a scan at the root; a change two folders below it won't touch
    // the root's mtime. Even a later navigation without force must see it.
    const read = () => loadRecursiveScan(root, 3, listDirectoryRecursive);
    const nested = path.join(root, 'a', 'b', 'one.txt');
    assert.ok(!(await read()).some((e) => e.path === nested));
    await fsp.writeFile(nested, 'one');
    await waitFor(
      () => events.flatMap((e) => e.paths).includes('a/b/one.txt'),
      'a change two levels down'
    );
    assert.ok((await read()).some((e) => e.path === nested));

    // A folder created after the initial walk must be followed, including its
    // children created in the same call (mkdir -p style).
    events.length = 0;
    await fsp.mkdir(path.join(root, 'a', 'fresh', 'inner'), { recursive: true });
    await waitFor(
      () => (_dirWatcherCountForTest(root) ?? 0) >= 5,
      'watchers attached to the new subtree'
    );
    await fsp.writeFile(path.join(root, 'a', 'fresh', 'inner', 'deep.txt'), 'deep');
    await waitFor(
      () => events.flatMap((e) => e.paths).includes('a/fresh/inner/deep.txt'),
      'a change inside the newly created subtree'
    );

    // Deleting the subtree must release its watchers (not leak one per delete).
    const eventsBeforeDelete = events.length;
    await fsp.rm(path.join(root, 'a', 'fresh'), { recursive: true, force: true });
    await waitFor(
      () => (_dirWatcherCountForTest(root) ?? 0) === 3,
      'watchers released for the deleted subtree'
    );

    // Churn in the excluded trees never reaches the watcher or the renderer.
    // Wait out the debounced flush from the delete above first, otherwise its
    // trailing flush lands in this observation window. The folder watcher that
    // reported the delete queued it too, so that flush is certain to come.
    await waitFor(
      () => events.length > eventsBeforeDelete,
      'the trailing flush from the delete',
      8000
    );
    events.length = 0;
    await fsp.writeFile(path.join(root, 'node_modules', 'pkg', 'x.js'), 'x');
    await fsp.writeFile(path.join(root, '.whale', 'wsd.json'), '{}');
    // Nothing to poll for: the excluded trees have no watcher at all, so a
    // wrongly queued path could only show up as an event one scaled flush
    // debounce (~50 ms) later. Real wait on purpose, past the debounce.
    await sleep(250);
    assert.equal(events.length, 0, `excluded trees produced ${JSON.stringify(events)}`);
  });
});

/**
 * Recovery paths (docs/04 §10): a watcher error must not leave the location
 * silently unwatched, and a root removed mid-rebuild must stop retrying.
 */
describe('dir-watcher self-heal', () => {
  let root = '';
  let origRequest: typeof indexWorkerHost.request;
  let buildGate: { promise: Promise<void>; resolve: () => void } | null = null;
  let buildCount = 0;
  /** `<op> <root>` of every rebuild request, for asserting which root walked. */
  let rebuildRequests: string[];

  before(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-watch-heal-'));
    origRequest = indexWorkerHost.request;
    rebuildRequests = [];
    (indexWorkerHost as { request: unknown }).request = async (
      op: string,
      arg?: { rootPath?: string }
    ) => {
      if (op === 'index:status') return { count: 1, ready: true, exists: true };
      if (isRebuild(op)) {
        buildCount += 1;
        rebuildRequests.push(`${op} ${arg?.rootPath ?? ''}`);
        if (buildGate && buildCount === 1) {
          await buildGate.promise;
          throw new Error('simulated build failure');
        }
      }
      return undefined;
    };
  });

  after(async () => {
    closeAllWatchers();
    _setReconnectBaseDelayForTest(RECONNECT_BASE_DELAY_MS);
    _setRetryBaseDelayForTest(RETRY_BASE_DELAY_MS);
    (indexWorkerHost as { request: unknown }).request = origRequest;
    await fsp.rm(root, { recursive: true, force: true }).catch(() => undefined);
  });

  it('re-attaches a root whose watcher errored out', async () => {
    _setReconnectBaseDelayForTest(25);
    syncWatchedRoots([root]);
    assert.equal(_watchCountForTest(), 1);

    assert.equal(_simulateWatcherErrorForTest(root), true);
    assert.equal(_watchCountForTest(), 0, 'dead watcher dropped');
    assert.equal(_reconnectPendingForTest(root), true, 'retry armed');

    await waitFor(() => _watchCountForTest() === 1, 'watcher re-attached', 3000);
    assert.equal(_reconnectPendingForTest(root), false, 'retry consumed');
  });

  it('drops the pending retry when the root leaves the config', async () => {
    _setReconnectBaseDelayForTest(25);
    syncWatchedRoots([root]);
    _simulateWatcherErrorForTest(root);
    assert.equal(_reconnectPendingForTest(root), true);

    syncWatchedRoots([]);
    assert.equal(_reconnectPendingForTest(root), false, 'retry cancelled');
    // Nothing to poll for: a retry that survived the cancel would only show
    // up as a re-attached watcher 25ms later. Real wait on purpose.
    await sleep(120);
    assert.equal(_watchCountForTest(), 0, 'removed root stays unwatched');
  });

  it('stops retrying a failing rebuild after the root is removed', async () => {
    _setRetryBaseDelayForTest(25);
    buildCount = 0;
    buildGate = deferred();
    syncWatchedRoots([root]);
    setFulltextRoots([]);

    try {
      await fsp.writeFile(path.join(root, 'heal-fail.txt'), 'x');
      await waitFor(() => buildCount === 1, 'the first rebuild', 5000);

      // Remove the root while the rebuild is still running, then let it fail.
      syncWatchedRoots([]);
      assert.equal(_watchCountForTest(), 0);
      buildGate.resolve();
      // Nothing to poll for: the root is gone, so a retry wrongly re-armed by
      // the failed attempt would only show up as a second build 50ms later.
      // Real wait on purpose.
      await sleep(250); // > retryDelay(1) with the 25 ms test base

      assert.equal(buildCount, 1, 'a removed root must not retry its rebuild');
    } finally {
      buildGate?.resolve();
      buildGate = null;
    }
  });

  it('keeps retrying a root that was not there when the roots were pushed, and catches up once it is back', async () => {
    const events: DirChangedEvent[] = [];
    setDirChangedBroadcast((ev) => events.push(ev));
    const offline = path.join(root, 'offline');
    try {
      _setReconnectBaseDelayForTest(25);
      syncWatchedRoots([offline]);
      assert.equal(_watchCountForTest(), 0, 'nothing to watch yet');
      assert.equal(_reconnectPendingForTest(offline), true, 'retry armed');

      // The drive is plugged back in / the share comes up.
      await fsp.mkdir(offline);
      await waitFor(() => _watchCountForTest() === 1, 'the root watched once it is back', 3000);
      assert.equal(_reconnectPendingForTest(offline), false, 'retry consumed');

      // Nobody saw this root until now: the listing is told to refresh, and
      // the index walks the root instead of trusting what it already had.
      await waitFor(() => events.length > 0, 'the catch-up broadcast', 3000);
      assert.deepEqual(events[0], { rootPath: offline, paths: [''] });
      await waitFor(
        () => rebuildRequests.includes(`index:build ${offline}`),
        'the catch-up rebuild',
        3000
      );
    } finally {
      syncWatchedRoots([]);
      setDirChangedBroadcast(null);
      await fsp.rm(offline, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('catches up once a minute at most, so a root that keeps dying does not walk its index on every reconnect', async () => {
    const events: DirChangedEvent[] = [];
    setDirChangedBroadcast((ev) => events.push(ev));
    const flapping = path.join(root, 'flapping');
    try {
      _setReconnectBaseDelayForTest(25);
      syncWatchedRoots([flapping]);
      assert.equal(_reconnectPendingForTest(flapping), true, 'not there yet');
      await fsp.mkdir(flapping);
      // A roots push that finds the folder back restores the watch itself.
      syncWatchedRoots([flapping]);
      assert.equal(_watchCountForTest(), 1);
      assert.equal(_reconnectPendingForTest(flapping), false, 'no retry left armed');
      await waitFor(() => events.length > 0, 'the catch-up after the push', 3000);
      assert.deepEqual(events[0], { rootPath: flapping, paths: [''] });

      // The watch dies again at once and the retry re-attaches it: within the
      // cooldown that restores the watch and nothing more.
      assert.equal(_simulateWatcherErrorForTest(flapping), true);
      await waitFor(() => _watchCountForTest() === 1, 'watcher re-attached', 3000);
      await sleep(250); // well past the flush debounce (50 ms)
      assert.equal(events.length, 1, 'no second catch-up within the cooldown');
    } finally {
      syncWatchedRoots([]);
      setDirChangedBroadcast(null);
      await fsp.rm(flapping, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('drops the retry of a root that never showed up once it leaves the config', async () => {
    const never = path.join(root, 'never');
    _setReconnectBaseDelayForTest(25);
    syncWatchedRoots([never]);
    assert.equal(_reconnectPendingForTest(never), true);

    syncWatchedRoots([]);
    assert.equal(_reconnectPendingForTest(never), false, 'retry cancelled');
    // It appears after all: a retry that survived the cancel would watch it.
    await fsp.mkdir(never);
    await sleep(120);
    assert.equal(_watchCountForTest(), 0, 'a removed root stays unwatched');
    await fsp.rm(never, { recursive: true, force: true });
  });
});

/**
 * Settle hook (docs/21 §5): the MCP read tools ask `whenIndexSettled` before
 * they search, so a query right after an external change is answered from the
 * rebuilt index instead of the stale one — without the client having to
 * rebuild anything by hand.
 */
describe('dir-watcher index settle hook', () => {
  let root = '';
  let otherRoot = '';
  let origRequest: typeof indexWorkerHost.request;
  let buildGate: { promise: Promise<void>; resolve: () => void } | null = null;
  let buildCount = 0;
  /** While set, every rebuild the watcher asks for fails (worker down). */
  let failBuilds = false;
  /** While set, every full-text rebuild fails (used with a full-text root). */
  let failFulltextBuilds = false;
  let fulltextGate: { promise: Promise<void>; resolve: () => void } | null = null;
  let fulltextBuilds = 0;

  before(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-watch-settle-'));
    otherRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-watch-settle-other-'));
    origRequest = indexWorkerHost.request;
    (indexWorkerHost as { request: unknown }).request = async (op: string) => {
      if (op === 'index:status') return { count: 1, ready: true, exists: true };
      if (isRebuild(op)) {
        buildCount += 1;
        if (failBuilds) throw new Error('simulated index worker failure');
        if (buildGate) await buildGate.promise;
      }
      if (op === 'fulltext:has') return true; // only the tests with a full-text root
      if (op === 'fulltext:build') {
        fulltextBuilds += 1;
        if (failFulltextBuilds) throw new Error('simulated full-text worker failure');
        if (fulltextGate) await fulltextGate.promise;
        return 0;
      }
      return undefined;
    };
  });

  after(async () => {
    buildGate?.resolve();
    fulltextGate?.resolve();
    closeAllWatchers();
    setFulltextRoots([]);
    (indexWorkerHost as { request: unknown }).request = origRequest;
    await fsp.rm(root, { recursive: true, force: true }).catch(() => undefined);
    await fsp.rm(otherRoot, { recursive: true, force: true }).catch(() => undefined);
  });

  it('answers "unwatched" at once for a root no watcher covers', async () => {
    assert.equal(indexSyncState(otherRoot), 'unwatched');
    assert.equal(await whenIndexSettled(otherRoot, 10_000), 'unwatched');
  });

  it('is idle on a quiet root, pending until a triggered rebuild has landed', async () => {
    syncWatchedRoots([root]);
    setFulltextRoots([]);
    buildCount = 0;
    buildGate = deferred();
    try {
      // Just started and untouched: nothing to wait for.
      assert.equal(indexSyncState(root), 'idle');
      assert.equal(await whenIndexSettled(root, 1000), 'idle');

      // A change puts the root to work: debounce → armed rebuild → build
      // (held open by the gate). Both phases read as pending.
      await fsp.writeFile(path.join(root, 'settle.txt'), 'x');
      await waitFor(() => indexSyncState(root) === 'pending', 'the change to be picked up');
      const settled = whenIndexSettled(root, 10_000);
      await waitFor(() => buildCount === 1, 'the gated rebuild to start');
      assert.equal(indexSyncState(root), 'pending');
      let answered = false;
      void settled.then(() => {
        answered = true;
      });
      // Nothing to poll for: the waiter must NOT resolve while the rebuild is
      // gated, and nothing else changes meanwhile. Real wait on purpose.
      await sleep(150);
      assert.equal(answered, false, 'the waiter must sit out the rebuild');

      // Rebuild done → quiet → the waiter is released as idle.
      buildGate.resolve();
      assert.equal(await settled, 'idle');
      assert.equal(indexSyncState(root), 'idle');
    } finally {
      buildGate?.resolve();
      buildGate = null;
    }
  });

  it('gives up with "timeout" while a rebuild keeps running', async () => {
    buildCount = 0;
    buildGate = deferred();
    try {
      await fsp.writeFile(path.join(root, 'settle-slow.txt'), 'x');
      await waitFor(() => buildCount === 1, 'the gated rebuild to start', 8000);
      assert.equal(await whenIndexSettled(root, 200), 'timeout');
    } finally {
      buildGate.resolve();
      buildGate = null;
      // Let the released rebuild finish before the next test counts builds.
      await waitFor(() => indexSyncState(root) === 'idle', 'the root to go quiet', 8000);
    }
  });

  it('reports "error" while the automatic rebuild keeps failing, and recovers on a good retry', async () => {
    // Short back-off: the retry after the failure is due 2 × 25 ms later.
    _setRetryBaseDelayForTest(25);
    buildCount = 0;
    failBuilds = true;
    const warn = console.warn;
    console.warn = () => undefined; // the watcher logs every failed attempt
    try {
      await fsp.writeFile(path.join(root, 'settle-fail.txt'), 'x');
      await waitFor(() => buildCount === 1, 'the failing rebuild to be attempted', 8000);
      await waitFor(() => indexSyncState(root) === 'error', 'the failure to be reported', 8000);

      // Only a back-off retry is armed: a waiter gets the verdict at once
      // instead of sitting out a wait that cannot succeed.
      assert.equal(await whenIndexSettled(root, 10_000), 'error');

      // The worker heals → the retry lands → quiet again.
      failBuilds = false;
      await waitFor(() => buildCount === 2, 'the back-off retry', 8000);
      await waitFor(() => indexSyncState(root) === 'idle', 'the retry to land', 8000);
      assert.equal(await whenIndexSettled(root, 1000), 'idle');
    } finally {
      failBuilds = false;
      console.warn = warn;
      _setRetryBaseDelayForTest(RETRY_BASE_DELAY_MS);
      await waitFor(() => indexSyncState(root) === 'idle', 'the root to go quiet', 8000);
    }
  });

  it('releases waiters as "unwatched" when the root leaves the config mid-rebuild', async () => {
    buildCount = 0;
    buildGate = deferred();
    try {
      await fsp.writeFile(path.join(root, 'settle-removed.txt'), 'x');
      await waitFor(() => buildCount === 1, 'the gated rebuild to start', 8000);
      const settled = whenIndexSettled(root, 10_000);
      syncWatchedRoots([]);
      assert.equal(await settled, 'unwatched');
      assert.equal(indexSyncState(root), 'unwatched');
    } finally {
      buildGate.resolve();
      buildGate = null;
    }
  });

  it('matches other spellings of a watched root (separators, case, trailing separator)', async () => {
    syncWatchedRoots([root]);
    try {
      const spellings = [root + path.sep, root.split(path.sep).join('/')];
      if (process.platform === 'win32') spellings.push(root.toLowerCase(), root.toUpperCase());
      for (const spelling of spellings) {
        assert.equal(indexSyncState(spelling), 'idle', spelling);
        assert.equal(await whenIndexSettled(spelling, 10), 'idle', spelling);
      }
    } finally {
      syncWatchedRoots([]);
    }
  });

  it('a manual full rebuild clears the failed state instead of pointing at another rebuild', async () => {
    // The retry a failure arms is a minute out, so only the manual rebuild
    // can make the root look healthy again within this test.
    _setRetryBaseDelayForTest(60_000);
    syncWatchedRoots([root]);
    setFulltextRoots([]);
    buildCount = 0;
    failBuilds = true;
    const warn = console.warn;
    console.warn = () => undefined; // the watcher logs every failed attempt
    try {
      // Nothing is owed when the index is rebuilt by hand: quiet at once.
      await fsp.writeFile(path.join(root, 'settle-manual.txt'), 'x');
      await waitFor(() => buildCount === 1, 'the failing rebuild to be attempted', 8000);
      await waitFor(() => indexSyncState(root) === 'error', 'the failure to be reported', 8000);
      failBuilds = false;
      noteManualRebuild(root);
      assert.equal(indexSyncState(root), 'idle');
      assert.equal(await whenIndexSettled(root, 1000), 'idle');

      // A change that arrived during the back-off is rebuilt at the plain
      // debounce, not a minute later.
      failBuilds = true;
      await fsp.writeFile(path.join(root, 'settle-manual-2.txt'), 'x');
      await waitFor(() => buildCount === 2, 'the second failing rebuild to be attempted', 8000);
      await waitFor(() => indexSyncState(root) === 'error', 'the second failure to be reported', 8000);
      await fsp.writeFile(path.join(root, 'settle-manual-3.txt'), 'x');
      // Nothing to poll for: a failing root stays `error` through the flush
      // (the back-off retry is already armed), so the flush that queues this
      // change behind the back-off is invisible. Real wait on purpose.
      await sleep(250); // past the scaled flush debounce: queued behind the back-off
      failBuilds = false;
      noteManualRebuild(root);
      await waitFor(() => buildCount === 3, 'the queued change to be rebuilt now', 8000);
      await waitFor(() => indexSyncState(root) === 'idle', 'the root to go quiet', 8000);
    } finally {
      failBuilds = false;
      console.warn = warn;
      _setRetryBaseDelayForTest(RETRY_BASE_DELAY_MS);
      syncWatchedRoots([]);
    }
  });

  it('keeps the full-text rebuild apart: neither a failing nor a slow one holds up the file/tag index', async () => {
    _setRetryBaseDelayForTest(60_000);
    syncWatchedRoots([root]);
    setFulltextRoots([root]);
    failFulltextBuilds = true;
    fulltextBuilds = 0;
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      // Failing: reported on its own kind, answered at once there.
      await fsp.writeFile(path.join(root, 'settle-fulltext.txt'), 'x');
      await waitFor(
        () => indexSyncState(root, 'fulltext') === 'error',
        'the full-text failure to be reported',
        8000
      );
      await waitFor(() => indexSyncState(root) === 'idle', 'the file/tag rebuild to land', 8000);
      assert.equal(await whenIndexSettled(root, 1000), 'idle');
      assert.equal(await whenIndexSettled(root, 10_000, 'fulltext'), 'error');

      // Rebuilt by hand: the verdict is withdrawn and the back-off is cut.
      failFulltextBuilds = false;
      noteManualFulltextRebuild(root);
      assert.notEqual(indexSyncState(root, 'fulltext'), 'error');
      await waitFor(() => indexSyncState(root, 'fulltext') === 'idle', 'the full-text root to go quiet', 8000);

      // Slow: a full-text pass in flight is not the file/tag index's business.
      fulltextGate = deferred();
      await fsp.writeFile(path.join(root, 'settle-fulltext-2.txt'), 'x');
      await waitFor(() => fulltextBuilds === 2, 'the gated full-text rebuild to start', 8000);
      await waitFor(() => indexSyncState(root) === 'idle', 'the file/tag rebuild to land', 8000);
      assert.equal(indexSyncState(root, 'fulltext'), 'pending');
      const started = Date.now();
      assert.equal(await whenIndexSettled(root, 10_000), 'idle');
      assert.ok(Date.now() - started < 900, 'a file/tag waiter must not sit out a full-text pass');
      assert.equal(await whenIndexSettled(root, 200, 'fulltext'), 'timeout');
    } finally {
      failFulltextBuilds = false;
      fulltextGate?.resolve();
      fulltextGate = null;
      console.warn = warn;
      _setRetryBaseDelayForTest(RETRY_BASE_DELAY_MS);
      setFulltextRoots([]);
      syncWatchedRoots([]);
    }
  });

  it('a full-text root removed from the config takes its failure history with it', async () => {
    _setRetryBaseDelayForTest(60_000);
    syncWatchedRoots([root]);
    setFulltextRoots([root]);
    failFulltextBuilds = true;
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      await fsp.writeFile(path.join(root, 'drop-fulltext-failure.txt'), 'x');
      await waitFor(
        () => indexSyncState(root, 'fulltext') === 'error',
        'the full-text failure to be reported',
        8000
      );

      // Off the config and straight back on: the root is owed nothing yet,
      // so it must not report the old failure, nor resume at its back-off.
      setFulltextRoots([]);
      setFulltextRoots([root]);
      assert.equal(indexSyncState(root, 'fulltext'), 'idle');

      // With the worker healthy again, one change goes through the plain
      // debounce — not the stale minute-long retry the failure had armed.
      failFulltextBuilds = false;
      fulltextBuilds = 0;
      await fsp.writeFile(path.join(root, 'drop-fulltext-failure-2.txt'), 'x');
      await waitFor(() => fulltextBuilds === 1, 'the fresh rebuild to run', 8000);
      await waitFor(() => indexSyncState(root, 'fulltext') === 'idle', 'the root to go quiet', 8000);
    } finally {
      failFulltextBuilds = false;
      console.warn = warn;
      _setRetryBaseDelayForTest(RETRY_BASE_DELAY_MS);
      setFulltextRoots([]);
      syncWatchedRoots([]);
    }
  });
});

/**
 * The 8.3 short spelling of a folder (`C:\Users\RUNNER~1\...`): the spelling
 * `os.tmpdir()` has on a GitHub Windows runner. Null when this is not Windows
 * or the volume keeps no short names.
 */
async function shortSpelledDir(): Promise<{ root: string; remove: string } | null> {
  if (process.platform !== 'win32') return null;
  const differsFromCanonical = (p: string): boolean =>
    realpathSync.native(p).toLowerCase() !== path.resolve(p).toLowerCase();
  const tmp = os.tmpdir();
  if (differsFromCanonical(tmp)) {
    // Already the runner's spelling: anything created below it is spelled the
    // same way.
    const below = await fsp.mkdtemp(path.join(tmp, 'whale-watch-'));
    return { root: below, remove: below };
  }
  const long = await fsp.mkdtemp(path.join(tmp, 'whale-watch-a-rather-long-directory-name-'));
  const short = await shortSpelling(long);
  if (short !== null) return { root: short, remove: long };
  await fsp.rm(long, { recursive: true, force: true });
  return null;
}

const execFileAsync = promisify(execFile);

/**
 * The 8.3 short spelling of an existing folder (`C:\Users\RUNNER~1\...`), or
 * null when this is not Windows or the volume keeps no short names.
 */
async function shortSpelling(dir: string): Promise<string | null> {
  if (process.platform !== 'win32') return null;
  // Verbatim arguments: Node must not re-quote the `for` command.
  const { stdout } = await execFileAsync('cmd.exe', ['/d', '/c', `for %I in ("${dir}") do @echo %~sI`], {
    windowsVerbatimArguments: true,
  });
  const short = stdout.trim();
  return short && short.toLowerCase() !== dir.toLowerCase() ? short : null;
}

/**
 * `fs.watch` reports names relative to the path it was handed, and libuv on
 * Windows cuts them out of the canonical path by the LENGTH of that path. For
 * a root spelled by an 8.3 short name every name came back as the tail of the
 * long path: the broadcast named folders that do not exist, and the full-text
 * rebuild never matched its root.
 */
describe('dir-watcher: a root spelled by an 8.3 short name', () => {
  let root = '';
  let removal = '';
  let available = false;
  let events: DirChangedEvent[];
  let calls: string[];
  let origRequest: typeof indexWorkerHost.request;

  before(async () => {
    const spelled = await shortSpelledDir();
    available = spelled !== null;
    if (!spelled) return;
    root = spelled.root;
    removal = spelled.remove;
    assert.notEqual(root.toLowerCase(), realpathSync.native(root).toLowerCase(), 'the root is not spelled canonically');
    await fsp.mkdir(path.join(root, 'sub'), { recursive: true });
  });

  after(async () => {
    syncWatchedRoots([]);
    setFulltextRoots([]);
    if (removal) await fsp.rm(removal, { recursive: true, force: true }).catch(() => undefined);
  });

  beforeEach(() => {
    events = [];
    calls = [];
    setDirChangedBroadcast((ev) => events.push(ev));
    origRequest = indexWorkerHost.request;
    (indexWorkerHost as { request: unknown }).request = async (op: string) => {
      calls.push(op);
      if (op === 'index:status') return { count: 1, ready: true, exists: true };
      if (op === 'fulltext:has') return true;
      return undefined;
    };
  });

  afterEach(() => {
    (indexWorkerHost as { request: unknown }).request = origRequest;
    setDirChangedBroadcast(null);
  });

  /** Every name the watcher reported names something that exists under the
   *  root: none is the tail of the canonical path. */
  async function assertNamesExistUnderRoot(): Promise<void> {
    for (const reported of events.flatMap((e) => e.paths)) {
      await assert.doesNotReject(
        () => fsp.stat(path.join(root, reported)),
        `reported name "${reported}" does not exist under the root`
      );
    }
  }

  it('reports names relative to the root and rebuilds the full-text root below it (recursive watch)', async (t) => {
    if (!available) {
      t.skip('this machine has no 8.3 short name to test with');
      return;
    }
    setFulltextRoots([path.join(root, 'sub')]);
    syncWatchedRoots([root]);
    assert.equal(_watchModeForTest(root), 'recursive');

    await fsp.writeFile(path.join(root, 'sub', 'x.txt'), 'x');
    await waitFor(
      () => events.flatMap((e) => e.paths).includes('sub/x.txt'),
      'the change, named relative to the root'
    );
    await assertNamesExistUnderRoot();
    assert.ok(events.every((e) => e.rootPath === root), 'the broadcast keeps the configured spelling');
    await waitFor(() => calls.includes('fulltext:build'), 'the full-text root below it to be rebuilt');
  });

  it('reports names relative to the root and follows new folders (per-directory watch)', async (t) => {
    if (!available) {
      t.skip('this machine has no 8.3 short name to test with');
      return;
    }
    assert.equal(_startWatchForcedPerDirForTest(root), true);
    assert.equal(_watchModeForTest(root), 'per-dir');
    await waitFor(() => (_dirWatcherCountForTest(root) ?? 0) === 2, 'one watcher per real folder');

    await fsp.writeFile(path.join(root, 'sub', 'y.txt'), 'y');
    await waitFor(
      () => events.flatMap((e) => e.paths).includes('sub/y.txt'),
      'a change under the short-spelled root, named relative to it'
    );
    await assertNamesExistUnderRoot();

    // A folder created after the initial walk is followed: its first file is
    // reported too.
    events.length = 0;
    await fsp.mkdir(path.join(root, 'fresh'));
    await fsp.writeFile(path.join(root, 'fresh', 'z.txt'), 'z');
    await waitFor(
      () => events.flatMap((e) => e.paths).includes('fresh/z.txt'),
      'the first file in a folder created after the walk'
    );
    await assertNamesExistUnderRoot();
  });
});
