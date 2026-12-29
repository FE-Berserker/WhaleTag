import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import globalJsdom from 'global-jsdom';
import { StrictMode } from 'react';
import { combineReducers, createStore } from 'redux';
import type { CollectionProof, CollectionVerificationResult, WhaleLocation } from '../../shared/ipc-types';
import { emptyQuery } from '../../shared/search-query';
import type { CollectionRecovery } from '../domain/collection-recovery';
import locations, { removeLocation, setLocationReadOnly, updateLocation } from '../reducers/locations';
import savedsearches, {
  relinkSmartCollection, removeSmartCollection, selectCollectionRecovery,
  setCollectionDisplay, setCollectionRecovery, type SmartCollection,
} from '../reducers/savedsearches';
import { createModuleInjector } from '../test-support/module-cache';

const { inject, restore } = createModuleInjector(createRequire(__filename));
let rtl: typeof import('@testing-library/react');
let Provider: typeof import('react-redux').Provider;
let useCollectionRecoveryCheck: typeof import('./useCollectionRecoveryCheck').useCollectionRecoveryCheck;
let register: typeof import('../services/allowed-roots').setAllowedRootsAndWait;
let dispose: () => void;
const source: WhaleLocation = {
  id: 'photos', path: '/photos', name: 'Photos', type: 'local', isReadOnly: false, createdAt: '',
};
const collection: SmartCollection = {
  id: 'review', name: 'Review', locationId: source.id, rootPath: source.path, viewMode: 'list',
  sort: { key: 'name', dir: 'asc' }, query: { ...emptyQuery(), tags: ['review'] },
};
const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((name) => '/photos/' + name + '/same.jpg');
const proof = (filePath: string) => ({ filePath, identity: 'a'.repeat(64), operationId: '1'.repeat(32) });
const restored: CollectionRecovery = {
  collectionId: collection.id, locationId: source.id, rootPath: source.path, version: 1,
  saved: 1, add: [], remove: [], failures: [], indexErrors: [{ filePath: c, error: 'stale' }],
  uncertain: [a, b], proofs: [proof(a), proof(b)],
};
let registration: Promise<void>;
let reply: () => Promise<CollectionVerificationResult>;
let flushed: Promise<void>;
let flushes = 0;
const calls: [string, CollectionProof[], string[]][] = [];
const notices: [string, string][] = [];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

before(async () => {
  dispose = globalJsdom();
  rtl = await import('@testing-library/react');
  ({ Provider } = await import('react-redux'));
  inject('-/services/ipc-api', { ipcApi: {
    setAllowedRoots: () => registration,
    verifyCollectionTags: (...args: [string, CollectionProof[], string[]]) => {
      calls.push(args);
      return reply();
    },
  } });
  inject('-/services/app-notice', { notifyApp: (text: string, severity: string) => notices.push([text, severity]) });
  ({ setAllowedRootsAndWait: register } = await import('../services/allowed-roots'));
  const { setCollectionProfileFlush } = await import('../services/collection-save-flush');
  setCollectionProfileFlush(() => { flushes++; return flushed; });
  ({ useCollectionRecoveryCheck } = await import('./useCollectionRecoveryCheck'));
});
beforeEach(() => {
  calls.length = notices.length = flushes = 0;
  registration = flushed = Promise.resolve();
  reply = async () => ({ confirmed: [a, b], indexErrors: [] });
});
afterEach(() => rtl.cleanup());
after(() => { restore(); dispose(); });

function Background() {
  useCollectionRecoveryCheck();
  return <div>ready</div>;
}

function start(records = [restored], location = source, enabled = true) {
  const settings = { smartCollectionsEnabled: enabled };
  const store = createStore(combineReducers({ locations, savedsearches, settings: () => settings }), {
    locations: { items: [location], activeId: null }, settings,
    savedsearches: {
      items: [], collections: records.map((record) => ({ ...collection, id: record.collectionId })),
      collectionRecovery: records,
    },
  });
  void register([location.path]);
  const view = rtl.render(<StrictMode><Provider store={store}><Background /></Provider></StrictMode>);
  return { store, view, pending: () => selectCollectionRecovery(store.getState(), collection) };
}

describe('startup collection verification', () => {
  it('waits for roots without blocking startup, consumes only proven saves and reports after flushing', async () => {
    const roots = deferred<void>();
    const persisted = deferred<void>();
    registration = roots.promise;
    flushed = persisted.promise;
    const failures = [{
      filePath: d, identity: 'b'.repeat(64), size: 3, mtime: 100, isDir: false, tags: ['review'], error: 'busy',
    }];
    const record = { ...restored, add: ['done'], failures };
    const indexErrors = [{ filePath: a, error: 'index busy' }];
    reply = async () => ({ confirmed: [a], indexErrors });
    const { store, view, pending } = start([record]);
    assert.ok(view.getByText('ready'));
    await rtl.act(async () => {});
    assert.equal(calls.length, 0);
    await rtl.act(async () => { roots.resolve(); });
    assert.deepEqual(calls, [[source.path, restored.proofs, [c]]]);
    assert.deepEqual(pending(), { ...record, saved: 2, indexErrors, uncertain: [b], proofs: [proof(b)] });
    assert.equal(flushes, 1);
    assert.deepEqual(notices, []);
    store.dispatch(setCollectionDisplay(collection.id, { viewMode: 'gallery' }));
    await rtl.act(async () => { persisted.resolve(); });
    assert.deepEqual(notices, [['Review · 1 confirmed saved · 1 indexed', 'info']]);
    assert.equal(calls.length, 1, 'StrictMode and display changes must not replay a check');
  });

  it('clears resolved receipts, counting previously saved paths only as index refreshes', async () => {
    const { store, pending } = start();
    await rtl.act(async () => {});
    assert.equal(pending(), undefined);
    assert.equal(flushes, 1);
    assert.deepEqual(notices, [['Review · 2 confirmed saved · 3 indexed', 'info']]);
    store.dispatch(setCollectionRecovery(collection, restored));
    await rtl.act(async () => {});
    assert.equal(calls.length, 1, 'new batches in this session are not startup work');
  });

  it('refreshes an old index-only receipt without treating a path as proof of a save', async () => {
    reply = async () => ({ confirmed: [], indexErrors: [] });
    const { pending } = start([{ ...restored, proofs: undefined }]);
    await rtl.act(async () => {});
    assert.deepEqual(calls, [[source.path, [], [c]]]);
    assert.deepEqual(pending()?.uncertain, [a, b]);
    assert.deepEqual(pending()?.indexErrors, []);
    assert.deepEqual(notices, [['Review · 1 indexed', 'info']]);
  });

  it('skips read-only, unbound, disabled, active, malformed and evidence-free batches', async () => {
    for (const test of [
      () => start([restored], { ...source, isReadOnly: true }),
      () => start([restored], { ...source, id: 'other' }),
      () => start([restored], { ...source, path: '/new' }),
      () => start([restored], source, false),
      () => start([{ ...restored, operationId: 'b'.repeat(32) }]),
      () => start([{ ...restored, proofs: [proof(d)] }]),
      () => start([{ ...restored, proofs: undefined, indexErrors: [] }]),
    ]) {
      const { view } = test();
      await rtl.act(async () => {});
      view.unmount();
    }
    assert.equal(calls.length, 0);
    assert.equal(flushes, 0);
    assert.deepEqual(notices, []);
  });

  it('does not verify when root registration fails or the window closes before registration', async (t) => {
    const warning = t.mock.method(console, 'warn', () => {});
    registration = Promise.reject(new Error('root unavailable'));
    const offline = start();
    await rtl.act(async () => {});
    assert.equal(offline.pending(), restored);
    assert.equal(warning.mock.callCount(), 1);
    offline.view.unmount();

    const roots = deferred<void>();
    registration = roots.promise;
    const closed = start();
    closed.view.unmount();
    await rtl.act(async () => { roots.resolve(); });
    assert.equal(closed.pending(), restored);
    assert.equal(calls.length, 0);
    assert.equal(flushes, 0);
    assert.deepEqual(notices, []);
  });

  it('retires a running check when its window closes', async () => {
    const answer = deferred<CollectionVerificationResult>();
    reply = () => answer.promise;
    const { view, pending } = start();
    await rtl.act(async () => {});
    assert.equal(calls.length, 1);
    view.unmount();
    await rtl.act(async () => { answer.resolve({ confirmed: [a, b], indexErrors: [] }); });
    assert.equal(pending(), restored);
    assert.equal(flushes, 0);
    assert.deepEqual(notices, []);
  });

  it('discards late responses on removal, rebind, read-only transition or a newer receipt', async () => {
    for (const action of [
      removeLocation(source.id), updateLocation(source.id, { path: '/changed' }),
      setLocationReadOnly(source.id, true), relinkSmartCollection(collection.id, 'other', '/other'),
      removeSmartCollection(collection.id), setCollectionRecovery(collection, null),
      setCollectionRecovery(collection, { ...restored, uncertain: [b], proofs: [proof(b)] }),
    ]) {
      const answer = deferred<CollectionVerificationResult>();
      reply = () => answer.promise;
      const { store, view, pending } = start();
      await rtl.act(async () => {});
      store.dispatch(action);
      const expected = pending();
      await rtl.act(async () => { answer.resolve({ confirmed: [a, b], indexErrors: [] }); });
      assert.equal(pending(), expected);
      view.unmount();
    }
    assert.equal(calls.length, 7);
    assert.equal(flushes, 0);
    assert.deepEqual(notices, []);
  });

  it('keeps unverified, failed and duplicate responses independent of a healthy collection', async (t) => {
    const warning = t.mock.method(console, 'warn', () => {});
    reply = async () => {
      if (calls.length === 1) throw new Error('offline');
      if (calls.length === 2) return { confirmed: [a, a], indexErrors: [] };
      if (calls.length === 3) return { confirmed: [], indexErrors: restored.indexErrors };
      return { confirmed: [a, b], indexErrors: [] };
    };
    const records = ['unavailable', 'duplicate', 'no-change', collection.id]
      .map((collectionId) => ({ ...restored, collectionId }));
    const { store } = start(records);
    await rtl.act(async () => {});
    assert.deepEqual(store.getState().savedsearches.collectionRecovery, records.slice(0, 3));
    assert.equal(warning.mock.callCount(), 2);
    assert.equal(flushes, 1);
    assert.equal(notices.length, 1);
  });

  it('does not announce a confirmation for a collection removed during the profile flush', async () => {
    const persisted = deferred<void>();
    flushed = persisted.promise;
    const { store } = start();
    await rtl.act(async () => {});
    assert.equal(flushes, 1);
    store.dispatch(removeSmartCollection(collection.id));
    await rtl.act(async () => { persisted.resolve(); });
    assert.deepEqual(notices, []);
  });
});
