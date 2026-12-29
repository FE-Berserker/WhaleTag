import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { createModuleInjector } from '../test-support/module-cache';
type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];
let act: TestingLibrary['act'];
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
let Provider: typeof import('react-redux').Provider;
import { combineReducers, createStore } from 'redux';

import type { WhaleLocation } from '../../shared/ipc-types';
import { emptyQuery } from '../../shared/search-query';
import savedsearches, { type SmartCollection } from '../reducers/savedsearches';
import locations, { updateLocation } from '../reducers/locations';

const require_ = createRequire(__filename);
const { inject, restore: restoreInjectedModules } = createModuleInjector(require_);
const notices: string[] = [];
const revealCalls: string[] = [];
const opened: SmartCollection[] = [];
const checked: string[] = [];
let checkRoot: (path: string) => Promise<boolean> = async () => true;
let rootsReady = Promise.resolve();
let confirmDelete = true;
let componentId = '';
let cleanupDom: (() => void) | undefined;
let SidebarComponent: typeof import('./Sidebar').default;
let createExcalidraw: () => Promise<void> = async () => undefined;
let createDrawio: () => Promise<void> = async () => undefined;
let revealPath: (path: string) => Promise<void> = async () => undefined;

const location: WhaleLocation = {
  id: 'loc-1',
  name: 'Docs',
  path: '/docs',
  type: 'local',
  isReadOnly: false,
  createdAt: '2026-01-01T00:00:00.000Z',
};

before(async () => {
  cleanupDom = globalJsdom();
  ({ Provider } = await import('react-redux'));
  ({ act, cleanup, fireEvent, render, waitFor } = await import(
    '@testing-library/react'
  ));
  await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: {
      en: {
        translation: {
          operationFailed: 'Operation failed: {{message}}',
          newExcalidraw: 'New Excalidraw',
          newDrawio: 'New Draw.io',
          addLocation: 'Add Location',
          revealInExplorer: 'Reveal in Explorer',
          remove: 'Remove',
          openTrash: 'Open Trash',
          settings: 'Settings',
          addNetworkLocation: 'Add network location',
          smartCollections: 'Smart collections',
          collectionActions: 'More actions for {{name}}',
          relinkCollection: 'Relink location',
          collectionUnavailable: 'Location unavailable',
          deleteCollection: 'Delete collection',
          cancel: 'Cancel',
        },
      },
    },
  });
  inject('react-dnd', {
    useDrop: () => [{}, (node: unknown) => node],
    useDrag: () => [{ isDragging: false }, (node: unknown) => node],
  });
  inject('-/hooks/CurrentLocationContextProvider', {
    useCurrentLocationContext: () => ({
      currentLocation: location,
      openLocation: () => undefined,
    }),
  });
  inject('-/hooks/SmartCollectionContext', {
    useOpenSmartCollection: () => (collection: SmartCollection) => opened.push(collection),
  });
  inject('-/services/allowed-roots', { waitForAllowedRoots: () => rootsReady });
  inject('-/hooks/useNewExcalidraw', {
    useNewExcalidraw: () => ({
      available: true,
      canCreate: true,
      create: () => createExcalidraw(),
    }),
  });
  inject('-/hooks/useNewDrawio', {
    useNewDrawio: () => ({
      available: true,
      canCreate: true,
      create: () => createDrawio(),
    }),
  });
  inject('-/services/ipc-api', {
    ipcApi: {
      openTrash: async () => undefined,
      checkLocationRoot: (path: string) => {
        checked.push(path);
        return checkRoot(path);
      },
      revealPath: (path: string) => {
        revealCalls.push(path);
        return revealPath(path);
      },
    },
  });
  inject('-/services/app-notice', {
    notifyApp: (message: string) => notices.push(message),
  });
  inject('-/components/SettingsDialogProvider', {
    useSettingsDialog: () => ({ openSettings: () => undefined }),
  });
  inject('-/components/ConfirmDialogProvider', {
    useConfirm: () => async () => confirmDelete,
  });
  inject('-/components/TagGroups', { __esModule: true, default: () => null });
  inject('-/components/TagLibrary', { __esModule: true, default: () => null });

  componentId = require_.resolve('./Sidebar');
  delete require_.cache[componentId];
  SidebarComponent = require_('./Sidebar')
    .default as typeof import('./Sidebar').default;
});

afterEach(() => {
  cleanup();
  notices.length = 0;
  revealCalls.length = 0;
  opened.length = 0;
  checked.length = 0;
  checkRoot = async () => true;
  rootsReady = Promise.resolve();
  confirmDelete = true;
  createExcalidraw = async () => undefined;
  createDrawio = async () => undefined;
  revealPath = async () => undefined;
});
after(() => {
  if (componentId) delete require_.cache[componentId];
  restoreInjectedModules();
  cleanupDom?.();
});

function renderSidebar(
  props: {
    onAddNetworkLocation?: () => void;
  } = {}
) {
  const store = createStore(() => ({
    locations: { items: [location] },
    settings: {
      defaultLocationId: null,
      taskReminderLocationId: null,
      taskReminderEnabled: false,
    },
  }));
  return render(
    <Provider store={store}>
      <I18nextProvider i18n={i18next}>
        <SidebarComponent onAddLocation={() => undefined} {...props} />
      </I18nextProvider>
    </Provider>
  );
}

describe('Sidebar actions', () => {
  it('names creation buttons and surfaces new-file failures', async () => {
    const view = renderSidebar();
    view.getByRole('button', { name: 'Add Location' });
    const excalidraw = view.getByRole('button', { name: 'New Excalidraw' });
    const drawio = view.getByRole('button', { name: 'New Draw.io' });

    createExcalidraw = async () => {
      throw new Error('excalidraw failed');
    };
    fireEvent.click(excalidraw);
    await waitFor(() =>
      assert.deepEqual(notices, ['Operation failed: excalidraw failed'])
    );

    notices.length = 0;
    createDrawio = async () => {
      throw new Error('drawio failed');
    };
    fireEvent.click(drawio);
    await waitFor(() =>
      assert.deepEqual(notices, ['Operation failed: drawio failed'])
    );
  });

  it('surfaces reveal failures from the location menu', async () => {
    const view = renderSidebar();
    const row = view.getByText('Docs').closest('[data-loc-row]');
    assert.ok(row);
    fireEvent.contextMenu(row, { clientX: 20, clientY: 20 });
    const reveal = await view.findByText('Reveal in Explorer');
    revealPath = async () => {
      throw new Error('reveal failed');
    };
    fireEvent.click(reveal);
    await waitFor(() =>
      assert.deepEqual(notices, ['Operation failed: reveal failed'])
    );
    assert.deepEqual(revealCalls, ['/docs']);
  });

  it('keeps the remove button outside the row activation target', () => {
    const view = renderSidebar();
    const row = view.getByText('Docs').closest('[data-loc-row]');
    assert.ok(row);

    // A <button> nested inside the row's role=button made focus and activation
    // ambiguous (Enter/Tab on Remove also opened the location). The remove
    // control is now a sibling inside the same row container.
    const rowButton = view.getByRole('button', { name: /Docs/ });
    const remove = view.getByRole('button', { name: 'Remove' });
    assert.equal(row.contains(rowButton), true);
    assert.equal(rowButton.contains(remove), false);
    assert.equal(row.contains(remove), true);
    assert.notEqual(rowButton, remove);

    // Shell actions expose names too (tooltip-only before).
    view.getByRole('button', { name: 'Open Trash' });
    view.getByRole('button', { name: 'Settings' });
    view.getByRole('button', { name: 'Add Location' });
  });

  it('offers "Add network location" next to "Add Location" when the host provides one', () => {
    let opened = 0;
    const view = renderSidebar({ onAddNetworkLocation: () => opened++ });
    fireEvent.click(view.getByRole('button', { name: 'Add network location' }));
    assert.equal(opened, 1);
    // Without the callback nothing is offered.
    cleanup();
    const plain = renderSidebar();
    assert.equal(plain.queryByRole('button', { name: 'Add network location' }), null);
  });
});

const photos: WhaleLocation = { ...location, id: 'loc-2', path: '/photos', name: 'Photos' };
const collection: SmartCollection = {
  id: 'c1', name: 'Pending', query: { ...emptyQuery(), tags: ['review'] },
  locationId: photos.id, rootPath: photos.path, viewMode: 'gallery', sort: { key: 'name', dir: 'asc' },
};

function pinned(
  items = [location, photos], collections = [collection], enabled = true,
) {
  const settings = { smartCollectionsEnabled: enabled };
  const store = createStore(
    combineReducers({ savedsearches, locations, settings: () => settings }),
    {
      settings,
      locations: { activeId: items[0]?.id ?? null, items },
      savedsearches: { items: [{ id: 'old', name: 'Search', query: emptyQuery() }], collections },
    }
  );
  const view = render(
    <Provider store={store}>
      <I18nextProvider i18n={i18next}>
        <SidebarComponent onAddLocation={() => undefined} />
      </I18nextProvider>
    </Provider>
  );
  return { ...view, store };
}

describe('Pinned smart collections', () => {
  it('hides the entry without removing saved definitions when disabled', () => {
    const view = pinned([location], [collection], false);
    assert.ok(view.queryByText(collection.name) === null);
    assert.deepEqual(view.store.getState().savedsearches.collections, [collection]);
  });

  it('collapses and opens the saved root only after registration completes', async () => {
    const view = pinned();
    const heading = view.getByRole('button', { name: 'Smart collections' });
    fireEvent.click(heading);
    assert.ok(view.queryByText(collection.name) === null);
    fireEvent.click(heading);
    const pin = view.getByRole('button', { name: 'Pending Photos' });
    assert.equal(pin.title, '/photos');
    let finish!: () => void;
    rootsReady = new Promise<void>((resolve) => { finish = resolve; });
    fireEvent.click(pin);
    assert.deepEqual(checked, []);
    await act(async () => finish());
    assert.deepEqual(checked, ['/photos']);
    assert.deepEqual(opened, [collection]);
  });

  it('keeps an orphan visible without any configured location', async () => {
    const view = pinned([]);
    fireEvent.click(view.getByText('Pending'));
    await view.findByRole('alert');
    assert.deepEqual(checked, []);
    assert.ok(view.queryByRole('radio') === null);
    fireEvent.click(view.getByText('Cancel'));
    await waitFor(() => assert.ok(view.queryByRole('dialog') === null));
    assert.deepEqual(opened, []);
  });

  it('requires explicit selection for a replaced id or path and checks the new root before relinking', async () => {
    const replacement = { ...photos, path: '/moved' };
    const view = pinned([replacement, { ...photos, id: 'other' }]);
    fireEvent.click(view.getByText('Pending'));
    await view.findByRole('alert');
    assert.deepEqual(checked, []);
    const button = view.getByRole('button', { name: 'Relink location' });
    assert.ok(button.hasAttribute('disabled'));
    checkRoot = async () => false;
    const choice = view.getByRole('radio', { name: /moved/ });
    fireEvent.click(choice);
    fireEvent.click(button);
    await view.findByRole('alert');
    assert.deepEqual(view.store.getState().savedsearches.collections, [collection]);
    checkRoot = async () => true;
    fireEvent.click(choice);
    fireEvent.click(button);
    await waitFor(() => assert.ok(view.queryByRole('dialog') === null));
    assert.deepEqual(checked, ['/moved', '/moved']);
    assert.deepEqual(view.store.getState().savedsearches.collections, [{ ...collection, rootPath: '/moved' }]);
    assert.deepEqual(opened, []);
  });

  it('reports a rejected root check without searching a fallback location', async () => {
    const view = pinned();
    checkRoot = async () => { throw new Error('offline'); };
    fireEvent.click(view.getByText('Pending'));
    await view.findByRole('alert');
    assert.deepEqual(opened, []);
    assert.deepEqual(checked, ['/photos']);
    fireEvent.click(view.getByText('Cancel'));
    await waitFor(() => assert.ok(view.queryByRole('dialog') === null));
  });

  it('rejects an obsolete root if its registered path changes mid-check', async () => {
    const view = pinned();
    let finish!: (ok: boolean) => void;
    checkRoot = () => new Promise<boolean>((resolve) => { finish = resolve; });
    fireEvent.click(view.getByText('Pending'));
    await waitFor(() => assert.deepEqual(checked, ['/photos']));
    act(() => { view.store.dispatch(updateLocation(photos.id, { path: '/replacement' })); });
    await act(async () => finish(true));
    await view.findByRole('alert');
    assert.deepEqual(opened, []);
    fireEvent.click(view.getByText('Cancel'));
    await waitFor(() => assert.ok(view.queryByRole('dialog') === null));
  });

  it('ignores late results when another pin opens first', async () => {
    const other = { ...collection, name: 'Later', id: 'c2', locationId: location.id, rootPath: location.path };
    const view = pinned([location, photos], [collection, other]);
    let finish!: (ok: boolean) => void;
    checkRoot = async (path) => path === '/photos'
      ? new Promise<boolean>((resolve) => { finish = resolve; })
      : true;
    fireEvent.click(view.getByText('Pending'));
    await waitFor(() => assert.deepEqual(checked, ['/photos']));
    fireEvent.click(view.getByText('Later'));
    await waitFor(() => assert.deepEqual(opened, [other]));
    await act(async () => finish(true));
    assert.deepEqual(opened, [other]);
  });

  it('confirms removal and deletes only the collection', async () => {
    const view = pinned();
    for (const accepted of [false, true]) {
      confirmDelete = accepted;
      fireEvent.click(view.getByRole('button', { name: 'More actions for Pending' }));
      fireEvent.click(await view.findByRole('menuitem', { name: 'Delete collection' }));
      await waitFor(() => assert.ok(view.queryByRole('menu') === null));
      assert.deepEqual(view.store.getState().savedsearches.collections, accepted ? [] : [collection]);
    }
    assert.equal(view.store.getState().savedsearches.items[0].id, 'old');
    assert.deepEqual(view.store.getState().locations.items, [location, photos]);
    assert.deepEqual(checked, []);
    assert.deepEqual(opened, []);
  });
});
