import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import globalJsdom from 'global-jsdom';
import { combineReducers, createStore } from 'redux';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { emptyQuery } from '../../shared/search-query';
import type { AdvancedSearchSort, DirEntry } from '../../shared/ipc-types';
import { createModuleInjector } from '../test-support/module-cache';
import locations, { setActiveLocation } from '../reducers/locations';
import savedsearches, { type SmartCollection } from '../reducers/savedsearches';

const { inject, restore } = createModuleInjector(createRequire(__filename));
let dispose: () => void;
let rtl: typeof import('@testing-library/react');
let Provider: typeof import('react-redux').Provider;
let Current: typeof import('./CurrentLocationContextProvider').CurrentLocationContextProvider;
let context: typeof import('./SmartCollectionContext');
const notices: string[] = [];
const roots: string[] = [];
const events: unknown[] = [];
const sorts: AdvancedSearchSort[] = [];
let hasMatches = false;
let locationContext: typeof import('./CurrentLocationContextProvider');
let status: () => Promise<{ exists: boolean }>;
const collection: SmartCollection = {
  id: 'c1', locationId: 'photos', rootPath: '/photos', name: 'Pending',
  viewMode: 'list', sort: { key: 'size', dir: 'desc' },
  query: { ...emptyQuery(), tags: ['review'] },
};

before(async () => {
  dispose = globalJsdom();
  rtl = await import('@testing-library/react');
  ({ Provider } = await import('react-redux'));
  await i18next.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: {} } } });
  inject('-/services/app-notice', { notifyApp: (text: string) => notices.push(text) });
  inject('-/hooks/ExtensionContextProvider', { useShowFileBrowser: () => () => events.push('files') });
  inject('-/hooks/TagMetaContextProvider', {
    useTagMetaContext: () => ({ setActiveTag: (tag: string | null) => events.push(tag) }),
  });
  inject('-/services/ipc-api', {
    ipcApi: {
      canEditCollection: async () => false,
      checkLocationRoot: async (root: string) => root === '/photos',
      indexStatus: (root: string) => { roots.push(root); return status(); },
      advancedIndexPage: async (root: string, query: unknown, cursor: unknown, sort: AdvancedSearchSort) => {
        assert.equal(root, '/photos');
        assert.deepEqual(query, collection.query);
        assert.equal(cursor, undefined);
        sorts.push(sort);
        const entries = hasMatches ? [{ path: 'sub/img.jpg', name: 'img.jpg' }] : [];
        return { entries, hasMore: false, indexChanged: false, nextCursor: null };
      },
    },
  });
  inject('-/components/collection/CollectionResults', {
    __esModule: true,
    default: ({ viewMode, onLocate }: {
      viewMode: string; onLocate: (entry: DirEntry) => void;
    }) => (
      <button onClick={() => onLocate({ path: '/photos/sub/img.jpg' } as DirEntry)}>{viewMode}</button>
    ),
  });
  inject('-/components/AdvancedSearchDialog', {
    __esModule: true,
    default: ({ collection: saved, onClose }: { collection: SmartCollection; onClose: () => void }) =>
      <button onClick={onClose}>{saved.query.tags.join(' ')}</button>,
  });
  locationContext = await import('./CurrentLocationContextProvider');
  Current = locationContext.CurrentLocationContextProvider;
  context = await import('./SmartCollectionContext');
});

afterEach(() => {
  rtl.cleanup();
  roots.length = 0;
  notices.length = 0;
  sorts.length = 0;
  events.length = 0;
  hasMatches = false;
});
after(() => { restore(); dispose(); });

function Launcher() {
  const open = context.useOpenSmartCollection();
  const { currentDirectoryPath, reveal } = locationContext.useCurrentLocationContext();
  return <button onClick={() => open(collection)}>{currentDirectoryPath}|{reveal?.path}</button>;
}

async function start() {
  const items = ['other', 'photos'].map((id) => ({
    id, name: id, path: '/' + id, type: 'local' as const, isReadOnly: false, createdAt: '',
  }));
  const settings = { smartCollectionsEnabled: true };
  const store = createStore(combineReducers({ locations, savedsearches, settings: () => settings }), {
    settings, locations: { items, activeId: 'other' },
    savedsearches: { items: [], collections: [collection] },
  });
  const view = rtl.render(
    <Provider store={store}>
      <Current>
        <context.SmartCollectionProvider><Launcher /></context.SmartCollectionProvider>
      </Current>
    </Provider>
  );
  // Let React finish the lazy dialog's initial render before assertions.
  // A pending index request can still be resolved by the test afterwards.
  await rtl.act(async () => { rtl.fireEvent.click(view.getByRole('button')); });
  return { view, store };
}

describe('Smart collection session', () => {
  it('switches to the bound location and distinguishes a missing index from an empty one', async () => {
    status = async () => ({ exists: false });
    const { store, view } = await start();
    await view.findByText('collectionIndexMissing');
    assert.deepEqual(roots, ['/photos']);
    assert.equal(store.getState().locations.activeId, 'photos');
    assert.deepEqual(sorts, []);
    status = async () => ({ exists: true, ready: false });
    rtl.fireEvent.click(view.getByText('retry'));
    await view.findByText('noResults');
    assert.deepEqual(roots, ['/photos', '/photos']);
  });

  it('keeps the session on display changes, then reveals the original above the editor', async () => {
    status = async () => ({ exists: true });
    hasMatches = true;
    const { store, view } = await start();
    await view.findByText('list');
    rtl.fireEvent.click(view.getByRole('button', { name: 'viewGallery' }));
    await view.findByText('gallery');
    assert.deepEqual(sorts, [collection.sort]);
    rtl.fireEvent.click(view.getByTestId('collection-direction'));
    await view.findByText('gallery');
    const sort = { key: 'size', dir: 'asc' };
    assert.deepEqual(sorts, [collection.sort, sort]);
    assert.deepEqual(store.getState().savedsearches.collections, [{ ...collection, viewMode: 'gallery', sort }]);
    rtl.fireEvent.click(view.getByText('collectionFilters'));
    rtl.fireEvent.click(view.getByText('review'));
    rtl.fireEvent.click(view.getByText('gallery'));
    assert.deepEqual(events, ['files', null]);
    assert.ok(view.queryByRole('dialog') === null);
    assert.ok(view.getByText('/photos/sub|/photos/sub/img.jpg'));
  });

  it('retires a pending preview when the user navigates away', async () => {
    let complete!: (state: { exists: boolean }) => void;
    status = () => new Promise((resolve) => { complete = resolve; });
    const { store, view } = await start();
    await rtl.waitFor(() => assert.deepEqual(roots, ['/photos']));
    rtl.act(() => { store.dispatch(setActiveLocation('other')); });
    await rtl.act(async () => { complete({ exists: true }); });
    assert.ok(view.queryByText('Pending') === null);
    rtl.act(() => { store.dispatch(setActiveLocation('photos')); });
    assert.deepEqual(roots, ['/photos']);
    assert.deepEqual(notices, []);
  });
});
