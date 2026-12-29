import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import globalJsdom from 'global-jsdom';
import type {
  CollectionReview, CollectionReviewSnapshot, CollectionTagEdit, CollectionTagResult, DirEntry, IndexEntry,
} from '../../../shared/ipc-types';
import { createModuleInjector } from '../../test-support/module-cache';
import type { CollectionBatch } from '../../domain/collection-recovery';

const { inject, restore } = createModuleInjector(createRequire(__filename));
let rtl: typeof import('@testing-library/react');
let useCollectionTags: typeof import('./useCollectionTags').useCollectionTags;
let flushCollectionSaves: typeof import('../../services/collection-save-flush').flushCollectionSaves;
let dispose: () => void;

const rootPath = '/photos';
const entries: IndexEntry[] = ['a/image.jpg', 'b/image.jpg', 'c/image.jpg', 'notes.txt'].map((path, i) => ({
  path, name: path.split('/').pop()!, tags: ['review'], mtime: 101, size: 33,
  identity: String(i).repeat(64),
  isDir: false, ext: path.endsWith('txt') ? 'txt' : 'jpg',
}));
const files = entries.map((entry) => ({ path: rootPath + '/' + entry.path } as DirEntry));
const [a, b, c] = files.map(({ path }) => path);
const change = { add: ['done'], remove: ['review'] };
const writes: CollectionTagEdit[][] = [];
const syncs: string[][] = [];
const notices: string[] = [];
const exact: string[][] = [];
const review = (filePath: string): CollectionReviewSnapshot => ({
  filePath, identity: 'f'.repeat(64), size: 11, mtime: 15, isDir: false, tags: ['current'],
});
let reviewRows = async (paths: string[]): Promise<CollectionReview[]> => paths.map(review);
let stored: CollectionBatch | undefined;
const saveRecovery = (batch: CollectionBatch | null) => {
  stored = batch && (batch.failures.length || batch.indexErrors.length || batch.uncertain.length)
    ? JSON.parse(JSON.stringify(batch)) : undefined;
};
let reloads = 0;
let permitted = true;
let syncError = false;
let reply: () => Promise<CollectionTagResult[]>;

before(async () => {
  dispose = globalJsdom();
  rtl = await import('@testing-library/react');
  inject('-/services/ipc-api', {
    ipcApi: {
      canEditCollection: async (root: string) => root === rootPath && permitted,
      reviewCollectionTags: async (root: string, paths: string[]) => {
        assert.equal(root, rootPath);
        return reviewRows(paths);
      },
      verifyCollectionTags: async (root: string, proofs: unknown[], paths: string[]) => {
        assert.equal(root, rootPath);
        assert.deepEqual(proofs, []);
        exact.push(paths);
        return { confirmed: [], indexErrors: syncError ? [{ filePath: paths[0], error: 'offline' }] : [] };
      },
      refreshCollectionIndex: async (root: string, paths: string[]) => {
        assert.equal(root, rootPath);
        syncs.push(paths);
        if (syncError) throw new Error('offline');
      },
    },
  });
  inject('-/services/app-notice', { notifyApp: (message: string) => notices.push(message) });
  inject('-/hooks/TagMetaContextProvider', {
    useTagMetaContext: () => ({
      saveCollection: async (root: string, edits: CollectionTagEdit[]) => {
        assert.equal(root, rootPath);
        writes.push(edits);
        return reply();
      },
    }),
  });
  ({ useCollectionTags } = await import('./useCollectionTags'));
  ({ flushCollectionSaves } = await import('../../services/collection-save-flush'));
});
afterEach(() => {
  rtl.cleanup();
  reviewRows = async (paths) => paths.map(review);
  exact.length = writes.length = syncs.length = notices.length = reloads = 0;
  permitted = true;
  syncError = false;
  stored = undefined;
});
after(() => { restore(); dispose(); });

function start(readOnly = false, rows = entries) {
  return rtl.renderHook(useCollectionTags, {
    initialProps: {
      rootPath, readOnly, entries: rows, reloadLoaded: () => { reloads++; }, recovery: stored, saveRecovery,
    },
  });
}

describe('collection tag receipts and retries', () => {
  it('waits for the non-retryable checkpoint and uses a new operation id for each attempt', async () => {
    let ready!: () => void;
    const ids: string[] = [];
    const { result } = rtl.renderHook(() => useCollectionTags({
      rootPath, readOnly: false, entries, reloadLoaded: () => {},
      saveRecovery: (batch) => {
        saveRecovery(batch);
        if (!batch?.operationId) return;
        ids.push(batch.operationId);
        return new Promise<void>((resolve) => { ready = resolve; });
      },
    }));
    await rtl.waitFor(() => assert.ok(result.current.canApply));
    reply = async () => [{ filePath: a, error: 'busy' }];
    rtl.act(() => result.current.apply([files[0]], change));
    assert.deepEqual(stored?.uncertain, [a]);
    assert.deepEqual(stored?.failures, []);
    assert.deepEqual(stored?.proofs, [{ filePath: a, identity: entries[0].identity, operationId: ids[0] }]);
    assert.equal(writes.length, 0);
    await rtl.act(async () => ready());
    assert.equal(writes.length, 1);
    assert.equal(stored?.operationId, undefined);
    rtl.act(() => result.current.retry?.());
    assert.equal(ids.length, 2);
    assert.notEqual(ids[0], ids[1]);
    assert.deepEqual(stored?.proofs, [{ filePath: a, identity: entries[0].identity, operationId: ids[1] }]);
    assert.match(ids[0], /^[a-f0-9]{32}$/);
    assert.equal(writes.length, 1);
    assert.deepEqual(stored?.failures, []);
    reply = async () => [{ filePath: a, tags: ['done'] }];
    await rtl.act(async () => ready());
    assert.equal(writes.length, 2);
    assert.equal(stored, undefined);
  });

  it('refreshes a window already open when startup verification finishes, without replaying an edit', async () => {
    stored = { saved: 0, uncertain: [a, b], failures: [], add: [], remove: [], indexErrors: [] };
    const { result, rerender } = start();
    const props = { rootPath, readOnly: false, entries, reloadLoaded: () => { reloads++; }, saveRecovery };
    await rtl.waitFor(() => assert.ok(result.current.writable));
    const verified = { ...stored, saved: 1, uncertain: [b] };
    rerender({ ...props, recovery: verified });
    assert.deepEqual(result.current.report?.uncertain, [b]);
    assert.equal(result.current.report?.saved, 1);
    assert.ok(result.current.restored);
    assert.equal(reloads, 1);
    rerender({ ...props, recovery: verified });
    assert.equal(reloads, 1);
    rerender({ ...props, recovery: undefined });
    assert.equal(reloads, 2);
    assert.equal(result.current.report, null);
    assert.ok(result.current.canApply);
    assert.deepEqual(writes, []);
  });

  it('keeps legacy paths across refresh and only acknowledges the reviewed path without claiming a save', async () => {
    const proof = { filePath: c, identity: '2'.repeat(64), operationId: 'a'.repeat(32) };
    stored = { saved: 1, uncertain: [a, b, c], proofs: [proof], failures: [], add: [], remove: [],
      indexErrors: [{ filePath: files[3].path, error: 'busy' }] };
    const first = start();
    await rtl.waitFor(() => assert.ok(first.result.current.writable));
    assert.deepEqual(first.result.current.legacyPaths, [a, b]);
    await assert.rejects(first.result.current.readLegacy!([c]), /no longer available/);
    assert.ok(!await first.result.current.confirmLegacy!(review(c)));
    first.result.current.forgetLegacy(c);
    assert.deepEqual(stored.proofs, [proof]);
    await rtl.act(async () => first.result.current.sync());
    assert.deepEqual(syncs, [[files[3].path, c]]);
    assert.deepEqual(exact, [[a, b]]);
    assert.deepEqual(stored.uncertain, [a, b]);
    assert.equal(stored.saved, 1);
    assert.equal(first.result.current.canApply, false);
    assert.equal(first.result.current.dismiss, undefined);
    const [snapshot] = await first.result.current.readLegacy!([a]);
    assert.ok(!('error' in snapshot));
    await rtl.act(async () => assert.ok(await first.result.current.confirmLegacy!(snapshot)));
    assert.deepEqual(exact, [[a, b], [a]]);
    assert.deepEqual(stored.uncertain, [b]);
    assert.equal(stored.saved, 1);
    first.unmount();
    const second = start();
    await rtl.waitFor(() => assert.ok(second.result.current.writable));
    await rtl.act(async () => second.result.current.sync());
    assert.deepEqual(second.result.current.legacyPaths, [b]);
    assert.deepEqual(stored.uncertain, [b]);
    await rtl.act(async () => assert.ok(await second.result.current.confirmLegacy!(review(b))));
    assert.equal(stored, undefined);
    assert.equal(second.result.current.report, null);
    assert.ok(second.result.current.canApply);
    assert.deepEqual(writes, []);
  });

  it('never consumes a missing, changed, ambiguous or unindexed review snapshot', async () => {
    stored = { saved: 0, uncertain: [a], failures: [], add: [], remove: [], indexErrors: [] };
    const { result } = start();
    await rtl.waitFor(() => assert.ok(result.current.writable));
    const item = review(a);
    for (const rows of [[], [item, item], [review(b)], [{ ...item, identity: 'a'.repeat(64) }],
      [{ ...item, tags: ['different'] }], [{ ...item, isDir: true }], [{ ...item, mtime: 5 }],
      [{ ...item, size: 2 }], [{ filePath: a, error: 'missing' as const }]]) {
      reviewRows = async () => rows;
      await rtl.act(async () => assert.equal(await result.current.confirmLegacy!(item), false));
      assert.deepEqual(stored.uncertain, [a]);
    }
    syncError = true;
    await rtl.act(async () => assert.equal(await result.current.confirmLegacy!(item), false));
    assert.deepEqual(notices, ['offline']);
    assert.deepEqual(stored.uncertain, [a]);
    assert.equal(result.current.canApply, false);
    assert.deepEqual(writes, []);
  });

  it('discards an old review if startup reconciliation completes while it is being confirmed', async () => {
    stored = { saved: 0, uncertain: [a, b], failures: [], add: [], remove: [], indexErrors: [] };
    const { result, rerender } = start();
    await rtl.waitFor(() => assert.ok(result.current.writable));
    let finish!: (rows: CollectionReview[]) => void;
    reviewRows = () => new Promise((resolve) => { finish = resolve; });
    let pending!: Promise<boolean>;
    await rtl.act(async () => {
      pending = result.current.confirmLegacy!(review(a));
      assert.ok(!await result.current.confirmLegacy!(review(b)));
    });
    assert.deepEqual(exact, [[a]]);
    const newer = { ...stored, saved: 1, uncertain: [a] };
    rerender({ rootPath, readOnly: false, entries, reloadLoaded: () => { reloads++; }, recovery: newer, saveRecovery });
    await rtl.act(async () => { finish([review(a)]); assert.ok(!await pending); });
    assert.equal(result.current.report, newer);
    assert.deepEqual(stored.uncertain, [a, b]);
    assert.deepEqual(writes, []);
  });

  it('allows explicitly forgetting an offline path only, without retrying, reading or refreshing anything', async () => {
    const failure = { ...review(c), error: 'rejected' };
    stored = { saved: 0, uncertain: [a, b], failures: [failure], ...change, indexErrors: [] };
    const { result } = start(true);
    assert.equal(result.current.readLegacy, undefined);
    assert.equal(result.current.confirmLegacy, undefined);
    await rtl.act(async () => result.current.sync());
    await rtl.act(async () => result.current.forgetLegacy(a));
    assert.deepEqual(stored, { saved: 0, uncertain: [b], failures: [failure], ...change, indexErrors: [] });
    assert.deepEqual([writes, exact, syncs], [[], [], []]);
  });

  it('applies the visible selection only, retries one path and then only the remaining failures', async () => {
    const { result, rerender } = start();
    await rtl.waitFor(() => assert.ok(result.current.canApply));
    reply = async () => [
      { filePath: c, error: 'permission' }, { filePath: a, tags: ['done'] },
      { filePath: b, error: 'busy', identity: 'device:file' },
    ];
    await rtl.act(async () => result.current.apply(files.slice(0, 3), change));
    assert.deepEqual(writes[0].map((edit) => edit.filePath), [a, b, c]);
    assert.deepEqual(writes[0][1], {
      filePath: b, mtime: 101, size: 33, isDir: false, tags: ['review'], identity: entries[1].identity, ...change,
    });
    assert.equal(result.current.report?.saved, 1);
    assert.equal(reloads, 1);
    assert.equal(result.current.canApply, false);
    // The newer row is a different file. Retrying must still send the
    // original snapshot so main can reject it if the path has been reused.
    rerender({
      rootPath, readOnly: false, entries: [{ ...entries[1], size: 99 }], reloadLoaded: () => { reloads++; },
      saveRecovery, recovery: stored,
    });
    await rtl.act(async () => result.current.retry?.(a));
    assert.equal(writes.length, 1);
    reply = async () => [{ filePath: b, tags: ['done'] }];
    await rtl.act(async () => result.current.retry?.(b));
    assert.deepEqual(writes[1], [writes[0][1]]);
    assert.deepEqual(result.current.report?.failures, [{
      filePath: c, error: 'permission', identity: entries[2].identity, tags: ['review'],
      mtime: 101, size: 33, isDir: false,
    }]);
    reply = async () => [{ filePath: c, tags: ['done'] }];
    await rtl.act(async () => result.current.retry?.());
    assert.deepEqual(writes[2], [writes[0][2]]);
    assert.equal(reloads, 3);
    assert.equal(result.current.report?.saved, 3);
    assert.ok(result.current.canApply);
  });

  it('refuses a missing or malformed identity before submitting any of the selection', async () => {
    for (const identity of [undefined, 'bad']) {
      const { result, unmount } = start(false, [entries[0], { ...entries[1], identity }]);
      await rtl.waitFor(() => assert.ok(result.current.canApply));
      await rtl.act(async () => result.current.apply(files.slice(0, 2), change));
      assert.deepEqual(writes, []);
      assert.equal(stored, undefined);
      unmount();
    }
  });

  it('restores only rejected edits and always retries the original file, never its replacement', async () => {
    const first = start();
    await rtl.waitFor(() => assert.ok(first.result.current.canApply));
    reply = async () => [
      { filePath: a, tags: ['done'] }, { filePath: b, error: 'locked' }, { filePath: c, error: 'busy' },
    ];
    await rtl.act(async () => first.result.current.apply(files.slice(0, 3), change));
    first.unmount();
    assert.deepEqual(stored?.failures.map((row) => row.filePath), [b, c]);
    const locked = start(true);
    assert.equal(locked.result.current.retry, undefined);
    locked.unmount();
    const second = start(false, [{ ...entries[1], identity: 'd'.repeat(64) }]);
    await rtl.waitFor(() => assert.ok(second.result.current.writable));
    assert.equal(writes.length, 1);
    assert.equal(second.result.current.restored, true);
    assert.equal(second.result.current.report?.saved, 1);
    reply = async () => [{ filePath: b, error: 'replaced', identity: 'd'.repeat(64) }];
    await rtl.act(async () => second.result.current.retry?.(b));
    assert.deepEqual(writes[1], [writes[0][1]]);
    assert.equal(stored?.failures.find((row) => row.filePath === b)?.identity, entries[1].identity);
    reply = async () => [{ filePath: c, tags: ['done'] }];
    await rtl.act(async () => second.result.current.retry?.(c));
    second.unmount();
    const third = start();
    await rtl.waitFor(() => assert.ok(third.result.current.writable));
    assert.equal(third.result.current.report?.saved, 2);
    reply = async () => [{ filePath: b, tags: ['done'] }];
    await rtl.act(async () => third.result.current.retry?.());
    assert.deepEqual(writes[3], [writes[0][1]]);
    assert.equal(stored, undefined);
  });

  it('saves a late receipt before the close handshake completes, without reloading unmounted results', async () => {
    const { result, unmount } = start();
    await rtl.waitFor(() => assert.ok(result.current.canApply));
    let resolve!: (receipt: CollectionTagResult[]) => void;
    reply = () => new Promise((done) => { resolve = done; });
    rtl.act(() => result.current.apply([files[0]], change));
    unmount();
    const snapshots: (CollectionBatch | undefined)[] = [];
    const closing = flushCollectionSaves(async () => { snapshots.push(stored); });
    resolve([{ filePath: a, error: 'busy' }]);
    await closing;
    assert.deepEqual(snapshots[0]?.uncertain, [a]);
    assert.deepEqual(snapshots[0]?.failures, []);
    assert.deepEqual(snapshots[1]?.failures.map((item) => item.filePath), [a]);
    assert.equal(reloads, 0);
  });

  it('restores refresh-only records after restart and never writes them on retry', async () => {
    const first = start();
    await rtl.waitFor(() => assert.ok(first.result.current.writable));
    reply = async () => [{ filePath: a, tags: ['done'], indexError: 'database unavailable' }];
    await rtl.act(async () => first.result.current.apply(files.slice(0, 2), change));
    first.unmount();
    const second = start();
    await rtl.waitFor(() => assert.ok(second.result.current.writable));
    assert.equal(second.result.current.canApply, false);
    await rtl.act(async () => second.result.current.retry?.());
    assert.equal(writes.length, 1);
    await rtl.act(async () => second.result.current.sync());
    assert.deepEqual(syncs, [[a, b]]);
    assert.equal(stored, undefined);
  });

  it('separates a failed index refresh from a rejected write, even after another failed refresh', async () => {
    const { result } = start();
    await rtl.waitFor(() => assert.ok(result.current.canApply));
    reply = async () => [{ filePath: a, tags: ['done'], indexError: 'stale' }, { filePath: b, error: 'busy' }];
    await rtl.act(async () => result.current.apply(files.slice(0, 2), change));
    assert.deepEqual(result.current.report?.indexErrors, [{ filePath: a, error: 'stale' }]);
    assert.equal(result.current.dismiss, undefined);
    await rtl.act(async () => result.current.apply(files, change));
    reply = async () => [{ filePath: b, tags: ['done'] }];
    await rtl.act(async () => result.current.retry?.());
    assert.deepEqual(writes[1], [writes[0][1]]);
    syncError = true;
    await rtl.act(async () => result.current.sync());
    assert.deepEqual(notices, ['offline']);
    assert.equal(result.current.canApply, false);
    syncError = false;
    await rtl.act(async () => result.current.sync());
    assert.deepEqual(syncs, [[a], [a]]);
    assert.equal(writes.length, 2);
    assert.equal(result.current.report?.saved, 2);
    assert.ok(result.current.canApply);
    assert.equal(reloads, 3);
  });

  it('does not replay unknown, missing or duplicate receipts', async () => {
    const { result } = start();
    await rtl.waitFor(() => assert.ok(result.current.canApply));
    reply = async () => [{ filePath: a, tags: [] }, { filePath: a, error: 'duplicate' }];
    await rtl.act(async () => result.current.apply(files.slice(0, 2), change));
    assert.deepEqual(result.current.report?.uncertain, [a, b]);
    await rtl.act(async () => result.current.retry?.());
    assert.equal(writes.length, 1);
    await rtl.act(async () => result.current.sync());
    reply = async () => { throw new Error('IPC lost'); };
    await rtl.act(async () => result.current.apply([files[2]], change));
    assert.deepEqual(notices, ['IPC lost']);
    assert.deepEqual(result.current.report?.uncertain, [c]);
    assert.equal(result.current.canApply, false);
    await rtl.act(async () => result.current.sync());
    assert.deepEqual(syncs, [[a, b], [c]]);
    assert.equal(writes.length, 2);
  });

  it('blocks repeat clicks and ignores a late response after the collection closed', async () => {
    const { result, unmount } = start();
    await rtl.waitFor(() => assert.ok(result.current.canApply));
    let finish!: (results: CollectionTagResult[]) => void;
    reply = () => new Promise((resolve) => { finish = resolve; });
    rtl.act(() => {
      result.current.apply([files[0]], change);
      result.current.apply([files[0]], change);
    });
    assert.ok(result.current.busy);
    assert.equal(writes.length, 1);
    unmount();
    await rtl.act(async () => finish([{ filePath: a, tags: ['done'] }]));
    assert.equal(reloads, 0);
  });

  it('preserves read-only and denied-location boundaries even when directly called', async () => {
    permitted = false;
    for (const readOnly of [true, false]) {
      const { result, unmount } = start(readOnly);
      await rtl.act(async () => result.current.apply(files, change));
      assert.equal(result.current.writable, false);
      assert.equal(result.current.retry, undefined);
      unmount();
    }
    assert.deepEqual(writes, []);
  });
});
