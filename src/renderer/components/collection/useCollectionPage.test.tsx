import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, afterEach, before, describe, it } from 'node:test';
import globalJsdom from 'global-jsdom';
import type { AdvancedSearchPage, IndexEntry, IndexStatus, WhaleApi } from '../../../shared/ipc-types';
import { emptyQuery } from '../../../shared/search-query';
import type { SmartCollection } from '../../reducers/savedsearches';
import { createModuleInjector } from '../../test-support/module-cache';

const { inject, restore } = createModuleInjector(createRequire(__filename));
let rtl: typeof import('@testing-library/react');
let useCollectionPage: typeof import('./useCollectionPage').useCollectionPage;
let dispose: () => void;

const collection: SmartCollection = {
  id: 'favorites', name: 'Favorites', locationId: 'library', rootPath: 'C:\\library',
  query: { ...emptyQuery(), tags: ['star'] }, sort: { key: 'name', dir: 'asc' }, viewMode: 'list',
};
const cursor = { rowid: 22, version: 'a'.repeat(64) };
const a: IndexEntry = {
  name: 'same.jpg', path: 'a/same.jpg', isDir: false, ext: 'jpg', size: 20, mtime: 123, tags: ['star'],
};
const b = { ...a, path: 'b/same.jpg', size: 50 };
const first: AdvancedSearchPage = { entries: [a], nextCursor: cursor, hasMore: true, indexChanged: false };
const last: AdvancedSearchPage = { entries: [b], nextCursor: null, hasMore: false, indexChanged: false };

const requests: {
  args: Parameters<WhaleApi['advancedIndexPage']>;
  resolve: (page: AdvancedSearchPage) => void;
  reject: (error: Error) => void;
}[] = [];
const available: IndexStatus = { count: 2, ready: true, exists: true };
let status = available;
let online = true;
const statusChecks: string[] = [];

before(async () => {
  dispose = globalJsdom();
  rtl = await import('@testing-library/react');
  const ipcApi: Pick<WhaleApi, 'checkLocationRoot' | 'indexStatus' | 'advancedIndexPage'> = {
    checkLocationRoot: async (root) => online && root === collection.rootPath,
    indexStatus: async (root) => {
      statusChecks.push(root);
      return status;
    },
    advancedIndexPage: (...args) => new Promise((resolve, reject) => {
      requests.push({ args, resolve, reject });
    }),
  };
  inject('-/services/ipc-api', { ipcApi });
  ({ useCollectionPage } = await import('./useCollectionPage'));
});

afterEach(() => {
  rtl.cleanup();
  requests.length = statusChecks.length = 0;
  status = available;
  online = true;
});
after(() => {
  restore();
  dispose();
});

async function openCollection() {
  const view = rtl.renderHook(useCollectionPage, { initialProps: collection });
  await rtl.waitFor(() => assert.equal(requests.length, 1));
  await rtl.act(async () => requests[0].resolve(first));
  return view;
}

describe('useCollectionPage', () => {
  it('retires a pending first read when a startup confirmation refreshes the index', async () => {
    const { result } = rtl.renderHook(useCollectionPage, { initialProps: collection });
    await rtl.waitFor(() => assert.equal(requests.length, 1));
    await rtl.act(async () => result.current.reloadLoaded());
    assert.equal(requests.length, 2);
    await rtl.act(async () => requests[1].resolve(last));
    await rtl.act(async () => requests[0].resolve(first));
    assert.deepEqual(result.current.page, last);
    assert.equal(result.current.phase, 'ready');
  });
  it('automatically rebuilds a repaired continuation from page one without duplicate or missing entries', async () => {
    const { result } = await openCollection();
    await rtl.act(async () => result.current.loadMore());
    await rtl.act(async () => requests[1].resolve({
      ...last, entries: [], indexChanged: true, repairedPageSize: 1,
    }));
    assert.equal(result.current.page, null);
    assert.equal(requests[2].args[2], undefined);
    const moved = { ...b, identity: 'b'.repeat(64) };
    const renewed = { ...cursor, version: 'c'.repeat(64) };
    await rtl.act(async () => requests[2].resolve({ ...first, entries: [moved], nextCursor: renewed }));
    assert.deepEqual(requests[3].args[2], renewed);
    await rtl.act(async () => requests[3].resolve({ ...last, entries: [a] }));
    assert.deepEqual(result.current.page, { ...last, entries: [moved, a] });
  });

  it('bounds automatic restarts when the index changes throughout the upgrade', async () => {
    const { result } = await openCollection();
    await rtl.act(async () => result.current.loadMore());
    for (let i = 1; i <= 3; i++) {
      await rtl.act(async () => requests[i].resolve({
        ...last, entries: [], indexChanged: true, repairedPageSize: 1,
      }));
    }
    assert.equal(requests.length, 4);
    assert.equal(result.current.phase, 'changed');
  });

  it('never requests an automatic index upgrade for a read-only collection', async () => {
    const { result } = rtl.renderHook(() => useCollectionPage(collection, true));
    await rtl.waitFor(() => assert.equal(requests.length, 1));
    assert.equal(requests[0].args[4], false);
    await rtl.act(async () => requests[0].resolve(first));
    assert.deepEqual(result.current.page, first);
  });

  it('replaces the loaded prefix after edits and never appends from the old cursor', async () => {
    const { result } = await openCollection();
    await rtl.act(async () => result.current.loadMore());
    await rtl.act(async () => requests[1].resolve(last));
    const updated = { ...a, tags: ['done'] };
    const newCursor = { ...cursor, rowid: 35 };
    await rtl.act(async () => result.current.reloadLoaded());
    const readPage = () => result.current.page;
    assert.equal(readPage(), null);
    assert.equal(requests[2].args[2], undefined);
    await rtl.act(async () => requests[2].resolve({ ...first, entries: [b], nextCursor: newCursor }));
    assert.equal(result.current.phase, 'loading');
    assert.deepEqual(requests[3].args[2], newCursor);
    await rtl.act(async () => requests[3].resolve({ ...last, entries: [updated] }));
    assert.deepEqual(result.current.page?.entries, [b, updated]);
    await rtl.act(async () => result.current.reloadLoaded());
    await rtl.act(async () => requests[4].resolve(last));
    assert.deepEqual(result.current.page?.entries, [b]);
    assert.equal(requests.length, 5);
  });

  it('keeps the cursor across view switches and appends a single page for repeated clicks', async () => {
    const { result, rerender } = await openCollection();
    const { rootPath, query, sort } = collection;
    assert.deepEqual(requests[0].args, [rootPath, query, undefined, sort, true]);
    rerender({ ...collection, viewMode: 'gallery' });
    assert.equal(result.current.phase, 'ready');
    await rtl.act(async () => {
      result.current.loadMore();
      result.current.loadMore();
    });
    assert.equal(result.current.phase, 'loading');
    assert.deepEqual(result.current.page, first);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1].args, [rootPath, query, cursor, sort, true]);
    await rtl.act(async () => requests[1].resolve(last));
    assert.deepEqual(result.current.page, { ...last, entries: [a, b] });
    rerender(collection);
    await rtl.act(async () => result.current.loadMore());
    assert.equal(result.current.phase, 'ready');
    assert.equal(requests.length, 2);
    assert.deepEqual(statusChecks, [rootPath, rootPath]);
  });

  it('starts a new sort at page one and ignores late success and failure of earlier requests', async () => {
    const { result, rerender } = await openCollection();
    await rtl.act(async () => result.current.loadMore());
    const sort = { key: 'size', dir: 'desc' } as const;
    await rtl.act(async () => rerender({ ...collection, sort }));
    assert.deepEqual(requests[2].args, [collection.rootPath, collection.query, undefined, sort, true]);
    await rtl.act(async () => requests[1].resolve(last));
    assert.equal(result.current.phase, 'loading');
    assert.equal(result.current.page, null);
    // A stale request's finally block must not unlock the in-flight sort.
    await rtl.act(async () => result.current.refresh());
    assert.equal(requests.length, 3);
    await rtl.act(async () => rerender({ ...collection, sort: { ...sort, dir: 'asc' } }));
    await rtl.act(async () => requests[3].resolve(first));
    await rtl.act(async () => requests[2].reject(new Error('superseded')));
    assert.equal(result.current.phase, 'ready');
    assert.deepEqual(result.current.page, first);
    assert.equal(result.current.error, undefined);
  });

  it('keeps loaded entries after a failed continuation and retries the same cursor', async () => {
    const { result } = await openCollection();
    await rtl.act(async () => result.current.loadMore());
    await rtl.act(async () => requests[1].reject(new Error('read failed')));
    assert.equal(result.current.phase, 'failed');
    assert.equal(result.current.error, 'read failed');
    assert.deepEqual(result.current.page, first);
    await rtl.act(async () => result.current.loadMore());
    assert.deepEqual(requests[2].args, requests[1].args);
    await rtl.act(async () => requests[2].resolve(last));
    assert.equal(result.current.phase, 'ready');
    assert.equal(result.current.error, undefined);
    assert.deepEqual(result.current.page, { ...last, entries: [a, b] });
  });

  it('clears every loaded entry on index change and refreshes without the invalid cursor', async () => {
    const { result } = await openCollection();
    await rtl.act(async () => result.current.loadMore());
    await rtl.act(async () => requests[1].resolve({ ...last, entries: [], indexChanged: true }));
    assert.equal(result.current.phase, 'changed');
    assert.equal(result.current.page, null);
    await rtl.act(async () => result.current.refresh());
    assert.deepEqual(requests[2].args, requests[0].args);
    await rtl.act(async () => requests[2].resolve(last));
    assert.deepEqual(result.current.page, last);
  });

  it('stops before querying an offline location, a missing index or a failed index', async () => {
    const { result } = await openCollection();
    online = false;
    await rtl.act(async () => result.current.loadMore());
    assert.equal(result.current.phase, 'unavailable');
    assert.equal(result.current.page, null);
    assert.deepEqual(statusChecks, [collection.rootPath]);
    online = true;
    status = { count: 0, exists: false, ready: false };
    await rtl.act(async () => result.current.refresh());
    assert.equal(result.current.phase, 'missing');
    status = { ...status, error: 'index inaccessible' };
    await rtl.act(async () => result.current.refresh());
    assert.equal(result.current.phase, 'failed');
    assert.equal(result.current.error, status.error);
    assert.equal(requests.length, 1);
  });

  it('rejects the whole page if any path is unsafe or inconsistent with its name', async () => {
    const { result } = await openCollection();
    const paths = [
      '../same.jpg', 'a\\..\\same.jpg', './same.jpg', 'a//same.jpg', '/same.jpg',
      'C:\\same.jpg', '\\\\host\\share\\same.jpg', 'bad\0/same.jpg', 'a/other.jpg',
    ];
    for (const [i, path] of paths.entries()) {
      await rtl.act(async () => i === 0 ? result.current.loadMore() : result.current.refresh());
      await rtl.act(async () => requests[i + 1].resolve({ ...last, entries: [b, { ...a, path }] }));
      assert.equal(result.current.phase, 'unavailable', path);
      assert.equal(result.current.page, null, path);
    }
  });
});
