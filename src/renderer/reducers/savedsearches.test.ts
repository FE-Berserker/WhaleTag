import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyQuery } from '../../shared/search-query';
import type { CollectionBatch } from '../domain/collection-recovery';
import { removeLocation, updateLocation } from './locations';
import reducer, {
  addSavedSearch, removeSavedSearch, addSmartCollection, removeSmartCollection,
  relinkSmartCollection, isCollectionBound, selectSmartCollections, setCollectionDisplay,
  setCollectionRecovery, selectCollectionRecovery,
  type SmartCollection, type SavedSearchesState,
} from './savedsearches';

function definition(): Omit<SmartCollection, 'id'> {
  return {
    name: '待审图片', locationId: 'photos', rootPath: 'D:\\Photos',
    viewMode: 'gallery', sort: { key: 'modified', dir: 'desc' },
    query: {
      text: '海岸', type: 'files', tags: ['待审', '复核'], tagMatch: 'any',
      excludeTags: ['通过'], extensions: ['jpg', 'png'],
      sizeMinBytes: 17, sizeMaxBytes: 30115,
      modifiedAfter: 1700000000123, modifiedBefore: 1730000000999,
    },
  };
}

describe('smart collection recovery', () => {
  function prepare() {
    const state = reducer(undefined, addSmartCollection(definition()));
    const collection = state.collections![0];
    const batch: CollectionBatch = {
      saved: 1, add: ['已审'], remove: ['待审'], indexErrors: [], uncertain: [],
      failures: [{
        filePath: 'D:\\Photos\\B\\same.jpg', identity: 'a'.repeat(64), tags: ['待审', '保留'],
        size: 32, isDir: false, mtime: 1234, error: 'busy',
      }],
    };
    const saved = reducer(state, setCollectionRecovery(collection, batch));
    const record = saved.collectionRecovery![0];
    return { collection, batch, saved, record };
  }

  it('copies original snapshots separately and never includes an edit in a refresh-only record', () => {
    const { collection, batch, saved, record } = prepare();
    const sorted = reducer(saved, setCollectionDisplay(collection.id, { viewMode: 'list' }));
    batch.add.length = batch.failures[0].tags.length = 0;
    assert.equal(selectCollectionRecovery({ savedsearches: sorted }, sorted.collections![0]), record);
    assert.deepEqual(record.add, ['已审']);
    assert.deepEqual(record.failures[0].tags, ['待审', '保留']);
    const stale = reducer(sorted, setCollectionRecovery(collection, {
      ...batch, failures: [], indexErrors: [{ filePath: 'D:\\Photos\\A\\same.jpg', error: 'index' }],
      uncertain: ['D:\\Photos\\B\\same.jpg'],
    }));
    const refresh = selectCollectionRecovery({ savedsearches: stale }, collection)!;
    assert.deepEqual([refresh.add, refresh.remove, refresh.failures], [[], [], []]);
    assert.equal(refresh.uncertain.length, 1);
    assert.equal(refresh.indexErrors.length, 1);
    assert.deepEqual(reducer(stale, setCollectionRecovery(collection, null)).collectionRecovery, []);
  });

  it('forgets the right batch on removal, path changes and explicit relinks, ignoring stale completions', () => {
    const { collection, batch, saved } = prepare();
    const state = reducer(saved, addSmartCollection({ ...definition(), locationId: 'other' }));
    const other = state.collections![1];
    const both = reducer(state, setCollectionRecovery(other, batch));
    assert.equal(reducer(both, updateLocation('photos', { isReadOnly: true })), both);
    for (const action of [
      removeSmartCollection(collection.id), relinkSmartCollection(collection.id, 'other', other.rootPath),
      removeLocation('photos'), updateLocation('photos', { path: 'D:\\New' }),
    ]) {
      const changed = reducer(both, action);
      assert.equal(selectCollectionRecovery({ savedsearches: changed }, collection), undefined);
      assert.ok(selectCollectionRecovery({ savedsearches: changed }, other));
    }
    const relinked = reducer(both, relinkSmartCollection(collection.id, 'other', other.rootPath));
    assert.equal(reducer(relinked, setCollectionRecovery(collection, batch)), relinked);
  });

  it('rejects ambiguous, corrupt, escaped or mismatched records without losing a healthy sibling', () => {
    const { collection, saved, record } = prepare();
    const [row] = record.failures;
    const other = { ...collection, id: 'other' };
    const healthy = { ...record, collectionId: other.id };
    for (const damaged of [
      [record, record], [null], [{ ...record, version: 2 }], [{ ...record, rootPath: 'D:\\' }],
      [{ ...record, locationId: 'backup' }], [{ ...record, add: ['待审'] }],
      [{ ...record, uncertain: [row.filePath] }], [{ ...record, failures: [row, row] }],
      ...[{ size: -1 }, { identity: undefined }, { identity: 'bad' }, { tags: [null] },
        { filePath: 'D:\\Photos\\..\\private' }, { filePath: 'D:\\Photos2\\same.jpg' },
        { filePath: 'D:\\Photos\\.whale\\data' }, { filePath: 'D:\\Photos\\file:stream' },
      ].map((part) => [{ ...record, failures: [{ ...row, ...part }] }]),
    ]) {
      const savedsearches = { ...saved, collections: [collection, other],
        collectionRecovery: [...damaged, healthy] } as SavedSearchesState;
      assert.equal(selectCollectionRecovery({ savedsearches }, collection), undefined);
      assert.equal(selectCollectionRecovery({ savedsearches }, other), healthy);
    }
  });
});

describe('smart collection definitions', () => {
  it('persists display preferences independently without touching the query or other collections', () => {
    const a = reducer(undefined, addSmartCollection(definition()));
    const first = a.collections![0];
    const state = reducer(a, addSmartCollection(definition()));
    const list = reducer(state, setCollectionDisplay(first.id, { viewMode: 'list' }));
    assert.equal(list.collections![0].sort, first.sort);
    const update = setCollectionDisplay(first.id, { sort: { key: 'size', dir: 'asc' } });
    const sorted = reducer(list, update);
    assert.equal(sorted.collections![0].query, first.query);
    assert.equal(sorted.collections![1], state.collections![1]);
    assert.equal(reducer(sorted, update), sorted);
    assert.deepEqual(selectSmartCollections({ savedsearches: JSON.parse(JSON.stringify(sorted)) })[0], {
      ...first, viewMode: 'list', sort: { key: 'size', dir: 'asc' },
    });
  });

  it('keeps legacy searches independent and preserves identities across rehydration', () => {
    const query = { ...emptyQuery(), text: 'report' };
    const old = reducer(undefined, addSavedSearch('Report', query));
    assert.deepEqual(Object.keys(old), ['items']);
    assert.equal(reducer(old, { type: 'persist/REHYDRATE' }), old);
    assert.equal(selectSmartCollections({ savedsearches: old }), selectSmartCollections({}));
    const state = reducer(old, addSmartCollection(definition()));
    assert.equal(state.items, old.items);
    assert.equal(reducer(state, { type: 'persist/REHYDRATE' }), state);
    const extra = reducer(state, addSavedSearch('Other', query));
    const removed = reducer(extra, removeSavedSearch(old.items[0].id));
    assert.equal(removed.collections, state.collections);
    assert.deepEqual(removed.items.map((s) => s.name), ['Other']);
    const cleared = reducer(removed, removeSmartCollection(removed.collections![0].id));
    assert.equal(cleared.items, removed.items);
    assert.deepEqual(cleared.collections, []);
  });

  it('snapshots exact query, source and presentation without hits or paging state', () => {
    const input = definition();
    const action = addSmartCollection({
      ...input, name: '  待审图片  ', results: [{ name: 'photo.jpg' }], nextCursor: { rowid: 30 },
    } as typeof input);
    const state = reducer(undefined, action);
    input.sort.dir = 'asc';
    input.query.tags.push('new');
    input.query.extensions.length = 0;
    input.query.excludeTags.length = 0;
    assert.deepEqual(state.collections, [{ ...definition(), id: action.payload.id }]);
    assert.equal(reducer(state, action), state);
  });

  it('never follows a reused path or changed location until an explicit relink', () => {
    const first = reducer(undefined, addSmartCollection(definition()));
    const state = reducer(first, addSmartCollection({ ...definition(), locationId: 'other' }));
    const [one, two] = state.collections!;
    assert.notEqual(one.id, two.id);
    assert.equal(reducer(state, removeLocation(one.locationId)), state);
    assert.equal(isCollectionBound(one, null), false);
    assert.equal(isCollectionBound(one, { id: 'other', path: one.rootPath }), false);
    assert.equal(isCollectionBound(one, { id: one.locationId, path: '/backup' }), false);
    assert.equal(reducer(state, relinkSmartCollection(one.id, '', '/backup')), state);
    assert.equal(reducer(state, relinkSmartCollection(one.id, 'new', '')), state);
    const linked = reducer(state, relinkSmartCollection(one.id, 'new', '/backup'));
    const [updated, untouched] = linked.collections!;
    assert.equal(untouched, two);
    assert.deepEqual(updated, { ...one, locationId: 'new', rootPath: '/backup' });
    assert.equal(isCollectionBound(updated, { id: 'new', path: '/backup' }), true);
    assert.equal(reducer(linked, relinkSmartCollection(one.id, 'new', '/backup')), linked);
    assert.equal(reducer(linked, removeSmartCollection('missing')), linked);
  });

  it('rejects empty or corrupt queries without broadening them or hiding healthy siblings', () => {
    const good = { ...definition(), id: 'good' };
    const broken = [
      { ...good, id: 'blank', name: ' ' },
      { ...good, id: 'root', rootPath: '' },
      { ...good, id: 'sort', sort: { dir: 'asc', key: 'random' } },
      { ...good, id: 'view', viewMode: 'invalid' },
      { ...good, id: 'all', query: emptyQuery() },
      { ...good, id: 'missing', query: { text: 'foo' } },
      { ...good, id: 'file', query: { ...good.query, type: 'bogus' } },
      { ...good, id: 'badtag', query: { ...good.query, tags: ['ok', null] } },
      { ...good, id: 'time', query: { ...good.query, modifiedAfter: Infinity } },
    ];
    const state = { items: [], collections: [null, ...broken, good, good] } as SavedSearchesState;
    const selected = selectSmartCollections({ savedsearches: state });
    assert.deepEqual(selected, [good]);
    assert.equal(selectSmartCollections({ savedsearches: state }), selected);
    for (const input of broken) {
      assert.equal(reducer(state, addSmartCollection(input as SmartCollection)), state);
    }
    const malformed = JSON.parse('{"items":[],"collections":{}}') as SavedSearchesState;
    assert.deepEqual(selectSmartCollections({ savedsearches: malformed }), []);
  });
});
